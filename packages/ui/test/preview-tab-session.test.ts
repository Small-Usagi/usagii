// S11.22 API assumption: createPreviewTabSession({ ipc }) returns the accessors and
// methods in TabSession below. loadTabs() adopts the ordered snapshots and subscribes
// to per-tab events; dispose() unsubscribes and clears state, including closed URLs.
// Theme is profile-wide because all preview tabs share one profile.
import { describe, expect, test } from 'bun:test';

const SESSION_MODULE = '../src/lib/preview-tab-session';
const TAB_CAP_ERROR = 'tab_limit_reached';
const FIRST_URL = 'https://example.test/first';
const SECOND_URL = 'https://example.test/second';
const THIRD_URL = 'https://example.test/third';

type Theme = 'system' | 'light' | 'dark';

interface TabSnapshot {
  readonly tabId: string;
  readonly label: string;
  readonly url: string;
  readonly title: string;
  readonly faviconUrl: string | null;
  readonly generation: number;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

type TabEvent = { tabId: string; navigationGeneration: number } & (
  | { kind: 'started' | 'completed' }
  | { kind: 'failed'; errorCode: string }
  | { kind: 'process_failed'; failureKind: number }
  | { kind: 'committed' | 'url_changed'; url: string }
  | { kind: 'title_changed'; title: string }
  | { kind: 'favicon_changed'; faviconUrl: string | null }
  | { kind: 'history_changed'; canGoBack: boolean; canGoForward: boolean }
  | { kind: 'tab_opened'; tab: TabSnapshot }
);

interface TabSession {
  tabs(): readonly (TabSnapshot & { zoom: number })[];
  activeTabId(): string | null;
  errorCode(): string | null;
  theme(): Theme;
  loadTabs(): Promise<void>;
  openTab(url: string): Promise<boolean>;
  closeTab(tabId: string): Promise<boolean>;
  switchTab(tabId: string): Promise<boolean>;
  reopenClosedTab(): Promise<boolean>;
  setBounds(bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly bottomLeftRadius?: number;
    readonly bottomRightRadius?: number;
  }): void;
  setCovered(covered: boolean): void;
  setZoom(tabId: string, zoom: number): Promise<boolean>;
  setTheme(scheme: Theme): Promise<boolean>;
  dispose(): void;
}

function makeSnapshot(tabId: string, url: string): TabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: '',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

function makeFakeIpc(initialTabs: readonly TabSnapshot[], initialActiveTabId: string | null) {
  const tabs = new Map(initialTabs.map((tab) => [tab.tabId, tab]));
  let activeTabId = initialActiveTabId;
  const openCalls: string[] = [];
  const closeCalls: string[] = [];
  const switchCalls: string[] = [];
  const boundsCalls: Array<
    [
      string,
      {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
        readonly bottomLeftRadius?: number;
        readonly bottomRightRadius?: number;
      },
    ]
  > = [];
  const zoomCalls: Array<[string, number]> = [];
  const themeCalls: Theme[] = [];
  const listeners = new Set<(event: TabEvent) => void>();
  const tabIds = Array.from({ length: 8 }, (_, index) => `preview-${index}`);
  const noOp = async (): Promise<void> => {};

  return {
    openCalls,
    closeCalls,
    switchCalls,
    boundsCalls,
    zoomCalls,
    themeCalls,
    listeners,
    emit(event: TabEvent): void {
      for (const listener of listeners) {
        listener(event);
      }
    },
    port: {
      async listTabs() {
        return { tabs: [...tabs.values()], activeTabId };
      },
      async openTab(url: string): Promise<TabSnapshot> {
        openCalls.push(url);
        const tabId = tabIds.find((id) => !tabs.has(id));
        if (!tabId) {
          throw Object.assign(new Error('Tab capacity reached'), { code: TAB_CAP_ERROR });
        }
        const tab = makeSnapshot(tabId, url);
        tabs.set(tabId, tab);
        activeTabId = tabId;
        return tab;
      },
      async closeTab(tabId: string): Promise<void> {
        closeCalls.push(tabId);
        tabs.delete(tabId);
        if (activeTabId === tabId) {
          activeTabId = null;
        }
      },
      async switchTab(tabId: string): Promise<void> {
        switchCalls.push(tabId);
        activeTabId = tabId;
      },
      async setTabBounds(
        tabId: string,
        bounds: {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
          readonly bottomLeftRadius?: number;
          readonly bottomRightRadius?: number;
        },
      ): Promise<void> {
        boundsCalls.push([tabId, bounds]);
      },
      setTabVisibility: noOp,
      back: noOp,
      forward: noOp,
      reload: async (_tabId: string): Promise<void> => {},
      stop: noOp,
      hardReload: noOp,
      openDevtools: noOp,
      async setZoom(tabId: string, zoom: number): Promise<void> {
        zoomCalls.push([tabId, zoom]);
      },
      clearData: noOp,
      find: async () => '',
      async setTheme(scheme: Theme): Promise<void> {
        themeCalls.push(scheme);
      },
      openExternal: noOp,
      async subscribeTabEvents(listener: (event: TabEvent) => void): Promise<() => void> {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
}

async function makeSession(
  tabs: readonly TabSnapshot[] = [],
  activeTabId: string | null = null,
  overrides: Partial<ReturnType<typeof makeFakeIpc>['port']> & {
    setTabSuspended?: (tabId: string, suspended: boolean) => Promise<void>;
  } = {},
) {
  const { createPreviewTabSession } = (await import(SESSION_MODULE)) as {
    createPreviewTabSession(options: { ipc: ReturnType<typeof makeFakeIpc>['port'] }): TabSession;
  };
  const fake = makeFakeIpc(tabs, activeTabId);
  const session = createPreviewTabSession({ ipc: { ...fake.port, ...overrides } });
  await session.loadTabs();
  return { session, fake };
}

describe('S11.18 preview tab session', () => {
  test('opens one homepage for concurrent empty-pane requests and keeps it hidden while covered', async () => {
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([], null);
    const visibility: Array<[string, boolean]> = [];
    const homepage = 'https://example.test/home';
    const session = createPreviewTabSession({
      homepage: () => homepage,
      ipc: {
        ...fake.port,
        async setTabVisibility(tabId, visible) {
          visibility.push([tabId, visible]);
        },
      },
    });
    try {
      await session.loadTabs();
      await Promise.all([session.ensureHomepageTab(), session.ensureHomepageTab()]);
      expect(fake.openCalls).toEqual([homepage]);
      expect(visibility).toEqual([['preview-0', false]]);
    } finally {
      session.dispose();
    }
  });

  test('keeps tab order across opens, switches and closing an inactive tab', async () => {
    const first = makeSnapshot('preview-2', FIRST_URL);
    const second = makeSnapshot('preview-0', SECOND_URL);
    const { session, fake } = await makeSession([first, second], second.tabId);
    const ids = () => session.tabs().map((tab) => tab.tabId);

    expect(ids()).toEqual([first.tabId, second.tabId]);
    expect(session.activeTabId()).toBe(second.tabId);
    expect(await session.openTab(THIRD_URL)).toBe(true);
    expect(fake.openCalls).toEqual([THIRD_URL]);
    expect(ids()).toEqual([first.tabId, second.tabId, 'preview-1']);
    expect(session.activeTabId()).toBe('preview-1');

    expect(await session.switchTab(first.tabId)).toBe(true);
    expect(fake.switchCalls.at(-1)).toBe(first.tabId);
    expect(session.activeTabId()).toBe(first.tabId);
    expect(ids()).toEqual([first.tabId, second.tabId, 'preview-1']);
    expect(await session.closeTab(second.tabId)).toBe(true);
    expect(fake.closeCalls).toEqual([second.tabId]);
    expect(ids()).toEqual([first.tabId, 'preview-1']);
    expect(session.activeTabId()).toBe(first.tabId);
  });

  test('closing the active tab activates a neighbour, or none when there are no tabs left', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const third = makeSnapshot('preview-2', THIRD_URL);
    const { session } = await makeSession([first, second, third], third.tabId);

    await session.closeTab(third.tabId);
    expect(session.activeTabId()).toBe(second.tabId);
    await session.closeTab(second.tabId);
    expect(session.activeTabId()).toBe(first.tabId);
    await session.closeTab(first.tabId);
    expect(session.activeTabId()).toBeNull();
    expect(session.tabs()).toEqual([]);
  });

  test('reopens closed tabs last-first with their last reported URLs', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session, fake } = await makeSession([first, second], second.tabId);
    const updatedUrl = `${SECOND_URL}/updated`;
    fake.emit({
      tabId: second.tabId,
      navigationGeneration: 1,
      kind: 'url_changed',
      url: updatedUrl,
    });

    await session.closeTab(first.tabId);
    await session.closeTab(second.tabId);
    expect(await session.reopenClosedTab()).toBe(true);
    expect(session.tabs().find((tab) => tab.tabId === session.activeTabId())?.url).toBe(updatedUrl);
    expect(await session.reopenClosedTab()).toBe(true);
    expect(session.tabs().find((tab) => tab.tabId === session.activeTabId())?.url).toBe(FIRST_URL);
    expect(await session.reopenClosedTab()).toBe(false);
    expect(fake.openCalls).toEqual([updatedUrl, FIRST_URL]);
  });

  test('drops stale events using each tab’s own navigation generation', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session, fake } = await makeSession([first, second], first.tabId);
    const tab = (tabId: string) => session.tabs().find((entry) => entry.tabId === tabId);
    const currentUrl = `${FIRST_URL}/current`;
    fake.emit({ tabId: first.tabId, navigationGeneration: 4, kind: 'started' });
    fake.emit({ tabId: first.tabId, navigationGeneration: 4, kind: 'committed', url: currentUrl });
    fake.emit({
      tabId: first.tabId,
      navigationGeneration: 4,
      kind: 'title_changed',
      title: 'Current',
    });
    fake.emit({ tabId: first.tabId, navigationGeneration: 3, kind: 'completed' });
    fake.emit({ tabId: first.tabId, navigationGeneration: 3, kind: 'url_changed', url: FIRST_URL });
    fake.emit({
      tabId: second.tabId,
      navigationGeneration: 1,
      kind: 'title_changed',
      title: 'Other',
    });

    expect(tab(first.tabId)).toMatchObject({
      generation: 4,
      url: currentUrl,
      title: 'Current',
      loading: true,
    });
    expect(tab(second.tabId)).toMatchObject({ generation: 1, title: 'Other' });
  });

  test('updates both history flags only on the tab named by history_changed', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session, fake } = await makeSession([first, second], first.tabId);
    const flags = () => session.tabs().map((tab) => [tab.canGoBack, tab.canGoForward]);
    const event = {
      tabId: second.tabId,
      navigationGeneration: 1,
      kind: 'history_changed',
    } as const;

    fake.emit({ ...event, canGoBack: true, canGoForward: false });
    expect(flags()).toEqual([
      [false, false],
      [true, false],
    ]);
    fake.emit({ ...event, canGoBack: false, canGoForward: true });
    expect(flags()).toEqual([
      [false, false],
      [false, true],
    ]);
  });

  test('started, completed and failed events track loading independently for each tab', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session, fake } = await makeSession([first, second], first.tabId);
    const loading = () => session.tabs().map((tab) => tab.loading);

    expect(loading()).toEqual([false, false]);
    fake.emit({ tabId: first.tabId, navigationGeneration: 1, kind: 'started' });
    expect(loading()).toEqual([true, false]);
    fake.emit({ tabId: second.tabId, navigationGeneration: 1, kind: 'started' });
    expect(loading()).toEqual([true, true]);
    fake.emit({ tabId: first.tabId, navigationGeneration: 1, kind: 'completed' });
    expect(loading()).toEqual([false, true]);
    fake.emit({
      tabId: second.tabId,
      navigationGeneration: 1,
      kind: 'failed',
      errorCode: 'operation_failed',
    });
    expect(loading()).toEqual([false, false]);
  });

  test('remembers each tab’s zoom across switches', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session, fake } = await makeSession([first, second], first.tabId);

    await session.setZoom(first.tabId, 1.25);
    await session.switchTab(second.tabId);
    await session.setZoom(second.tabId, 0.8);
    await session.switchTab(first.tabId);

    expect(fake.zoomCalls).toEqual([
      [first.tabId, 1.25],
      [second.tabId, 0.8],
    ]);
    expect(session.tabs().map(({ zoom }) => zoom)).toEqual([1.25, 0.8]);
  });

  test('sets the shared profile theme once for all tabs', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session, fake } = await makeSession([first, second], first.tabId);

    expect(await session.setTheme('dark')).toBe(true);
    expect(session.theme()).toBe('dark');
    expect(await session.switchTab(second.tabId)).toBe(true);
    expect(session.activeTabId()).toBe(second.tabId);
    expect(session.theme()).toBe('dark');
    expect(fake.themeCalls).toEqual(['dark']);
  });

  test('supports eight tabs and surfaces the port’s cap error without changing the tab list', async () => {
    const { session, fake } = await makeSession();
    const urls = Array.from({ length: 8 }, (_, index) => `https://example.test/tab-${index}`);
    for (const url of urls) {
      expect(await session.openTab(url)).toBe(true);
    }
    const activeBefore = session.activeTabId();
    const overflow = 'https://example.test/overflow';

    expect(await session.openTab(overflow)).toBe(false);
    expect(fake.openCalls.at(-1)).toBe(overflow);
    expect(session.errorCode()).toBe(TAB_CAP_ERROR);
    expect(session.tabs().map((tab) => tab.url)).toEqual(urls);
    expect(session.activeTabId()).toBe(activeBefore);
  });

  test('dispose clears tabs, selection, errors, and closed history and unsubscribes', async () => {
    const { session, fake } = await makeSession();
    for (let index = 0; index < 8; index += 1) {
      await session.openTab(`https://example.test/tab-${index}`);
    }
    await session.closeTab('preview-0');
    await session.openTab(FIRST_URL);
    await session.openTab(SECOND_URL);
    expect(session.errorCode()).toBe(TAB_CAP_ERROR);
    expect(fake.listeners.size).toBe(1);
    const opensBefore = fake.openCalls.length;

    session.dispose();

    expect(session.tabs()).toEqual([]);
    expect(session.activeTabId()).toBeNull();
    expect(session.errorCode()).toBeNull();
    expect(fake.listeners.size).toBe(0);
    expect(await session.reopenClosedTab()).toBe(false);
    expect(fake.openCalls).toHaveLength(opensBefore);
  });

  test('tab_opened immediately sends cached bounds including corner radii even when bounds are unchanged', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const { session, fake } = await makeSession([first], first.tabId);
    const rect = {
      x: 500,
      y: 90,
      width: 480,
      height: 620,
      bottomLeftRadius: 23,
      bottomRightRadius: 23,
    };

    session.setBounds(rect);
    expect(fake.boundsCalls).toEqual([['preview-0', rect]]);
    fake.boundsCalls.length = 0;

    const second = makeSnapshot('preview-1', SECOND_URL);
    fake.emit({ kind: 'tab_opened', tabId: second.tabId, navigationGeneration: 0, tab: second });

    expect(fake.boundsCalls).toEqual([['preview-1', rect]]);
  });

  test('uncovering re-sends the latest bounds, never a rectangle captured earlier while a pane was sliding', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const { session, fake } = await makeSession([first], first.tabId);
    const midSlide = { x: 1200, y: 90, width: 480, height: 620 };
    const settled = { x: 500, y: 90, width: 480, height: 620 };

    session.setBounds(midSlide);
    session.setCovered(false);
    // The pane keeps moving after the uncover was queued, and finally settles.
    session.setBounds(settled);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fake.boundsCalls.at(-1)).toEqual(['preview-0', settled]);
  });
  test('popover glides stay off until the host confirms the new tab bounds', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    let confirm!: () => void;
    const { session } = await makeSession([first], first.tabId, {
      setTabBounds: () =>
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
    });
    const later = () => performance.now() + 10_000;
    session.setBounds({ x: 500, y: 90, width: 480, height: 620 });
    expect(isNativeSurfaceSettling(later())).toBe(true);
    confirm();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });
  test("a hidden tab's working move does not clear the shown tab's failed move", async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const { session } = await makeSession([first, second], first.tabId, {
      setTabBounds: async (tabId: string) => {
        if (tabId === 'preview-0') throw new Error('host refused');
      },
    });
    session.setCovered(false);
    const later = () => performance.now() + 10_000;
    session.setBounds({ x: 500, y: 90, width: 480, height: 620 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(true);
    resetOverlayBoundsRegistry();
  });

  test('covering a tab whose move failed keeps glides off until the host confirms the hide', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    let confirmHide!: () => void;
    const hidden = new Promise<void>((resolve) => {
      confirmHide = resolve;
    });
    let holdHides = false;
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([first], first.tabId);
    const session = createPreviewTabSession({
      ipc: {
        ...fake.port,
        async setTabBounds() {
          throw new Error('host refused');
        },
        async setTabVisibility(_tabId, visible) {
          if (!visible && holdHides) await hidden;
        },
      },
    });
    await session.loadTabs();
    holdHides = true;
    session.setCovered(false);
    const later = () => performance.now() + 10_000;
    session.setBounds({ x: 500, y: 90, width: 480, height: 620 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    session.setCovered(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(true);
    confirmHide();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('a retried hide that works lets glides run again after an earlier hide failed', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    let failHides = false;
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([first], first.tabId);
    const session = createPreviewTabSession({
      ipc: {
        ...fake.port,
        async setTabVisibility(_tabId, visible) {
          if (!visible && failHides) throw new Error('hide refused');
        },
      },
    });
    await session.loadTabs();
    session.setCovered(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const later = () => performance.now() + 10_000;
    failHides = true;
    session.setCovered(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(true);
    failHides = false;
    await session.resyncVisibility();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('a tab with no recorded visibility keeps glides off when its first hide fails', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([first], first.tabId);
    const session = createPreviewTabSession({
      ipc: {
        ...fake.port,
        async setTabVisibility(_tabId, visible) {
          if (!visible) throw new Error('hide refused');
        },
      },
    });
    // The host opened the tab shown; the pane starts covered, so its first hide is the one that fails.
    await session.loadTabs();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(performance.now() + 10_000)).toBe(true);
    resetOverlayBoundsRegistry();
  });

  test('switching back to a tab settles a hide of it that failed', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    let failHides = false;
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([first], first.tabId);
    const session = createPreviewTabSession({
      ipc: {
        ...fake.port,
        async setTabVisibility(_tabId, visible) {
          if (!visible && failHides) throw new Error('hide refused');
        },
      },
    });
    await session.loadTabs();
    session.setCovered(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const later = () => performance.now() + 10_000;
    // Opening a second tab hides the first one, and that hide fails.
    failHides = true;
    expect(await session.openTab(SECOND_URL)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(true);
    failHides = false;
    expect(await session.switchTab(first.tabId)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('a native switch that hides a drawn tab keeps glides off until a hide of it is confirmed', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    let failHides = false;
    const hidden: string[] = [];
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([first], first.tabId);
    const session = createPreviewTabSession({
      ipc: {
        ...fake.port,
        async setTabVisibility(tabId, visible) {
          if (visible) return;
          hidden.push(tabId);
          if (failHides) throw new Error('hide refused');
        },
      },
    });
    await session.loadTabs();
    session.setCovered(false);
    expect(await session.openTab(SECOND_URL)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = session.activeTabId();
    expect(second).not.toBe(first.tabId);
    const later = () => performance.now() + 10_000;
    expect(isNativeSurfaceSettling(later())).toBe(false);
    // The native switch hides the second tab without reporting a failure, so the shell sends a hide it can track.
    failHides = true;
    hidden.length = 0;
    expect(await session.switchTab(first.tabId)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hidden).toContain(second ?? '');
    expect(isNativeSurfaceSettling(later())).toBe(true);
    // The next sync retries the hide, and once it works glides run again.
    failHides = false;
    await session.resyncVisibility();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('closing a tab drops a bounds update still waiting for it', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const sent: Array<[string, number]> = [];
    const replies: Array<() => void> = [];
    const { session } = await makeSession([first, second], first.tabId, {
      setTabBounds: (tabId: string, bounds: { x: number }) =>
        new Promise<void>((resolve) => {
          sent.push([tabId, bounds.x]);
          replies.push(resolve);
        }),
    });
    session.setCovered(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const reply of replies.splice(0)) reply();
    await new Promise((resolve) => setTimeout(resolve, 0));
    sent.length = 0;
    session.setBounds({ x: 10, y: 90, width: 480, height: 620 });
    session.setBounds({ x: 20, y: 90, width: 480, height: 620 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent.filter(([tabId]) => tabId === first.tabId)).toEqual([[first.tabId, 10]]);
    const closing = session.closeTab(first.tabId);
    for (let round = 0; round < 5; round += 1) {
      for (const reply of replies.splice(0)) reply();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(await closing).toBe(true);
    expect(sent.filter(([tabId]) => tabId === first.tabId)).toEqual([[first.tabId, 10]]);
  });

  test('a visibility sync queued before a tab closes leaves that tab out', async () => {
    const { isNativeSurfaceSettling, resetOverlayBoundsRegistry } = await import(
      '../src/primitives/overlay/OverlayBoundsRegistry'
    );
    resetOverlayBoundsRegistry();
    const first = makeSnapshot('preview-0', FIRST_URL);
    const second = makeSnapshot('preview-1', SECOND_URL);
    const open = new Set([first.tabId, second.tabId]);
    const afterClose: string[] = [];
    let gate: Promise<void> | undefined;
    let openGate = () => {};
    const { createPreviewTabSession } = await import('../src/lib/preview-tab-session');
    const fake = makeFakeIpc([first, second], first.tabId);
    const session = createPreviewTabSession({
      ipc: {
        ...fake.port,
        async closeTab(tabId) {
          await fake.port.closeTab(tabId);
          open.delete(tabId);
        },
        async setTabVisibility(tabId) {
          // The host answers for the tab as it was when the call arrived; a closed label is unknown to it.
          const known = open.has(tabId);
          if (!known) afterClose.push(tabId);
          if (gate) await gate;
          if (!known) throw new Error('no such tab');
        },
      },
    });
    await session.loadTabs();
    session.setCovered(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Hold the host's visibility replies, then queue a forced sync while both tabs are open.
    gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    session.setCovered(true);
    session.setCovered(false);
    const closing = session.closeTab(second.tabId);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(open.has(second.tabId)).toBe(false);
    gate = undefined;
    openGate();
    expect(await closing).toBe(true);
    await session.resyncVisibility();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(afterClose).toEqual([]);
    expect(isNativeSurfaceSettling(performance.now() + 10_000)).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('bounds updates for one tab go to the host one at a time, newest last', async () => {
    const first = makeSnapshot('preview-0', FIRST_URL);
    const sent: number[] = [];
    const replies: Array<() => void> = [];
    const { session } = await makeSession([first], first.tabId, {
      setTabBounds: (_tabId: string, bounds: { x: number }) =>
        new Promise<void>((resolve) => {
          sent.push(bounds.x);
          replies.push(resolve);
        }),
    });
    session.setCovered(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const reply of replies.splice(0)) reply();
    sent.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 0));
    session.setBounds({ x: 10, y: 90, width: 480, height: 620 });
    session.setBounds({ x: 20, y: 90, width: 480, height: 620 });
    session.setBounds({ x: 30, y: 90, width: 480, height: 620 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([10]);
    for (const reply of replies.splice(0)) reply();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([10, 30]);
  });
});

describe('split browser panes sharing one native tab host', () => {
  async function makeSiblings(initial: readonly TabSnapshot[] = []) {
    const { createPreviewTabOwnership, createPreviewTabSession } = await import(
      '../src/lib/preview-tab-session'
    );
    const fake = makeFakeIpc(initial, initial[0]?.tabId ?? null);
    const visibility: Array<[string, boolean]> = [];
    let emitBeforeOpenResolves = false;
    const port = {
      ...fake.port,
      async setTabVisibility(tabId: string, visible: boolean) {
        visibility.push([tabId, visible]);
      },
      async openTab(url: string) {
        const tab = await fake.port.openTab(url);
        const opened = {
          kind: 'tab_opened' as const,
          tabId: tab.tabId,
          navigationGeneration: 0,
          tab,
        };
        if (emitBeforeOpenResolves) {
          // Native emits tab_opened before the open command's response reaches the shell.
          fake.emit(opened);
        } else {
          queueMicrotask(() => fake.emit(opened));
        }
        return tab;
      },
    };
    const ownership = createPreviewTabOwnership();
    const primary = createPreviewTabSession({ ipc: port, ownership });
    const secondary = createPreviewTabSession({ ipc: port, ownership, isolated: true });
    await primary.loadTabs();
    await secondary.loadTabs();
    const primaryBounds = { x: 10, y: 20, width: 300, height: 400 };
    const secondaryBounds = { x: 320, y: 20, width: 300, height: 400 };
    primary.setBounds(primaryBounds);
    secondary.setBounds(secondaryBounds);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return {
      fake,
      visibility,
      primary,
      secondary,
      primaryBounds,
      secondaryBounds,
      settle,
      raceOpenedEvent: () => {
        emitBeforeOpenResolves = true;
      },
      dispose: () => {
        primary.dispose();
        secondary.dispose();
      },
    };
  }

  for (const race of [false, true]) {
    test(`a tab the isolated pane opens never joins or moves the primary pane (tab_opened ${race ? 'before' : 'after'} the open resolves)`, async () => {
      const home = makeSnapshot('preview-0', FIRST_URL);
      const s = await makeSiblings([home]);
      try {
        if (race) s.raceOpenedEvent();
        await s.settle();
        s.fake.boundsCalls.length = 0;

        expect(await s.secondary.openTab(SECOND_URL)).toBe(true);
        await s.settle();

        expect(s.primary.tabs().map((tab) => tab.tabId)).toEqual(['preview-0']);
        expect(s.primary.activeTabId()).toBe('preview-0');
        expect(s.secondary.tabs().map((tab) => tab.tabId)).toEqual(['preview-1']);
        expect(s.fake.boundsCalls).not.toContainEqual(['preview-1', s.primaryBounds]);
        expect(s.fake.boundsCalls).toContainEqual(['preview-1', s.secondaryBounds]);
        expect(s.visibility.filter(([id]) => id === 'preview-1')).not.toContainEqual([
          'preview-1',
          true,
        ]);
      } finally {
        s.dispose();
      }
    });
  }

  test('a tab the primary pane opens stays out of the isolated pane and keeps primary bounds', async () => {
    const s = await makeSiblings();
    try {
      expect(await s.primary.openTab(FIRST_URL)).toBe(true);
      await s.settle();
      expect(s.primary.tabs().map((tab) => tab.tabId)).toEqual(['preview-0']);
      expect(s.secondary.tabs()).toEqual([]);
      expect(s.fake.boundsCalls).not.toContainEqual(['preview-0', s.secondaryBounds]);
    } finally {
      s.dispose();
    }
  });

  test('a page moves to the sibling pane alive: never closed or reopened, and placed by its new pane', async () => {
    const s = await makeSiblings([
      makeSnapshot('preview-0', FIRST_URL),
      makeSnapshot('preview-1', SECOND_URL),
    ]);
    try {
      s.fake.boundsCalls.length = 0;
      expect(await s.primary.handOffTab('preview-0', (tab) => s.secondary.adoptTab(tab))).toBe(
        true,
      );
      await s.settle();
      expect(s.primary.tabs().map((tab) => tab.tabId)).toEqual(['preview-1']);
      expect(s.primary.activeTabId()).toBe('preview-1');
      expect(s.secondary.tabs().map((tab) => [tab.tabId, tab.url])).toEqual([
        ['preview-0', FIRST_URL],
      ]);
      expect(s.secondary.activeTabId()).toBe('preview-0');
      expect(s.fake.boundsCalls).toContainEqual(['preview-0', s.secondaryBounds]);
      expect((await s.fake.port.listTabs()).tabs.map((tab) => tab.tabId).sort()).toEqual([
        'preview-0',
        'preview-1',
      ]);

      // Later events reach only the new owner.
      s.fake.emit({
        kind: 'title_changed',
        tabId: 'preview-0',
        navigationGeneration: 0,
        title: 'Moved',
      });
      expect(s.secondary.activeTab()?.title).toBe('Moved');
      expect(await s.primary.handOffTab('preview-0', () => {})).toBe(false);
    } finally {
      s.dispose();
    }
  });

  test('a natively opened tab with no sibling open in flight still joins the primary pane only', async () => {
    const s = await makeSiblings([makeSnapshot('preview-0', FIRST_URL)]);
    try {
      const popup = makeSnapshot('preview-5', SECOND_URL);
      s.fake.emit({ kind: 'tab_opened', tabId: popup.tabId, navigationGeneration: 0, tab: popup });
      await s.settle();
      expect(s.primary.tabs().map((tab) => tab.tabId)).toEqual(['preview-0', 'preview-5']);
      expect(s.secondary.tabs()).toEqual([]);
      expect(s.fake.boundsCalls).toContainEqual(['preview-5', s.primaryBounds]);
      expect(s.fake.boundsCalls).not.toContainEqual(['preview-5', s.secondaryBounds]);
    } finally {
      s.dispose();
    }
  });

  test('the primary pane skips listed tabs the isolated pane owns when it reloads', async () => {
    const { createPreviewTabOwnership, createPreviewTabSession } = await import(
      '../src/lib/preview-tab-session'
    );
    const fake = makeFakeIpc([], null);
    const ownership = createPreviewTabOwnership();
    const secondary = createPreviewTabSession({ ipc: fake.port, ownership, isolated: true });
    const primary = createPreviewTabSession({ ipc: fake.port, ownership });
    try {
      await secondary.loadTabs();
      expect(await secondary.openTab(SECOND_URL)).toBe(true);
      await primary.loadTabs();
      expect(primary.tabs()).toEqual([]);
      expect(primary.activeTabId()).toBeNull();
    } finally {
      primary.dispose();
      secondary.dispose();
    }
  });
});

/** Polls `condition` across macrotasks; fails after ~1 s instead of hanging the suite. */
async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not met');
}

describe('dualview tab recovery', () => {
  const first = makeSnapshot('preview-0', FIRST_URL);
  const second = makeSnapshot('preview-1', SECOND_URL);

  test('resumes the neighbour before selecting it and reloads it only after selection', async () => {
    const calls: string[] = [];
    const resumeEntered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const { session, fake } = await makeSession([first, second], first.tabId, {
      setTabSuspended: async (id, suspended) => {
        calls.push(`suspend:${id}:${suspended}`);
        resumeEntered.resolve();
        return resume.promise;
      },
      switchTab: async (id) => {
        calls.push(`switch:${id}`);
      },
      reload: async (id) => {
        calls.push(`reload:${id}`);
      },
    });
    try {
      fake.emit({
        tabId: second.tabId,
        navigationGeneration: 0,
        kind: 'process_failed',
        failureKind: 2,
      });
      expect(calls).toEqual([]);
      const closing = session.closeTab(first.tabId);
      await resumeEntered.promise;
      expect(calls).toEqual(['suspend:preview-1:false']);
      resume.resolve();
      expect(await closing).toBe(true);
      expect(calls).toEqual(['suspend:preview-1:false', 'switch:preview-1', 'reload:preview-1']);
      expect(session.activeTabId()).toBe(second.tabId);
    } finally {
      resume.resolve();
      session.dispose();
    }
  });

  test('ignores stale crashes without clearing the current navigation or scheduling recovery', async () => {
    const reloads: string[] = [];
    const { session, fake } = await makeSession([first, second], first.tabId, {
      reload: async (id: string) => {
        reloads.push(id);
      },
    });
    try {
      fake.emit({ tabId: first.tabId, navigationGeneration: 2, kind: 'started' });
      for (const failureKind of [0, 2]) {
        fake.emit({
          tabId: first.tabId,
          navigationGeneration: 1,
          kind: 'process_failed',
          failureKind,
        });
      }
      // Queue behind any recreation the events may have requested.
      await session.switchTab(first.tabId);
      expect(session.tabs()[0]).toMatchObject({ generation: 2, loading: true });
      expect(fake.closeCalls).toEqual([]);
      expect(reloads).toEqual([]);

      fake.emit({
        tabId: first.tabId,
        navigationGeneration: 2,
        kind: 'process_failed',
        failureKind: 2,
      });
      expect(session.tabs()[0]?.loading).toBe(false);
      expect(reloads).toEqual([first.tabId]);
    } finally {
      session.dispose();
    }
  });

  test('recreates a background tab once, retaining its URL and zoom and restoring the selected tab', async () => {
    const replacement = makeSnapshot('preview-2', SECOND_URL);
    const opened: string[] = [];
    const closed: string[] = [];
    const closing = Promise.withResolvers<void>();
    const closeEntered = Promise.withResolvers<void>();
    const { session, fake } = await makeSession([first, second], first.tabId, {
      closeTab: async (id) => {
        closed.push(id);
        closeEntered.resolve();
        return closing.promise;
      },
      openTab: async (url) => {
        opened.push(url);
        return replacement;
      },
    });
    try {
      expect(await session.setZoom(second.tabId, 1.25)).toBe(true);
      const crash = {
        tabId: second.tabId,
        navigationGeneration: 0,
        kind: 'process_failed',
        failureKind: 0,
      } as const;
      fake.emit(crash);
      await closeEntered.promise;
      fake.emit(crash);
      closing.resolve();
      // Enqueue a no-op for the closed tab to wait for all recovery commands.
      expect(await session.switchTab(second.tabId)).toBe(false);
      expect(closed).toEqual([second.tabId]);
      expect(opened).toEqual([SECOND_URL]);
      expect(session.tabs().map(({ tabId }) => tabId)).toEqual([first.tabId, replacement.tabId]);
      expect(session.tabs()[1]).toMatchObject({ url: SECOND_URL, zoom: 1.25 });
      expect(fake.zoomCalls.at(-1)).toEqual([replacement.tabId, 1.25]);
      expect(fake.switchCalls).toEqual([first.tabId]);
      expect(session.activeTabId()).toBe(first.tabId);
    } finally {
      closing.resolve();
      session.dispose();
    }
  });

  test('a failed auto-reload of the active tab does not block the next crash recovery', async () => {
    const reloads: string[] = [];
    let failNext = true;
    const { session, fake } = await makeSession([first], first.tabId, {
      reload: async (id: string) => {
        reloads.push(id);
        if (failNext) {
          failNext = false;
          throw { code: 'operation_failed' };
        }
      },
    });
    const crash = {
      tabId: first.tabId,
      navigationGeneration: 0,
      kind: 'process_failed',
      failureKind: 1,
    } as const;
    try {
      fake.emit(crash);
      await Promise.resolve();
      await Promise.resolve();
      fake.emit(crash);
      expect(reloads).toEqual([first.tabId, first.tabId]);
    } finally {
      session.dispose();
    }
  });

  test('opening a new tab suspends the previously selected tab', async () => {
    const opened = makeSnapshot('preview-2', SECOND_URL);
    const calls: string[] = [];
    const { session } = await makeSession([first], first.tabId, {
      openTab: async () => opened,
      setTabSuspended: async (id, suspended) => {
        calls.push(`suspend:${id}:${suspended}`);
      },
    });
    try {
      expect(await session.openTab(SECOND_URL)).toBe(true);
      expect(session.activeTabId()).toBe(opened.tabId);
      expect(calls).toEqual([`suspend:${first.tabId}:true`]);
    } finally {
      session.dispose();
    }
  });

  test('recreating a background tab leaves the selected tab unsuspended and suspends the replacement', async () => {
    const replacement = makeSnapshot('preview-2', SECOND_URL);
    const calls: string[] = [];
    const { session, fake } = await makeSession([first, second], first.tabId, {
      openTab: async () => replacement,
      setTabSuspended: async (id, suspended) => {
        calls.push(`suspend:${id}:${suspended}`);
      },
      switchTab: async (id) => {
        calls.push(`switch:${id}`);
      },
    });
    try {
      fake.emit({
        tabId: second.tabId,
        navigationGeneration: 0,
        kind: 'process_failed',
        failureKind: 0,
      });
      // Queue a no-op behind the recreation.
      expect(await session.switchTab('preview-missing')).toBe(false);
      expect(session.activeTabId()).toBe(first.tabId);
      expect(calls).toEqual([`switch:${first.tabId}`, `suspend:${replacement.tabId}:true`]);
    } finally {
      session.dispose();
    }
  });

  test('a recreated tab that crashes again before loading surfaces a crash-loop error', async () => {
    const replacement = makeSnapshot('preview-2', FIRST_URL);
    const opened: string[] = [];
    const { session, fake } = await makeSession([first], first.tabId, {
      openTab: async (url) => {
        opened.push(url);
        return replacement;
      },
    });
    const browserExit = (tabId: string) =>
      ({ tabId, navigationGeneration: 0, kind: 'process_failed', failureKind: 0 }) as const;
    try {
      fake.emit(browserExit(first.tabId));
      // Queue a no-op behind the recreation.
      expect(await session.switchTab('preview-missing')).toBe(false);
      expect(session.activeTabId()).toBe(replacement.tabId);
      expect(session.errorCode()).toBeNull();

      fake.emit(browserExit(replacement.tabId));
      expect(session.errorCode()).toBe('browser_crash_loop');
      expect(opened).toEqual([FIRST_URL]);

      fake.emit({ tabId: replacement.tabId, navigationGeneration: 0, kind: 'completed' });
      expect(session.errorCode()).toBeNull();
    } finally {
      session.dispose();
    }
  });

  test('a replacement that exits while it is still being adopted is a crash loop, not another recreation', async () => {
    const replacement = makeSnapshot('preview-2', FIRST_URL);
    const opened: string[] = [];
    const browserExit = (tabId: string) =>
      ({ tabId, navigationGeneration: 0, kind: 'process_failed', failureKind: 0 }) as const;
    let emit: (event: ReturnType<typeof browserExit>) => void = () => undefined;
    const { session, fake } = await makeSession([first], first.tabId, {
      openTab: async (url) => {
        opened.push(url);
        // The replacement dies before the open settles, so its exit is buffered and replayed.
        emit(browserExit(replacement.tabId));
        return replacement;
      },
    });
    emit = (event) => fake.emit(event);
    try {
      fake.emit(browserExit(first.tabId));
      // Every queued command clears the error first, so wait without queueing one.
      await until(() => session.errorCode() === 'browser_crash_loop');
      expect(opened).toEqual([FIRST_URL]);
      expect(fake.closeCalls).toEqual([first.tabId]);
      expect(session.activeTabId()).toBe(replacement.tabId);
    } finally {
      session.dispose();
    }
  });

  test('re-selecting a crash-looped tab after a background recreation shows its error again', async () => {
    const looped = makeSnapshot('preview-2', FIRST_URL);
    const background = makeSnapshot('preview-3', SECOND_URL);
    const backgroundReplacement = makeSnapshot('preview-4', SECOND_URL);
    const queue = [looped, background, backgroundReplacement];
    const browserExit = (tabId: string) =>
      ({ tabId, navigationGeneration: 0, kind: 'process_failed', failureKind: 0 }) as const;
    const { session, fake } = await makeSession([first], first.tabId, {
      openTab: async () => {
        const next = queue.shift();
        if (!next) throw new Error('unexpected openTab');
        return next;
      },
    });
    try {
      fake.emit(browserExit(first.tabId));
      expect(await session.switchTab('preview-missing')).toBe(false);
      fake.emit(browserExit(looped.tabId));
      expect(session.errorCode()).toBe('browser_crash_loop');

      expect(await session.openTab(SECOND_URL)).toBe(true);
      expect(await session.switchTab(looped.tabId)).toBe(true);
      expect(session.errorCode()).toBe('browser_crash_loop');

      fake.emit(browserExit(background.tabId));
      await until(() => session.tabs().some(({ tabId }) => tabId === backgroundReplacement.tabId));
      await until(() => session.activeTabId() === looped.tabId);
      expect(session.tabs().map(({ tabId }) => tabId)).toEqual([
        looped.tabId,
        backgroundReplacement.tabId,
      ]);
      expect(session.activeTabId()).toBe(looped.tabId);
      expect(session.errorCode()).toBe('browser_crash_loop');
    } finally {
      session.dispose();
    }
  });

  test('closing a background tab preserves the active tab crash-loop notice', async () => {
    const looped = makeSnapshot('preview-2', FIRST_URL);
    const browserExit = (tabId: string) =>
      ({ tabId, navigationGeneration: 0, kind: 'process_failed', failureKind: 0 }) as const;
    const { session, fake } = await makeSession([first, second], first.tabId, {
      openTab: async () => looped,
    });
    try {
      fake.emit(browserExit(first.tabId));
      expect(await session.switchTab('preview-missing')).toBe(false);
      fake.emit(browserExit(looped.tabId));
      expect(session.activeTabId()).toBe(looped.tabId);
      expect(session.errorCode()).toBe('browser_crash_loop');

      expect(await session.closeTab(second.tabId)).toBe(true);
      expect(session.activeTabId()).toBe(looped.tabId);
      expect(session.errorCode()).toBe('browser_crash_loop');
    } finally {
      session.dispose();
    }
  });

  test('a background replacement that crash-loops during adoption does not leak its error onto the healthy selected tab', async () => {
    const replacement = makeSnapshot('preview-2', SECOND_URL);
    const browserExit = (tabId: string) =>
      ({ tabId, navigationGeneration: 0, kind: 'process_failed', failureKind: 0 }) as const;
    let emit: (event: ReturnType<typeof browserExit>) => void = () => undefined;
    const { session, fake } = await makeSession([first, second], first.tabId, {
      openTab: async () => {
        emit(browserExit(replacement.tabId));
        return replacement;
      },
    });
    emit = (event) => fake.emit(event);
    try {
      fake.emit(browserExit(second.tabId));
      await until(() => session.tabs().some(({ tabId }) => tabId === replacement.tabId));
      await until(() => session.activeTabId() === first.tabId);
      expect(session.errorCode()).toBeNull();

      expect(await session.switchTab(replacement.tabId)).toBe(true);
      expect(session.errorCode()).toBe('browser_crash_loop');
    } finally {
      session.dispose();
    }
  });
});
