import { z } from 'zod';

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const MAX_AGE_MS = 60 * 60_000;
const RELEASE_FILE =
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\/([\w.-]+)\/([\w.-]+)$/;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const startSchema = z.object({ args: z.array(z.string().max(128)).max(16).default([]) });
const agentSchema = z.object({
  id: z.string(),
  version: z.string().min(1).max(64),
  distribution: z.object({
    npx: startSchema.optional(),
    binary: z
      .record(
        z.string(),
        startSchema.extend({
          archive: z.string(),
          cmd: z.string().min(1).max(256),
          sha256: z.string().optional(),
        }),
      )
      .optional(),
  }),
});

/** The vendor's own Windows program, with the checksum it must match. */
export interface HarnessDownload {
  readonly url: string;
  readonly sha256: string;
  /** Path of the program inside the archive, or its file name when there is no archive. */
  readonly program: string;
}

/** A vendor's release on GitHub, for harnesses that aren't in the ACP registry. */
export interface GithubSource {
  readonly repo: string;
  readonly asset: string;
  /** Path of the program inside the archive. */
  readonly program: string;
}

export interface RegistryAgent {
  readonly version: string;
  /** What starts ACP mode. */
  readonly args: readonly string[];
  readonly download: HarnessDownload | null;
  /** Set instead when the registry has no checksum but the file is a GitHub release, which has one. */
  readonly release?: { readonly url: string; readonly program: string };
}

/** Reads the official ACP registry. An entry that doesn't parse is skipped, not fatal. */
export function parseAcpRegistry(raw: unknown): Map<string, RegistryAgent> {
  const out = new Map<string, RegistryAgent>();
  const list = z.object({ agents: z.array(z.unknown()) }).safeParse(raw);
  for (const item of list.success ? list.data.agents : []) {
    const agent = agentSchema.safeParse(item);
    if (!agent.success) continue;
    const { id, version, distribution } = agent.data;
    const build = distribution.binary?.['windows-x86_64'];
    // Without a checksum there is no telling whether the file is the one the vendor published.
    const sha256 = build?.sha256?.toLowerCase() ?? '';
    const checked = /^[a-f0-9]{64}$/.test(sha256) && build?.archive.startsWith('https://');
    out.set(id, {
      version,
      args: (build ?? distribution.npx)?.args ?? [],
      download: build && checked ? { url: build.archive, sha256, program: build.cmd } : null,
      ...(build && !sha256 && RELEASE_FILE.test(build.archive)
        ? { release: { url: build.archive, program: build.cmd } }
        : {}),
    });
  }
  return out;
}

/** The registry, read at most once an hour; the last good copy, or an empty map, when it can't be reached. */
export function createAcpRegistry(
  fetchFn: Fetch,
): () => Promise<ReadonlyMap<string, RegistryAgent>> {
  let cached: { readonly at: number; readonly agents: Map<string, RegistryAgent> } | undefined;
  return async () => {
    if (cached && Date.now() - cached.at < MAX_AGE_MS) return cached.agents;
    try {
      const response = await fetchFn(REGISTRY_URL, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error('unavailable');
      cached = { at: Date.now(), agents: parseAcpRegistry(await response.json()) };
    } catch {
      // Offline: keep what is known.
    }
    return cached?.agents ?? new Map();
  };
}

const releaseSchema = z.object({
  tag_name: z.string().min(1).max(64),
  assets: z.array(
    z.object({
      name: z.string(),
      browser_download_url: z.string(),
      digest: z.string().nullish(),
    }),
  ),
});

async function readRelease(fetchFn: Fetch, repo: string, which: string) {
  try {
    const response = await fetchFn(`https://api.github.com/repos/${repo}/releases/${which}`, {
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? releaseSchema.parse(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

/** The checksum GitHub made when the vendor uploaded this release file, or `undefined`. */
export async function checkedRelease(
  fetchFn: Fetch,
  file: { readonly url: string; readonly program: string },
): Promise<HarnessDownload | undefined> {
  const [, repo, tag] = RELEASE_FILE.exec(file.url) ?? [];
  if (!repo || !tag) return undefined;
  const release = await readRelease(fetchFn, repo, `tags/${tag}`);
  const digest = release?.assets.find((asset) => asset.browser_download_url === file.url)?.digest;
  const sha256 = /^sha256:([a-f0-9]{64})$/.exec(digest ?? '')?.[1];
  return sha256 ? { ...file, sha256 } : undefined;
}

/** The newest release of a vendor that isn't in the ACP registry. */
export async function latestRelease(
  fetchFn: Fetch,
  source: GithubSource,
): Promise<{ readonly version: string; readonly download: HarnessDownload | null } | undefined> {
  const release = await readRelease(fetchFn, source.repo, 'latest');
  if (!release) return undefined;
  const asset = release.assets.find(({ name }) => name === source.asset);
  const sha256 = /^sha256:([a-f0-9]{64})$/.exec(asset?.digest ?? '')?.[1];
  const url = asset?.browser_download_url ?? '';
  const isTheirs = url.startsWith(`https://github.com/${source.repo}/releases/download/`);
  return {
    version: release.tag_name.replace(/^v/, ''),
    download: sha256 && isTheirs ? { url, sha256, program: source.program } : null,
  };
}
