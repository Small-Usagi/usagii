import { homedir, release, version as systemName } from 'node:os';
import { join } from 'node:path';
import {
  parseChangelog,
  parseReleaseNotes,
  type UpdateCheck,
  type UpdateRelease,
  type UpdateSettings,
  type UpdatesCheckStatus,
} from '@usagii/shared';
import changelog from '../../../../CHANGELOG.md' with { type: 'text' };
import { BackupFileStore, folderFor } from './backup';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';
import type { AppSettingsService } from './settings';
import { rememberVersion, UpdateInstaller } from './update-installer';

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
  readonly settings: Pick<AppSettingsService, 'get' | 'onChange'>;
  readonly installer: UpdateInstaller;
  /** Notes that came with this version, newest first; what a check finds goes on top. */
  readonly shipped?: readonly UpdateRelease[];
  readonly updatedFrom?: string;
}

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** SemVer order: `0.2.0` is newer than `0.2.0-beta.10`, which is newer than `0.2.0-beta.2`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = candidate.trim().replace(/^v/, '');
  const b = current.trim().replace(/^v/, '');
  return VERSION_RE.test(a) && VERSION_RE.test(b) && Bun.semver.order(a, b) > 0;
}

/** Installing automatically needs someone to look, so it looks every day too. */
const looksDaily = (settings: Pick<UpdateSettings, 'automatic' | 'install'>): boolean =>
  settings.automatic || settings.install === 'auto';

/** Our tags carry a `-` exactly when they are pre-releases (`release.yml`). */
const isPrerelease = (version: string): boolean => version.includes('-');

// The most GitHub gives at once, so a long run of betas doesn't hide the newest stable version.
const RELEASES_URL = 'https://api.github.com/repos/Small-Usagi/usagii/releases?per_page=100';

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
      if (typeof release.tag_name !== 'string') continue;
      const version = release.tag_name.replace(/^v/, '');
      // The name counts too: the mark on GitHub can be changed by hand.
      if (channel !== 'beta' && (release.prerelease === true || isPrerelease(version))) continue;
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
 * notes with the shipped ones below, and what the newest check found; `updates.download` only takes the version that
 * check found, so nobody can ask for an older one; `updates.open` only opens https links through the host; changing the
 * channel forgets what the other one found, and Stable also deletes a downloaded pre-release.
 * @consumers `registerUpdatesFeature`, `packages/engine/test/app-updates.test.ts`
 */
export function attachUpdates(deps: AttachUpdatesDeps): {
  check(): { checkId: string };
  /** Drops what doesn't belong to the chosen channel. */
  followChannel(): Promise<void>;
  dispose(): void;
} {
  const { router, installer } = deps;
  let releases: readonly UpdateRelease[] = [];
  let last: UpdateCheck | undefined;
  router.handle('updates.info', () => ({
    version: deps.version,
    releases: [
      ...releases,
      ...(deps.shipped ?? []).filter((own) => !releases.some((r) => r.version === own.version)),
    ].slice(0, 64),
    ...(last ? { last } : {}),
    canInstall: installer.canInstall,
    state: installer.state(),
    ...(deps.updatedFrom ? { updatedFrom: deps.updatedFrom } : {}),
  }));
  let checkSeq = 0;
  let checking = false;
  /** The channel the newest check asked for. */
  let checkedChannel: 'stable' | 'beta' | undefined;
  const check = () => {
    const checkId = crypto.randomUUID();
    const mine = ++checkSeq;
    checking = true;
    void (async () => {
      await Promise.resolve();
      let result: UpdateCheckResult;
      let automatic = false;
      try {
        const { channel, install } = await deps.settings.get('updates');
        automatic = install === 'auto';
        if (mine === checkSeq) checkedChannel = channel;
        result = await deps.fetchLatest(channel);
      } catch {
        result = { status: 'offline' };
      }
      if (mine !== checkSeq) return;
      checking = false;
      if (result.releases) releases = result.releases;
      last = {
        status: result.status,
        ...(result.version ? { version: result.version } : {}),
        ...(result.url ? { url: result.url } : {}),
        checkedAt: Date.now(),
      };
      router.emit('updates.checked', { checkId, ...last });
      if (last.status === 'current') {
        installer.found(undefined);
        return;
      }
      if (last.status !== 'available' || !last.version) return;
      installer.found(last.version);
      // A download that broke off is tried again by the next check; a refused one is not.
      if (automatic && installer.canInstall && /^(none|failed)$/.test(installer.state().phase)) {
        installer.download(last.version);
      }
    })();
    return { checkId };
  };
  const followChannel = async (): Promise<void> => {
    const settings = await deps.settings.get('updates');
    const { channel } = settings;
    if (channel === 'stable' && isPrerelease(installer.state().version ?? '')) installer.discard();
    if (!checkedChannel || checkedChannel === channel) return;
    checkedChannel = undefined;
    last = undefined;
    releases = [];
    // "When I ask" stays true: only a check that was already running starts over.
    if (looksDaily(settings) || checking) check();
  };
  const follow = async (): Promise<void> => {
    await followChannel();
    const settings = await deps.settings.get('updates');
    if (checking || !looksDaily(settings)) return;
    // Just switched on: look now, or download what was already found, instead of a day later.
    const found = last?.status === 'available' && installer.state().phase === 'none';
    if (!last || (found && installer.canInstall && settings.install === 'auto')) check();
  };
  const stopFollowing = deps.settings.onChange('updates', () => {
    follow().catch((error) => console.warn('[updates] could not follow the settings', error));
  });
  router.handle('updates.check', check);
  router.handle('updates.download', () => {
    const version = last?.status === 'available' ? last.version : installer.state().version;
    if (!version) throw new AppError('not_found');
    installer.download(version);
    return {};
  });
  router.handle('updates.cancel', () => {
    installer.cancel();
    return {};
  });
  router.handle('updates.install', async ({ when, stopAgents }) => {
    await installer.install(when, stopAgents);
    return {};
  });
  router.handle('updates.about', async () => ({
    version: deps.version,
    os: systemName(),
    osBuild: release(),
    ...(installer.webview ? { webview: installer.webview } : {}),
    channel: (await deps.settings.get('updates')).channel,
  }));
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
  return { check, followChannel, dispose: stopFollowing };
}

/** In-app updates: version, release log, the daily check, downloading and installing. */
export function registerUpdatesFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const version = process.env.USAGII_VERSION ?? '0.1.0';
  const store = new BackupFileStore(homedir(), ctx.dbPath, ctx.schemaVersion, ctx.profiles.openId);
  const installer = new UpdateInstaller({
    host: ctx.host,
    backup: async () => {
      const { folder, keep } = await ctx.settings.get('backup');
      store.create(folderFor(store, folder), 'before_update', keep);
      ctx.router.emit('backups.changed', {});
    },
    working: () => ctx.profileWork().chats.length,
    onState: (state) => ctx.router.emit('updates.state', state),
  });
  const { check, followChannel, dispose } = attachUpdates({
    router: ctx.router,
    version,
    fetchLatest: (channel) => fetchLatestRelease(channel, version),
    openUrl: async (url) => {
      await ctx.host.request('url.open', { url });
    },
    settings: ctx.settings,
    installer,
    shipped: parseChangelog(changelog).map((entry) => entry.release),
    updatedFrom: rememberVersion(
      join(ctx.profiles.sharedDir, 'last-version'),
      version,
      isNewerVersion,
    ),
  });
  const run = (): void => {
    void ctx.settings
      .get('updates')
      .then((settings) => {
        if (looksDaily(settings)) check();
      })
      .catch(() => undefined);
  };
  // Automatic updates are installed as Usagii opens, never while someone is using it.
  void installer
    .start()
    .then(async () => {
      // The channel may have changed since the download, for example while Usagii had another profile open.
      await followChannel();
      if ((await ctx.settings.get('updates')).install === 'auto')
        await installer.installAtOpening();
    })
    .catch((error) => console.warn('[updates] could not install at start', error));
  const first = setTimeout(run, 30_000);
  const daily = setInterval(run, 24 * 3_600_000);
  return {
    dispose() {
      clearTimeout(first);
      clearInterval(daily);
      dispose();
      installer.dispose();
    },
  };
}
