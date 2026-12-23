import { RELEASE_LOG, type UpdatesCheckStatus } from '@usagii/shared';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';
import type { AppSettingsService } from './settings';

export interface UpdateCheckResult {
  readonly status: UpdatesCheckStatus;
  readonly version?: string;
  readonly url?: string;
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
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue;
      const release = item as {
        tag_name?: unknown;
        html_url?: unknown;
        draft?: unknown;
        prerelease?: unknown;
      };
      if (release.draft === true) continue;
      if (release.prerelease === true && channel !== 'beta') continue;
      if (typeof release.tag_name !== 'string') continue;
      const version = release.tag_name.replace(/^v/, '');
      if (!isNewerVersion(version, currentVersion)) return { status: 'current' };
      if (typeof release.html_url !== 'string') continue;
      return { status: 'available', version, url: release.html_url };
    }
    return { status: 'current' };
  } catch {
    return { status: 'offline' };
  }
}

/**
 * @primitive attachUpdates
 * @invariants `updates.check` answers at once and reports through `updates.checked`; a failed or offline check is
 * `offline`; `updates.info` returns the installed version and in-app release log; `updates.open` only opens https
 * links through the host.
 * @consumers `registerUpdatesFeature`, `packages/engine/test/app-updates.test.ts`
 */
export function attachUpdates(deps: AttachUpdatesDeps): void {
  const { router } = deps;
  router.handle('updates.info', () => ({ version: deps.version, releases: [...RELEASE_LOG] }));
  router.handle('updates.check', () => {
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
      router.emit('updates.checked', {
        checkId,
        status: result.status,
        ...(result.version ? { version: result.version } : {}),
        ...(result.url ? { url: result.url } : {}),
        checkedAt: Date.now(),
      });
    })();
    return { checkId };
  });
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
}

/** In-app updates: version, release log and an on-demand check for a newer release. */
export function registerUpdatesFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const version = process.env.USAGII_VERSION ?? '0.1.0';
  attachUpdates({
    router: ctx.router,
    version,
    fetchLatest: (channel) => fetchLatestRelease(channel, version),
    openUrl: async (url) => {
      await ctx.host.request('url.open', { url });
    },
    settings: ctx.settings,
  });
  return undefined;
}
