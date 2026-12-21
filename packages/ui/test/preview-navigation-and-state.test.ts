import { afterEach, describe, expect, mock, test } from 'bun:test';
import { createI18n, resolveLocale, translate } from '../src/i18n/catalog';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { JA_CATALOG } from '../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../src/i18n/locales/zh-Hant';
import { previewErrorKey } from '../src/i18n/preview-error';
import type { CatalogKey } from '../src/i18n/types';
import {
  parseAddressInput,
  securityIndicator,
  shouldOpenExternal,
} from '../src/lib/preview-address-bar';
import { createPreviewHistory } from '../src/lib/preview-history';
import {
  connectKeyRelay,
  createTauriPreviewIpc,
  type PreviewBrokerStatusSnapshot,
  type RelayedKey,
  type TauriListenFn,
} from '../src/lib/preview-ipc';
import { createPreviewSession, redactPreviewNote } from '../src/lib/preview-session';
import {
  BEFOREUNLOAD_DIRTY_GUARD_SCRIPT,
  createPreviewUnloadManager,
  DEFAULT_IDLE_UNLOAD_MS,
  getGlobalIdleUnloadMs,
  IDLE_UNLOAD_MANUAL_VERIFICATION_ROW,
  type PreviewUnloadPort,
  parseDirtyStateMessage,
  resetGlobalIdleUnloadMs,
  setGlobalIdleUnloadMs,
} from '../src/lib/preview-unload';

// ---------------------------------------------------------------------------
// 1. Address bar parsing, security indicator & external open
// ---------------------------------------------------------------------------

describe('preview address bar', () => {
  test.each([
    ['https://example.com/docs?lang=en', 'https://example.com/docs?lang=en'],
    ['http://example.com/docs', 'http://example.com/docs'],
    ['example.com', 'https://example.com/'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['127.0.0.1:3000', 'http://127.0.0.1:3000/'],
  ])('parses %s as a navigation target', (input, url) => {
    expect(parseAddressInput(input)).toEqual({ kind: 'url', url });
  });

  test.each([
    ['weather', 'weather'],
    ['cats & dogs', 'cats%20%26%20dogs'],
    ['?example.com', 'example.com'],
  ])('searches DuckDuckGo for %s', (input, encodedQuery) => {
    expect(parseAddressInput(input)).toEqual({
      kind: 'search',
      url: `https://duckduckgo.com/?q=${encodedQuery}`,
    });
  });

  test('supports a configured engine but rejects a forbidden search target', () => {
    expect(
      parseAddressInput('cats & dogs', {
        searchEngine: 'https://example.com/search?q={query}',
      }),
    ).toEqual({ kind: 'search', url: 'https://example.com/search?q=cats%20%26%20dogs' });
    expect(
      parseAddressInput('cats & dogs', {
        searchEngine: 'http://localhost:1420/?q={query}',
      }),
    ).toEqual({ kind: 'invalid', url: null });
  });

  test('passes its generated search URL through existing preview target validation', async () => {
    const status: PreviewBrokerStatusSnapshot = {
      targetId: 'preview-1',
      kind: 'isolated_webview2',
      url: 'https://example.com/',
      isolationVerdict: 'proven',
      certificationKind: 'isolated_webview2_brokered',
      isWebView2Certification: true,
      isRealDeviceCertification: false,
      attachedBy: null,
      navigationGeneration: 1,
    };
    const opened: unknown[] = [];
    const ipc = createTauriPreviewIpc(async <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'preview_broker_status') return status as T;
      if (cmd === 'preview_open') {
        opened.push(args?.url);
        return { ...status, url: args?.url, attachedBy: 'preview-ui' } as T;
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });
    const session = createPreviewSession({ ipc });
    const result = parseAddressInput('cats & dogs');
    if (result.kind !== 'search') throw new Error('Expected a search URL');

    await session.loadStatus();
    expect(await session.navigateTo(result.url)).toBe(true);
    expect(opened).toEqual([result.url]);
  });

  test.each([
    'javascript:void(0)',
    'file:///index.html',
    'data:text/plain,hello',
    'tauri://localhost',
    'https://tauri.localhost/',
    'https://app.tauri.localhost/',
    'app.tauri.localhost',
    'http://localhost:1420/',
    'localhost:1420',
    'http://127.0.0.1:1420/',
  ])('rejects %s without turning it into a search', (input) => {
    expect(parseAddressInput(input)).toEqual({ kind: 'invalid', url: null });
  });

  test('reports the security indicator from the URL scheme', () => {
    expect(securityIndicator('https://example.com/')).toBe('secure');
    expect(securityIndicator('http://example.com/')).toBe('insecure');
    expect(securityIndicator('file:///index.html')).toBe('none');
    expect(securityIndicator('')).toBe('none');
  });

  test('requests external open only for Ctrl+Enter', () => {
    expect(shouldOpenExternal({ key: 'Enter', ctrlKey: true })).toBe(true);
    expect(shouldOpenExternal({ key: 'Enter', ctrlKey: false })).toBe(false);
    expect(shouldOpenExternal({ key: 'Escape', ctrlKey: true })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. Preview i18n catalog & code-only errors
// ---------------------------------------------------------------------------

const REQUIRED_PREVIEW_KEYS = [
  'preview.title',
  'preview.url.label',
  'preview.url.placeholder',
  'preview.url.open',
  'preview.status.isolated',
  'preview.status.blocked',
  'preview.status.independentChromium',
  'preview.status.emulatedNotRealDevice',
  'preview.status.mixedDpi',
  'preview.device.label',
  'preview.device.rotate',
  'preview.device.touch',
  'preview.device.width',
  'preview.device.height',
  'preview.device.scale',
  'preview.device.applyFailed',
  'preview.device.fitPane',
  'preview.device.schemeAuto',
  'preview.device.groupResponsive',
  'preview.device.groupPhones',
  'preview.device.groupTablets',
  'preview.device.groupDesktop',
  'preview.preset.responsive',
  'preview.preset.custom',
  'preview.preset.iphoneSe',
  'preview.preset.iphone14ProMax',
  'preview.preset.ipadMini',
  'preview.preset.ipadPro',
  'preview.preset.laptop',
  'preview.preset.desktop1280',
  'preview.preset.tabletIpad',
  'preview.preset.mobileIphone',
  'preview.preset.androidPixel',
  'preview.freeze.start',
  'preview.freeze.resume',
  'preview.tools.label',
  'preview.tools.box',
  'preview.tools.freehand',
  'preview.tools.arrow',
  'preview.tools.text',
  'preview.overlay.label',
  'preview.overlay.instructions',
  'preview.overlay.keyboardStart',
  'preview.overlay.keyboardCommit',
  'preview.overlay.keyboardCancel',
  'preview.overlay.clear',
  'preview.overlay.defaultTextLabel',
  'preview.note.label',
  'preview.note.placeholder',
  'preview.send.review',
  'preview.inspector.open',
  'preview.inspector.title',
  'preview.inspector.description',
  'preview.dialog.title',
  'preview.dialog.description',
  'preview.dialog.region',
  'preview.dialog.shapeCount',
  'preview.dialog.frameHash',
  'preview.dialog.noteLabel',
  'preview.dialog.noAutoForward',
  'preview.dialog.cancel',
  'preview.dialog.confirm',
  'preview.focus.enterPreview',
  'preview.focus.returnToShell',
  'preview.streaming.label',
  'preview.announce.frozen',
  'preview.announce.unfrozen',
  'preview.announce.placementStarted',
  'preview.announce.shapeCommitted',
  'preview.announce.placementCancelled',
  'preview.announce.sent',
  'preview.announce.navigated',
  'preview.announce.nativeHidden',
  'preview.error.isolationBlocked',
  'preview.error.alreadyAttached',
  'preview.error.forbiddenTarget',
  'preview.error.unauthorizedPeer',
  'preview.error.staleNavigation',
  'preview.error.portCollision',
  'preview.error.unpinnedBaseline',
  'preview.error.unredactedExportForbidden',
  'preview.error.invalidUrl',
  'preview.error.notFrozen',
  'preview.error.browserCrashLoop',
  'preview.error.operationFailed',
] as const;

function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1] ?? '').sort();
}

describe('four-locale M5 preview catalog and code-only errors', () => {
  test('all four locales define every required preview key with identical placeholders', () => {
    const catalogs = [
      ['en', EN_CATALOG],
      ['zh-Hans', ZH_HANS_CATALOG],
      ['zh-Hant', ZH_HANT_CATALOG],
      ['ja', JA_CATALOG],
    ] as const;

    const enMap = EN_CATALOG as Readonly<Record<string, string>>;
    for (const key of REQUIRED_PREVIEW_KEYS) {
      expect(typeof enMap[key]).toBe('string');
      expect((enMap[key] ?? '').trim().length).toBeGreaterThan(0);
    }

    for (const [locale, catalog] of catalogs) {
      const map = catalog as Readonly<Record<string, string>>;
      for (const key of REQUIRED_PREVIEW_KEYS) {
        const value = map[key];
        expect(typeof value).toBe('string');
        expect((value ?? '').trim().length).toBeGreaterThan(0);
        expect(placeholdersOf(value ?? ''), `${locale}:${key}`).toEqual(
          placeholdersOf(enMap[key] ?? ''),
        );
      }
    }
  });

  test('resolveLocale and translate fall back to English cleanly and format numbers via Intl', () => {
    expect(resolveLocale('fr-FR')).toBe('en');
    const i18n = createI18n('ja');
    expect(i18n.setLocale('fr-FR')).toBe('en');
    expect(i18n.locale()).toBe('en');
    const title = translate('en', 'preview.title' as CatalogKey);
    expect(title).toBe((EN_CATALOG as Readonly<Record<string, string>>)['preview.title'] ?? '');
    const countFormatted = translate('en', 'preview.dialog.shapeCount' as CatalogKey, {
      count: 1280,
    });
    expect(countFormatted).toContain(new Intl.NumberFormat('en').format(1280));
  });

  test('previewErrorKey maps known codes safely and never echoes raw paths or secrets', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['isolation_blocked', 'preview.error.isolationBlocked'],
      ['already_attached', 'preview.error.alreadyAttached'],
      ['forbidden_target', 'preview.error.forbiddenTarget'],
      ['unauthorized_peer', 'preview.error.unauthorizedPeer'],
      ['stale_navigation', 'preview.error.staleNavigation'],
      ['port_collision', 'preview.error.portCollision'],
      ['unpinned_baseline', 'preview.error.unpinnedBaseline'],
      ['unredacted_export_forbidden', 'preview.error.unredactedExportForbidden'],
      ['invalid_url', 'preview.error.invalidUrl'],
      ['not_frozen', 'preview.error.notFrozen'],
      ['browser_crash_loop', 'preview.error.browserCrashLoop'],
    ];

    for (const [code, expectedKey] of cases) {
      expect(previewErrorKey(code)).toBe(expectedKey as CatalogKey);
    }

    const i18n = createI18n('en');
    const leakedSecret = 'Bearer sk-secret-99999 C:\\Users\\demo\\secret.json';
    const mappedKey = previewErrorKey(leakedSecret);
    expect(mappedKey).toBe('preview.error.operationFailed' as CatalogKey);
    const rendered = i18n.t(mappedKey);
    expect(rendered).not.toContain('sk-secret');
    expect(rendered).not.toContain('C:\\Users');
  });
});

// ---------------------------------------------------------------------------
// 3. Preview visit history
// ---------------------------------------------------------------------------

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

const olderVisit = { url: 'https://example.com/Guide', title: 'Docs', visitedAt: 100 };
const newerVisit = { url: 'https://example.com/help', title: 'Setup Guide', visitedAt: 200 };
const otherVisit = { url: 'https://example.net/news', title: 'News', visitedAt: 300 };

describe('preview history', () => {
  test('persists visits and matches URLs or titles case-insensitively, newest first', () => {
    const options = { projectId: 'alpha', storage: memoryStorage() };
    const history = createPreviewHistory(options);
    history.record(newerVisit);
    history.record(otherVisit);
    history.record(olderVisit);

    const reopened = createPreviewHistory(options);
    expect(reopened.suggest('gUiDe')).toEqual([newerVisit, olderVisit]);
    expect(reopened.suggest('missing')).toEqual([]);
  });

  test('drops a visit when the annotation redactor flags its query string', () => {
    const storage = memoryStorage();
    const options = { projectId: 'alpha', storage };
    const history = createPreviewHistory(options);
    const safe = { ...olderVisit, url: `${olderVisit.url}?lang=en` };
    const flagged = { ...newerVisit, url: `${newerVisit.url}?lang=en&api_key=fixture-value` };
    const query = new URL(flagged.url).search;
    expect(redactPreviewNote(query)).not.toBe(query);

    history.record(safe);
    history.record(flagged);

    expect(history.suggest('')).toEqual([safe]);
    expect(createPreviewHistory(options).suggest('')).toEqual([safe]);
    expect([...storage.values.values()].join('')).not.toContain('fixture-value');
  });

  test('caps persisted visits by recency', () => {
    const options = { projectId: 'alpha', storage: memoryStorage(), maxEntries: 2 };
    const history = createPreviewHistory(options);
    history.record(olderVisit);
    history.record(newerVisit);
    history.record(otherVisit);

    expect(createPreviewHistory(options).suggest('')).toEqual([otherVisit, newerVisit]);
  });

  test('removes a single URL and clears only the current project', () => {
    const storage = memoryStorage();
    const alphaOptions = { projectId: 'alpha', storage };
    const betaOptions = { projectId: 'beta', storage };
    const alpha = createPreviewHistory(alphaOptions);
    alpha.record(olderVisit);
    alpha.record(newerVisit);

    const beta = createPreviewHistory(betaOptions);
    expect(beta.suggest('')).toEqual([]);
    beta.record(otherVisit);
    expect(createPreviewHistory(alphaOptions).suggest('')).toEqual([newerVisit, olderVisit]);

    alpha.remove(newerVisit.url);
    expect(createPreviewHistory(alphaOptions).suggest('')).toEqual([olderVisit]);
    alpha.clear();
    expect(createPreviewHistory(alphaOptions).suggest('')).toEqual([]);
    expect(createPreviewHistory(betaOptions).suggest('')).toEqual([otherVisit]);
  });

  test('moves selection up and down through the current suggestions', () => {
    const history = createPreviewHistory({ projectId: 'alpha', storage: memoryStorage() });
    history.record(olderVisit);
    history.record(newerVisit);
    history.record(otherVisit);
    const suggestions = history.suggest('guide');

    expect(suggestions[history.moveSelection(1)]).toEqual(newerVisit);
    expect(suggestions[history.moveSelection(1)]).toEqual(olderVisit);
    expect(suggestions[history.moveSelection(-1)]).toEqual(newerVisit);
  });
});

// ---------------------------------------------------------------------------
// 4. Preview key relay IPC
// ---------------------------------------------------------------------------

type RelayHandler = (event: { event: string; id: number; payload: unknown }) => void;

function fakeListen() {
  const handlers = new Map<string, RelayHandler>();
  const channels: string[] = [];
  const listen: TauriListenFn = async (channel, handler) => {
    channels.push(channel);
    handlers.set(channel, handler as RelayHandler);
    return () => {
      handlers.delete(channel);
    };
  };
  const send = (channel: string, payload: unknown) =>
    handlers.get(channel)?.({ event: channel, id: 1, payload });
  return { listen, send, channels };
}

const validRelayedKey: RelayedKey = {
  key: 't',
  ctrlKey: true,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false,
};

describe('preview key relay IPC', () => {
  test('parses the relay payload and delivers exactly its fields until unsubscribed', async () => {
    const { listen, send, channels } = fakeListen();
    const ipc = createTauriPreviewIpc(async () => undefined as never, listen);
    const handleRelayedKey = mock((_key: RelayedKey) => true);

    const unsubscribe = await connectKeyRelay(ipc, { handleRelayedKey });
    expect(channels).toEqual(['preview-key-relay']);

    send('preview-key-relay', validRelayedKey);
    expect(handleRelayedKey).toHaveBeenCalledTimes(1);
    expect(handleRelayedKey.mock.calls[0]?.[0]).toEqual(validRelayedKey);
    expect(Object.keys(handleRelayedKey.mock.calls[0]?.[0] ?? {}).sort()).toEqual([
      'altKey',
      'ctrlKey',
      'isComposing',
      'key',
      'metaKey',
      'shiftKey',
    ]);

    unsubscribe();
    send('preview-key-relay', validRelayedKey);
    expect(handleRelayedKey).toHaveBeenCalledTimes(1);
  });

  test('drops malformed payloads without throwing', async () => {
    const { listen, send } = fakeListen();
    const ipc = createTauriPreviewIpc(async () => undefined as never, listen);
    const handler = mock((_key: RelayedKey) => undefined);
    await ipc.subscribeKeyRelay?.(handler);

    const { isComposing, ...withoutComposing } = validRelayedKey;
    expect(isComposing).toBe(false);
    for (const payload of [
      null,
      undefined,
      'Ctrl+T',
      [],
      withoutComposing,
      { ...validRelayedKey, key: 1 },
      { ...validRelayedKey, key: '' },
      { ...validRelayedKey, ctrlKey: 'true' },
      { ...validRelayedKey, metaKey: 0 },
      { ...validRelayedKey, text: 'secret' },
      { ...validRelayedKey, token: 'a'.repeat(64) },
    ]) {
      expect(() => send('preview-key-relay', payload)).not.toThrow();
    }
    expect(handler).not.toHaveBeenCalled();

    send('preview-tab-event', validRelayedKey);
    expect(handler).not.toHaveBeenCalled();
  });

  test('a failed subscription surfaces a code-only error', async () => {
    const listen: TauriListenFn = async () => {
      throw new Error('C:\\Users\\secret');
    };
    const ipc = createTauriPreviewIpc(async () => undefined as never, listen);
    await expect(ipc.subscribeKeyRelay?.(() => undefined)).rejects.toMatchObject({
      code: 'operation_failed',
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Idle unload & beforeunload dirty-form guard
// ---------------------------------------------------------------------------

function createFakeUnloadPort() {
  const unloaded: string[] = [];
  const reloaded: Array<{ url: string; previousTabId: string; nextTabId: string }> = [];
  const switched: string[] = [];
  let nextSeq = 10;

  const port: PreviewUnloadPort = {
    async unloadTab(tabId) {
      unloaded.push(tabId);
    },
    async reloadUnloadedTab(url, previousTabId) {
      const nextTabId = `preview-${nextSeq++}`;
      reloaded.push({ url, previousTabId, nextTabId });
      return nextTabId;
    },
    async switchTab(tabId) {
      switched.push(tabId);
    },
  };

  return { port, unloaded, reloaded, switched };
}

describe('S11.34 idle unload and beforeunload dirty-form guard', () => {
  afterEach(() => {
    resetGlobalIdleUnloadMs();
  });

  test('uses ONE global configurable idle window defaulting to 4 hours', () => {
    expect(DEFAULT_IDLE_UNLOAD_MS).toBe(4 * 60 * 60 * 1000);
    expect(getGlobalIdleUnloadMs()).toBe(DEFAULT_IDLE_UNLOAD_MS);

    expect(setGlobalIdleUnloadMs(60_000)).toBe(60_000);
    expect(getGlobalIdleUnloadMs()).toBe(60_000);

    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => setGlobalIdleUnloadMs(invalid)).toThrow();
      expect(getGlobalIdleUnloadMs()).toBe(60_000);
    }

    resetGlobalIdleUnloadMs();
    expect(getGlobalIdleUnloadMs()).toBe(DEFAULT_IDLE_UNLOAD_MS);
  });

  test('hidden tabs below the idle limit are kept alive and not destroyed', async () => {
    let nowMs = 1_000;
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/1',
      title: 'One',
      active: false,
    });

    nowMs += DEFAULT_IDLE_UNLOAD_MS - 1;
    const evicted = await manager.sweepIdleTabs();
    expect(evicted).toEqual([]);
    expect(fake.unloaded).toEqual([]);
    expect(manager.getTabState('preview-1')).toMatchObject({
      hidden: true,
      unloaded: false,
      dirty: false,
    });

    const activatedId = await manager.onTabActivated('preview-1');
    expect(activatedId).toBe('preview-1');
    expect(fake.switched).toEqual(['preview-1']);
    expect(fake.reloaded).toEqual([]);
  });

  test('unloads an inactive tab past the configurable idle window and reloads it on selection', async () => {
    let nowMs = 10_000;
    setGlobalIdleUnloadMs(30_000);
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/1',
      title: 'One',
      active: false,
    });

    nowMs += 30_001;
    const evicted = await manager.sweepIdleTabs();
    expect(evicted).toEqual(['preview-1']);
    expect(fake.unloaded).toEqual(['preview-1']);
    expect(manager.getTabState('preview-0')?.unloaded).toBe(false);
    expect(manager.getTabState('preview-1')).toMatchObject({
      url: 'https://example.test/1',
      title: 'One',
      unloaded: true,
    });

    const reloadedId = await manager.onTabActivated('preview-1');
    expect(reloadedId).toBe('preview-10');
    expect(fake.reloaded).toEqual([
      { url: 'https://example.test/1', previousTabId: 'preview-1', nextTabId: 'preview-10' },
    ]);
    expect(manager.getTabState('preview-1')).toBeNull();
    expect(manager.getTabState('preview-10')).toMatchObject({
      tabId: 'preview-10',
      url: 'https://example.test/1',
      title: 'One',
      active: true,
      hidden: false,
      unloaded: false,
      lastActiveAt: nowMs,
    });
  });

  test('injected beforeunload dirty flag prevents unloading a tab with unsaved edits', async () => {
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).toContain('window.top !== window');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).toContain('beforeunload');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).toContain('chrome.webview');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).not.toContain('eval(');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).not.toContain('fetch(');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).not.toContain('XMLHttpRequest');

    expect(parseDirtyStateMessage({ kind: 'dirty_state', dirty: true })).toEqual({
      kind: 'dirty_state',
      dirty: true,
    });
    expect(parseDirtyStateMessage({ kind: 'dirty_state', dirty: false })).toEqual({
      kind: 'dirty_state',
      dirty: false,
    });
    for (const bad of [
      null,
      [],
      'dirty',
      { kind: 'dirty_state', dirty: 'yes' },
      { kind: 'other', dirty: true },
      { kind: 'dirty_state', dirty: true, extra: 1 },
    ]) {
      expect(parseDirtyStateMessage(bad)).toBeNull();
    }

    let nowMs = 50_000;
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/form',
      title: 'Form',
      active: false,
    });

    expect(manager.handleDirtyGuardMessage('preview-1', { kind: 'dirty_state', dirty: true })).toBe(
      true,
    );
    expect(manager.handleDirtyGuardMessage('preview-1', { kind: 'other' })).toBe(false);

    nowMs += DEFAULT_IDLE_UNLOAD_MS * 3;
    expect(await manager.sweepIdleTabs()).toEqual([]);
    expect(fake.unloaded).toEqual([]);
    expect(manager.getTabState('preview-1')).toMatchObject({ dirty: true, unloaded: false });

    manager.handleDirtyGuardMessage('preview-1', { kind: 'dirty_state', dirty: false });
    expect(await manager.sweepIdleTabs()).toEqual(['preview-1']);
    expect(fake.unloaded).toEqual(['preview-1']);
  });

  test('updates metadata, removes closed tabs, and stops polling cleanly on dispose', async () => {
    const nowMs = 1_000;
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/1',
      title: 'One',
      active: false,
    });
    manager.updateTabMeta('preview-1', { url: 'https://example.test/1b', title: 'Updated' });
    expect(manager.getTabState('preview-1')).toMatchObject({
      url: 'https://example.test/1b',
      title: 'Updated',
    });

    manager.startPolling(60_000);
    expect(manager.listStates()).toHaveLength(2);
    manager.removeTab('preview-1');
    expect(manager.listStates()).toHaveLength(1);

    manager.dispose();
    expect(manager.listStates()).toEqual([]);
    expect(await manager.sweepIdleTabs()).toEqual([]);
    expect(await manager.onTabActivated('preview-0')).toBeNull();
  });

  test('defines the R11 idle unload manual verification row without marking it passing', () => {
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.id).toBe('R11-idle-unload');
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.requirement).toBe('R11');
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.steps.length).toBeGreaterThanOrEqual(3);
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.status).toBe('pending');
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.status).not.toBe('passed');
  });
});
