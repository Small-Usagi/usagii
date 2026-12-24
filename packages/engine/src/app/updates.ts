import type { UpdateCheck, UpdateRelease, UpdatesCheckStatus } from '@usagii/shared';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';
import type { AppSettingsService } from './settings';

export interface UpdateCheckResult {
  readonly status: UpdatesCheckStatus;
  readonly version?: string;
  readonly url?: string;
  /** Published release notes for the channel, newest first. */
  readonly releases?: readonly UpdateRelease[];
}

export interface AttachUpdatesDeps {
  readonly router: AppRouter;
  readonly version: string;
  readonly fetchLatest: (channel: 'stable' | 'beta') => Promise<UpdateCheckResult>;
  readonly openUrl: (url: string) => Promise<void>;
  readonly settings?: AppSettingsService;
}

function parseVersion(value: string): number[] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let index = 0; index < 3; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left > right;
  }
  return false;
}

type NoteKind = 'added' | 'improved' | 'fixed';

/** Which list a heading's notes belong to; `null` for sections that aren't notes. */
function kindOf(heading: string): NoteKind | null {
  if (/contributor|full changelog/i.test(heading)) return null;
  if (/fix|bug/i.test(heading)) return 'fixed';
  if (/new|add|feature/i.test(heading)) return 'added';
  return 'improved';
}

/** Turns a GitHub release body into the notes the update log shows: one line per bullet, without links or authors. */
export function parseReleaseNotes(body: string): Pick<UpdateRelease, NoteKind> {
  const notes: Record<NoteKind, string[]> = { added: [], improved: [], fixed: [] };
  let kind: NoteKind | null = 'improved';
  for (const line of body.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      kind = kindOf(heading[1] ?? '');
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    if (!bullet || kind === null) continue;
    const text = (bullet[1] ?? '')
      .replace(/\s+by @\S+ in https?:\/\/\S+$/, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*`_]{1,2}([^*`_]+)[*`_]{1,2}/g, '$1')
      .trim();
    if (text && notes[kind].length < 32) notes[kind].push(text.slice(0, 280));
  }
  return Object.fromEntries(Object.entries(notes).filter(([, list]) => list.length > 0));
}

const RELEASES_URL = 'https://api.github.com/repos/Small-Usagi/usagii/releases?per_page=20';

/** Reads GitHub releases and picks the newest release for the channel. */
export async function fetchLatestRelease(
  channel: 'stable' | 'beta',
  currentVersion: string,
): Promise<UpdateCheckResult> {
  try {
    const response = await fetch(RELEASES_URL, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { status: 'offline' };
    const list = (await response.json()) as unknown;
    if (!Array.isArray(list)) return { status: 'offline' };
    const releases: UpdateRelease[] = [];
    let newest: { version: string; url: string } | undefined;
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue;
      const release = item as {
        tag_name?: unknown;
        html_url?: unknown;
        draft?: unknown;
        prerelease?: unknown;
        published_at?: unknown;
        body?: unknown;
      };
      if (release.draft === true) continue;
      if (release.prerelease === true && channel !== 'beta') continue;
      if (typeof release.tag_name !== 'string') continue;
      const version = release.tag_name.replace(/^v/, '');
      if (version === '' || version.length > 32) continue;
      releases.push({
        version,
        date: typeof release.published_at === 'string' ? release.published_at : 'unknown',
        ...parseReleaseNotes(typeof release.body === 'string' ? release.body : ''),
      });
      if (
        typeof release.html_url === 'string' &&
        isNewerVersion(version, newest?.version ?? currentVersion)
      )
        newest = { version, url: release.html_url };
    }
    return newest ? { status: 'available', ...newest, releases } : { status: 'current', releases };
  } catch {
    return { status: 'offline' };
  }
}

/**
 * @primitive attachUpdates
 * @invariants `updates.check` answers at once and reports through `updates.checked`; a failed or offline check is
 * `offline` and keeps the notes from the last one that worked; `updates.info` returns the installed version, those
 * notes and what the newest check found; `updates.open` only opens https
 * links through the host.
 * @consumers `registerUpdatesFeature`, `packages/engine/test/app-updates.test.ts`
 */
export function attachUpdates(deps: AttachUpdatesDeps): { check(): { checkId: string } } {
  const { router } = deps;
  let releases: readonly UpdateRelease[] = [];
  let last: UpdateCheck | undefined;
  router.handle('updates.info', () => ({
    version: deps.version,
    releases: [...releases],
    ...(last ? { last } : {}),
  }));
  const check = () => {
    const checkId = crypto.randomUUID();
    void (async () => {
      await Promise.resolve();
      let result: UpdateCheckResult;
      try {
        const channel = deps.settings ? (await deps.settings.get('updates')).channel : 'stable';
        result = await deps.fetchLatest(channel);
      } catch {
        result = { status: 'offline' };
      }
      if (result.releases) releases = result.releases;
      last = {
        status: result.status,
        ...(result.version ? { version: result.version } : {}),
        ...(result.url ? { url: result.url } : {}),
        checkedAt: Date.now(),
      };
      router.emit('updates.checked', { checkId, ...last });
    })();
    return { checkId };
  };
  router.handle('updates.check', check);
  router.handle('updates.open', async ({ url }) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AppError('invalid_url');
    }
    if (parsed.protocol !== 'https:') throw new AppError('invalid_url');
    try {
      await deps.openUrl(parsed.toString());
    } catch {
      throw new AppError('open_failed');
    }
    return {};
  });
  return { check };
}

/** In-app updates: version, release log and an on-demand check for a newer release. */
export function registerUpdatesFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const version = process.env.USAGII_VERSION ?? '0.1.0';
  const { check } = attachUpdates({
    router: ctx.router,
    version,
    fetchLatest: (channel) => fetchLatestRelease(channel, version),
    openUrl: async (url) => {
      await ctx.host.request('url.open', { url });
    },
    settings: ctx.settings,
  });
  const run = (): void => {
    void ctx.settings
      .get('updates')
      .then(({ automatic }) => {
        if (automatic) check();
      })
      .catch(() => undefined);
  };
  const first = setTimeout(run, 30_000);
  const daily = setInterval(run, 24 * 3_600_000);
  return {
    dispose() {
      clearTimeout(first);
      clearInterval(daily);
    },
  };
}
