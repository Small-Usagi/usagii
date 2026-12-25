import { describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Message,
  parseChangelog,
  parseReleaseNotes,
  UPDATE_SETTINGS_DEFAULTS,
  type UpdateState,
} from '@usagii/shared';
import { AppError, AppRouter } from '../src/app/router';
import { rememberVersion, UpdateInstaller } from '../src/app/update-installer';
import { attachUpdates, fetchLatestRelease, isNewerVersion } from '../src/app/updates';

function eventOf(
  router: AppRouter,
  topic: string,
  predicate: (data: Record<string, unknown>) => boolean = () => true,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const stop = router.subscribe((message: Message) => {
      if (message.type !== 'app.event' || message.payload.topic !== topic) return;
      const data = message.payload.data as Record<string, unknown>;
      if (!predicate(data)) return;
      stop();
      resolve(data);
    });
  });
}

const settings = {
  get: async () => UPDATE_SETTINGS_DEFAULTS,
  onChange: () => () => {},
} as unknown as Parameters<typeof attachUpdates>[0]['settings'];

/** An installer whose desktop side answers when the test says so. */
function fakeInstaller(
  options: {
    waiting?: string;
    backupFails?: boolean;
    stallMs?: number;
    prepare?: () => Promise<void>;
    opening?: boolean;
  } = {},
) {
  const requests: string[] = [];
  const states: UpdateState[] = [];
  const answers = new Map<string, (error?: Error) => void>();
  let progress: (data: Record<string, unknown>) => void = () => {};
  const world = { working: 0 };
  const installer = new UpdateInstaller({
    host: {
      request: <T>(kind: string) => {
        requests.push(kind);
        if (kind === 'update.status') {
          return Promise.resolve({
            enabled: true,
            webview: '144.0',
            waiting: options.waiting,
            opening: options.opening ?? true,
          } as T);
        }
        if (kind === 'update.prepare') {
          return (options.prepare?.() ?? Promise.resolve()).then(() => ({}) as T);
        }
        return new Promise<T>((resolve, reject) =>
          answers.set(kind, (error) => (error ? reject(error) : resolve({} as T))),
        );
      },
      onNotice: (_kind, listener) => {
        progress = listener;
        return () => {};
      },
    },
    backup: async () => {
      requests.push('backup');
      if (options.backupFails) throw new Error('disk full');
    },
    working: () => world.working,
    onState: (state) => states.push(state),
    pollMs: 5,
    stallMs: options.stallMs ?? 5_000,
  });
  const answer = async (kind: string, error?: Error): Promise<void> => {
    answers.get(kind)?.(error);
    await Bun.sleep(0);
  };
  return {
    installer,
    requests,
    states,
    world,
    answer,
    progress: (data: Record<string, unknown>) => progress(data),
  };
}

test('a bullet that starts bold has a title, and an indented line goes on with it', () => {
  const [entry] = parseChangelog(
    [
      '# Changelog',
      '## Unreleased',
      '- Not out yet',
      '## 0.2.0 - 2026-12-24',
      '### New',
      '- **Backups.** Go back to',
      '  `any` day.',
      '- **Only bold**',
      '### Fixed',
      '- One thing',
      '## 0.1.0 - 2026-12-04',
      '- First',
    ].join('\n'),
  );
  expect(entry?.release).toMatchObject({
    version: '0.2.0',
    date: '2026-12-24',
    added: [{ title: 'Backups', text: 'Go back to any day.' }, { text: 'Only bold' }],
    fixed: [{ text: 'One thing' }],
  });
});

describe('installing', () => {
  test('downloads with progress, then waits for working agents before it backs up and installs', async () => {
    const t = fakeInstaller();
    await t.installer.start();
    t.world.working = 2;
    t.installer.download('0.2.0');
    expect(() => t.installer.download('0.2.0')).toThrow('busy');
    t.progress({ received: 10, total: 40 });
    expect(t.installer.state()).toEqual({
      phase: 'downloading',
      version: '0.2.0',
      received: 10,
      total: 40,
      working: 2,
    });
    await t.answer('update.download');
    expect(t.installer.state()).toEqual({ phase: 'ready', version: '0.2.0', working: 2 });
    await expect(t.installer.install('now')).rejects.toThrow('agents_working');
    await t.installer.install('idle');
    await Bun.sleep(30);
    expect(t.installer.state().phase).toBe('waiting');
    expect(t.requests).not.toContain('update.install');
    t.world.working = 0;
    await Bun.sleep(60);
    expect(t.requests.slice(-2)).toEqual(['backup', 'update.install']);
    expect(t.installer.state().phase).toBe('installing');
    t.installer.dispose();
  });

  test('says why it stopped: refused, stalled, cancelled, or no backup', async () => {
    const refused = fakeInstaller();
    await refused.installer.start();
    refused.installer.download('0.2.0');
    await refused.answer('update.download', new AppError('host_refused'));
    expect(refused.installer.state().phase).toBe('refused');

    refused.installer.download('0.2.0');
    refused.installer.cancel();
    expect(refused.installer.state()).toEqual({ phase: 'none', working: 0 });
    expect(refused.requests.at(-1)).toBe('update.cancel');
    // The late answer of a cancelled download changes nothing.
    await refused.answer('update.download');
    expect(refused.installer.state().phase).toBe('none');
    refused.installer.dispose();

    const stalled = fakeInstaller({ stallMs: 10 });
    await stalled.installer.start();
    stalled.installer.download('0.2.0');
    await Bun.sleep(40);
    expect(stalled.installer.state()).toMatchObject({ phase: 'failed', version: '0.2.0' });
    stalled.installer.dispose();

    const noBackup = fakeInstaller({ waiting: '0.2.0', backupFails: true });
    await noBackup.installer.start();
    await expect(noBackup.installer.install('now')).rejects.toThrow('backup_failed');
    expect(noBackup.requests).not.toContain('update.install');
    expect(noBackup.installer.state().phase).toBe('ready');
    noBackup.installer.found('0.3.0');
    expect(noBackup.installer.state().phase).toBe('none');
    noBackup.installer.dispose();
  });

  test('an agent that starts while the update is prepared is never stopped', async () => {
    let started = 0;
    const t = fakeInstaller({
      waiting: '0.2.0',
      prepare: async () => {
        started += 1;
        if (started < 3) t.world.working = 1;
      },
    });
    await t.installer.start();
    await expect(t.installer.install('now')).rejects.toThrow('agents_working');
    expect(t.installer.state()).toEqual({ phase: 'ready', version: '0.2.0', working: 1 });

    t.world.working = 0;
    await t.installer.install('idle');
    expect(t.installer.state()).toEqual({ phase: 'waiting', version: '0.2.0', working: 1 });
    expect(t.requests).not.toContain('update.install');
    // A check that finds something newer doesn't end the wait.
    t.installer.found('0.3.0');
    expect(t.installer.state().phase).toBe('waiting');

    t.world.working = 0;
    await Bun.sleep(60);
    expect(t.requests.slice(-3)).toEqual(['update.prepare', 'backup', 'update.install']);
    t.installer.dispose();
  });

  test('installs by itself only while Usagii opens, and never late', async () => {
    const open = fakeInstaller({ waiting: '0.2.0', opening: false });
    await open.installer.start();
    await open.installer.installAtOpening();
    expect(open.requests).toEqual(['update.status']);
    expect(open.installer.state().phase).toBe('ready');
    open.installer.dispose();

    const offline = fakeInstaller({
      waiting: '0.2.0',
      prepare: () => Promise.reject(new AppError('host_timeout')),
    });
    await offline.installer.start();
    await offline.installer.installAtOpening();
    expect(offline.installer.state().phase).toBe('ready');
    expect(offline.requests).not.toContain('backup');
    offline.installer.dispose();

    const opening = fakeInstaller({ waiting: '0.2.0' });
    await opening.installer.start();
    void opening.installer.installAtOpening();
    await Bun.sleep(5);
    expect(opening.requests.slice(1)).toEqual(['update.prepare', 'backup', 'update.install']);
    opening.installer.dispose();
  });

  test('offline or refused while preparing: no backup, nothing installed', async () => {
    for (const [code, phase] of [
      ['host_failed', 'failed'],
      ['host_refused', 'refused'],
    ] as const) {
      const t = fakeInstaller({
        waiting: '0.2.0',
        prepare: () => Promise.reject(new AppError(code)),
      });
      await t.installer.start();
      await t.installer.install('now');
      expect(t.installer.state().phase).toBe(phase);
      expect(t.requests).toEqual(['update.status', 'update.prepare', 'update.cancel']);
      t.installer.dispose();
    }
  });

  test('the first start after an update knows the version before', () => {
    const file = join(tmpdir(), `usagii-version-${crypto.randomUUID()}`);
    try {
      expect(rememberVersion(file, '0.1.0', isNewerVersion)).toBeUndefined();
      expect(rememberVersion(file, '0.2.0', isNewerVersion)).toBe('0.1.0');
      expect(rememberVersion(file, '0.2.0', isNewerVersion)).toBeUndefined();
    } finally {
      rmSync(file, { force: true });
    }
  });
});

test('release notes keep one plain line per bullet, sorted by heading', () => {
  expect(
    parseReleaseNotes(
      [
        "## What's Changed",
        '* Faster **chats** by @someone in https://github.com/a/b/pull/1',
        '## Bug fixes',
        '- Fixed [the terminal](https://example.com)',
        '## New Contributors',
        '* @someone made their first contribution',
        '**Full Changelog**: https://github.com/a/b/compare/1...2',
      ].join('\n'),
    ),
  ).toEqual({ improved: [{ text: 'Faster chats' }], fixed: [{ text: 'Fixed the terminal' }] });
});

describe('channels', () => {
  test('Stable never offers a pre-release, whatever GitHub calls it', async () => {
    const realFetch = globalThis.fetch;
    const release = (tag: string, prerelease: boolean) => ({
      tag_name: tag,
      html_url: `https://example.com/${tag}`,
      prerelease,
    });
    globalThis.fetch = (async () =>
      Response.json([
        release('v0.4.0-beta.1', false),
        release('v0.3.0', true),
        release('v0.2.0', false),
      ])) as unknown as typeof fetch;
    try {
      const stable = await fetchLatestRelease('stable', '0.1.0');
      expect(stable.version).toBe('0.2.0');
      expect(stable.releases?.map((entry) => entry.version)).toEqual(['0.2.0']);
      expect((await fetchLatestRelease('beta', '0.1.0')).version).toBe('0.4.0-beta.1');
      // Going back to Stable keeps the newer beta.
      expect((await fetchLatestRelease('stable', '0.4.0-beta.1')).status).toBe('current');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('installing automatically looks and downloads as soon as it is switched on', async () => {
    const router = new AppRouter();
    const t = fakeInstaller();
    await t.installer.start();
    const value = {
      ...UPDATE_SETTINGS_DEFAULTS,
      automatic: false,
      install: 'ask' as 'ask' | 'auto',
    };
    let change = (): void => {};
    let checks = 0;
    const updates = attachUpdates({
      router,
      version: '0.1.0',
      fetchLatest: async () => {
        checks += 1;
        return { status: 'available', version: '0.2.0', url: 'https://example.com' };
      },
      openUrl: async () => {},
      settings: {
        get: async () => value,
        onChange: (_key: string, listener: () => void) => {
          change = listener;
          return () => {};
        },
      } as unknown as Parameters<typeof attachUpdates>[0]['settings'],
      installer: t.installer,
    });
    change();
    await Bun.sleep(5);
    expect(checks).toBe(0);
    value.install = 'auto';
    change();
    await Bun.sleep(5);
    expect(checks).toBe(1);
    expect(t.installer.state()).toMatchObject({ phase: 'downloading', version: '0.2.0' });
    updates.dispose();
    t.installer.dispose();
  });

  test('going back to Stable drops the beta that was found and downloaded', async () => {
    const router = new AppRouter();
    const t = fakeInstaller({ waiting: '0.3.0-beta.1' });
    await t.installer.start();
    const value = {
      ...UPDATE_SETTINGS_DEFAULTS,
      automatic: false,
      channel: 'beta' as 'beta' | 'stable',
    };
    let change = (): void => {};
    const checks: string[] = [];
    const updates = attachUpdates({
      router,
      version: '0.1.0',
      fetchLatest: async (channel) => {
        checks.push(channel);
        return { status: 'available', version: '0.3.0-beta.1', url: 'https://example.com' };
      },
      openUrl: async () => {},
      settings: {
        get: async () => value,
        onChange: (_key: string, listener: () => void) => {
          change = listener;
          return () => {};
        },
      } as unknown as Parameters<typeof attachUpdates>[0]['settings'],
      installer: t.installer,
    });
    const checked = eventOf(router, 'updates.checked');
    await router.call('updates.check', {});
    await checked;
    await updates.followChannel();
    expect(t.installer.state().phase).toBe('ready');

    value.channel = 'stable';
    change();
    await Bun.sleep(5);
    expect(t.requests.at(-1)).toBe('update.discard');
    expect(t.installer.state()).toEqual({ phase: 'none', working: 0 });
    expect((await router.call('updates.info', {})).last).toBeUndefined();
    await expect(router.call('updates.download', {})).rejects.toThrow('not_found');
    // "When I ask" means no check by itself.
    expect(checks).toEqual(['beta']);
    updates.dispose();
    t.installer.dispose();
  });
});

test('looks by itself but asks before downloading, on Stable, unless changed', () => {
  expect(UPDATE_SETTINGS_DEFAULTS).toEqual({ automatic: true, install: 'ask', channel: 'stable' });
});

describe('updates', () => {
  test('compares versions and reports available or offline checks', async () => {
    expect(isNewerVersion('0.2.0', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('v0.0.9', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.2.0', '0.2.0-beta.2')).toBe(true);
    expect(isNewerVersion('0.2.0-beta.10', '0.2.0-beta.2')).toBe(true);
    expect(isNewerVersion('0.2.0-beta.2', '0.2.0')).toBe(false);
    expect(isNewerVersion('latest', '0.1.0')).toBe(false);

    const router = new AppRouter();
    const opened: string[] = [];
    let fail = false;
    let channelSeen = '';
    attachUpdates({
      router,
      version: '0.1.0',
      fetchLatest: async (channel) => {
        channelSeen = channel;
        if (fail) throw new Error('offline');
        return {
          status: 'available',
          version: '0.2.0',
          url: 'https://example.com/release',
          releases: [
            { version: '0.2.0', date: '2026-12-22T00:00:00Z', added: [{ text: 'Backups' }] },
          ],
        };
      },
      openUrl: async (url) => {
        opened.push(url);
      },
      settings,
      installer: fakeInstaller().installer,
      shipped: [
        { version: '0.2.0', date: '2026-12-22' },
        { version: '0.1.0', date: '2026-12-04' },
      ],
    });

    const info = await router.call('updates.info', {});
    expect(info.version).toBe('0.1.0');
    expect(info.releases.map((entry) => entry.version)).toEqual(['0.2.0', '0.1.0']);
    expect(info.last).toBeUndefined();

    const found = eventOf(router, 'updates.checked');
    const { checkId } = await router.call('updates.check', {});
    expect(await found).toMatchObject({
      checkId,
      status: 'available',
      version: '0.2.0',
      url: 'https://example.com/release',
    });
    expect(channelSeen).toBe('stable');
    const after = await router.call('updates.info', {});
    expect(after.releases.map((entry) => entry.version)).toEqual(['0.2.0', '0.1.0']);
    expect(after.releases[0]?.added).toEqual([{ text: 'Backups' }]);
    expect(after.last).toMatchObject({ status: 'available', version: '0.2.0' });

    await router.call('updates.open', { url: 'https://example.com/release' });
    expect(opened).toEqual(['https://example.com/release']);
    try {
      await router.call('updates.open', { url: 'http://example.com/release' });
      throw new Error('expected invalid_url');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('invalid_url');
    }

    fail = true;
    const offline = eventOf(router, 'updates.checked');
    await router.call('updates.check', {});
    expect((await offline).status).toBe('offline');
  });
});
