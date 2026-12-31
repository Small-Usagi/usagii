import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type AnnotationLabels,
  BROWSER_DEVICE_PRESETS,
  type DeviceState,
  type PreviewTabSnapshot,
} from '@usagii/shared';
import { type Component, flush } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createBrowserAnnotator, readAnnotationTheme } from '../src/lib/browser-annotator';
import { createPreviewHistory } from '../src/lib/preview-history';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { trackLayoutMotion } from '../src/primitives/motion/animate';
import {
  registerOverlayBounds,
  setSurfacePending,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import { GlobalGlassTooltip, PrimitiveI18nProvider } from '../src/primitives/shared';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

const SESSION_MODULE = '../src/lib/preview-session';
const PANEL_MODULE = '../src/pages/BrowserPreviewPanel';

afterEach(() => {
  cleanup();
});

function createFakeIpc(overrides?: {
  isolationVerdict?: 'proven' | 'blocked';
  kind?: 'isolated_webview2' | 'pinned_chromium_independent';
  certificationKind?: 'isolated_webview2_brokered' | 'independent_chromium_fidelity';
  blockedReasonCode?: string;
}) {
  const verdict = overrides?.isolationVerdict ?? 'proven';
  const kind = overrides?.kind ?? 'isolated_webview2';
  const certKind =
    overrides?.certificationKind ??
    (kind === 'pinned_chromium_independent'
      ? 'independent_chromium_fidelity'
      : 'isolated_webview2_brokered');

  const visibilityLog: boolean[] = [];
  const focusLog: number[] = [];
  let generation = 1;
  let currentUrl = 'http://127.0.0.1:4173/';

  const statusSnapshot = () => ({
    targetId: 'preview-1',
    kind,
    url: currentUrl,
    isolationVerdict: verdict,
    certificationKind: certKind,
    isWebView2Certification: false,
    isRealDeviceCertification: false,
    attachedBy: verdict === 'proven' ? 'preview-ui' : null,
    navigationGeneration: generation,
    ...(overrides?.blockedReasonCode ? { blockedReasonCode: overrides.blockedReasonCode } : {}),
  });

  return {
    visibilityLog,
    focusLog,
    port: {
      async getStatus() {
        return statusSnapshot();
      },
      async openPreview(url: string) {
        currentUrl = url;
        return statusSnapshot();
      },
      async navigate(url: string) {
        currentUrl = url;
        generation += 1;
        return statusSnapshot();
      },
      async setVisibility(visible: boolean) {
        visibilityLog.push(visible);
      },
      async focusPreview() {
        focusLog.push(Date.now());
      },
    },
  };
}

test('concurrent browser preview mounts keep distinct overlay identities and isolate cleanup', async () => {
  const { createPreviewSession } = await import(SESSION_MODULE);
  const { BrowserPreviewPanel } = await import(PANEL_MODULE);
  const mount = () =>
    render(() => {
      const session = createPreviewSession({ ipc: createFakeIpc().port });
      return <BrowserPreviewPanel session={session} />;
    });
  const first = mount();
  const second = mount();
  const firstId = first.container
    .querySelector('[data-webview2-surface]')
    ?.getAttribute('data-webview2-surface');
  const secondSlot = second.container.querySelector<HTMLElement>('[data-native-preview-slot]');
  const secondId = second.container
    .querySelector('[data-webview2-surface]')
    ?.getAttribute('data-webview2-surface');
  const overlay = document.createElement('div');
  const rect = {
    x: 20,
    y: 20,
    left: 20,
    top: 20,
    right: 220,
    bottom: 220,
    width: 200,
    height: 200,
    toJSON: () => ({}),
  };
  if (!secondSlot || !secondId) throw new Error('Missing second preview surface');
  secondSlot.getBoundingClientRect = () => rect;
  overlay.getBoundingClientRect = () => rect;
  document.body.append(overlay);
  const unregister = registerOverlayBounds({ kind: 'popover', element: overlay });
  try {
    setSurfacePending(secondId, true);
    expect(overlay.getAttribute('data-webview-intersecting')).toBe('true');
    expect(overlay.getAttribute('data-webview-pending')).toBe('true');
    first.unmount();
    expect(overlay.getAttribute('data-webview-intersecting')).toBe('true');
    expect(overlay.getAttribute('data-webview-pending')).toBe('true');
    expect(firstId).toBeTruthy();
    expect(firstId).not.toBe(secondId);
  } finally {
    unregister();
    overlay.remove();
  }
});

describe('S5.19 accessible BrowserPreviewPanel across 4 locales (RED until S5.22)', () => {
  test('renders localized controls and disclaimers across en, zh-Hans, zh-Hant and ja', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
        selectDevice(id: string): void;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        coveredBySheet?: boolean;
        streamingOutput?: string;
      }>;
    };

    const locales: readonly SupportedLocale[] = ['en', 'zh-Hans', 'zh-Hant', 'ja'];
    for (const locale of locales) {
      const fake = createFakeIpc({
        kind: 'pinned_chromium_independent',
        certificationKind: 'independent_chromium_fidelity',
      });
      const session = createPreviewSession({ ipc: fake.port, hostDpiScale: 1.5 });
      await session.loadStatus();
      session.selectDevice('mobile-iphone-emulated');

      const i18n = createI18n(locale);
      const rendered = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <BrowserPreviewPanel session={session} locale={locale} streamingOutput="token-chunk-1" />
        </PrimitiveI18nProvider>
      ));

      const text = rendered.container.textContent ?? '';
      expect(text).toContain(i18n.t('preview.title' as never));
      expect(text).toContain(i18n.t('preview.status.independentChromium' as never));
      expect(text).toContain(i18n.t('preview.status.emulatedNotRealDevice' as never));
      expect(text).not.toContain('preview.title');

      const streamingRegion = rendered.container.querySelector('[data-streaming-output="true"]');
      expect(streamingRegion?.getAttribute('aria-live')).toBe('off');

      const politeStatus = rendered.container.querySelector('[role="status"]');
      expect(politeStatus?.getAttribute('aria-live')).toBe('polite');
      cleanup();
    }
  }, 15_000);

  test('disables controls on blocked verdict and moves focus into the preview and back', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        coveredBySheet?: boolean;
        streamingOutput?: string;
      }>;
    };

    // Blocked target disables automation buttons and surfaces warning badge.
    const blockedFake = createFakeIpc({
      isolationVerdict: 'blocked',
      blockedReasonCode: 'isolation_blocked',
    });
    const blockedSession = createPreviewSession({ ipc: blockedFake.port, hostDpiScale: 1.5 });
    await blockedSession.loadStatus();
    const i18n = createI18n('en');

    const blockedView = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={blockedSession} locale="en" />
      </PrimitiveI18nProvider>
    ));
    expect(blockedView.container.textContent).toContain(i18n.t('preview.status.blocked' as never));
    const blockedOpen = blockedView.getByRole('button', {
      name: i18n.t('preview.url.open' as never),
    }) as HTMLButtonElement;
    expect(blockedOpen.disabled).toBe(true);
    cleanup();

    const fake = createFakeIpc({ isolationVerdict: 'proven' });
    const session = createPreviewSession({ ipc: fake.port, hostDpiScale: 1.5 });
    await session.loadStatus();

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={session} locale="en" coveredBySheet={false} />
      </PrimitiveI18nProvider>
    ));

    // Focus traversal into preview and back.
    const enterPreviewBtn = view.getByRole('button', {
      name: i18n.t('preview.focus.enterPreview' as never),
    });
    fireEvent.click(enterPreviewBtn);
    await Promise.resolve();
    expect(fake.focusLog).toHaveLength(1);

    // Rotate device and exercise explicit focus return to toolbar.
    fireEvent.click(view.getByRole('button', { name: i18n.t('preview.device.rotate' as never) }));
    fireEvent.click(
      view.getByRole('button', { name: i18n.t('preview.focus.returnToShell' as never) }),
    );

    fireEvent.click(view.getByRole('button', { name: i18n.t('preview.url.open' as never) }));
    await Promise.resolve();
    cleanup();
  });

  test('the native view follows a layout animation on every frame, except inside a clipping slide', async () => {
    const { BrowserPreviewPanel } = await import('../src/pages/BrowserPreviewPanel');
    const { createPreviewSession } = await import('../src/lib/preview-session');
    const session = createPreviewSession({ ipc: createFakeIpc().port as never, hostDpiScale: 1 });
    const sent: number[] = [];
    const recording = { ...session, setBounds: (b: { x: number }) => void sent.push(b.x) };
    let left = 100;
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        x: left,
        y: 0,
        left,
        top: 0,
        width: 400,
        height: 300,
        right: left + 400,
        bottom: 300,
      }) as DOMRect;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    try {
      const view = render(() => (
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <BrowserPreviewPanel session={recording as never} locale="en" />
        </PrimitiveI18nProvider>
      ));
      await frame();
      await frame();
      const end = trackLayoutMotion();
      sent.length = 0;
      for (left of [90, 80, 70]) await frame();
      await frame();
      expect(sent).toEqual([90, 80, 70]);

      view.container.setAttribute('data-motion-clip', 'true');
      for (left of [60, 50]) await frame();
      await frame();
      expect(sent).toEqual([90, 80, 70]);
      view.container.removeAttribute('data-motion-clip');
      end();
      await frame();
      await frame();
      expect(sent.at(-1)).toBe(50);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });

  test('hides native preview surface when coveredBySheet is true or inspector sheet opens', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        coveredBySheet?: boolean;
      }>;
    };

    const fake = createFakeIpc({ isolationVerdict: 'proven' });
    const nativeStates: boolean[] = [];
    const session = createPreviewSession({
      ipc: fake.port,
      hostDpiScale: 1.5,
      onNativeVisibilityChange: (visible: boolean) => nativeStates.push(visible),
    });
    await session.loadStatus();

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={session} locale="en" coveredBySheet={true} />
      </PrimitiveI18nProvider>
    ));

    const viewport = view.container.querySelector('[data-native-preview-slot="true"]');
    expect(viewport?.getAttribute('aria-hidden')).toBe('true');
    expect(viewport?.getAttribute('data-native-preview-hidden')).toBe('true');
    expect(nativeStates.at(-1)).toBe(false);
    expect(fake.visibilityLog.at(-1)).toBe(false);
    cleanup();

    const fake2 = createFakeIpc({ isolationVerdict: 'proven' });
    const session2 = createPreviewSession({ ipc: fake2.port, hostDpiScale: 1.5 });
    await session2.loadStatus();
    const view2 = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={session2} locale="en" coveredBySheet={false} />
      </PrimitiveI18nProvider>
    ));
    const slot2 = view2.container.querySelector('[data-native-preview-slot="true"]');
    expect(slot2?.getAttribute('data-native-preview-hidden')).toBe('false');
    fireEvent.click(view2.getByRole('button', { name: i18n.t('preview.inspector.open' as never) }));
    expect(slot2?.getAttribute('data-native-preview-hidden')).toBe('true');
    expect(slot2?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(view2.getByRole('button', { name: i18n.t('primitive.close') }));
    expect(slot2?.getAttribute('data-native-preview-hidden')).toBe('false');
    cleanup();
  });

  test('renders compact chrome layout with toolbar icon toggles when chrome prop is wired', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        chrome?: unknown;
      }>;
    };

    const fake = createFakeIpc({ isolationVerdict: 'proven' });
    const session = createPreviewSession({ ipc: fake.port, hostDpiScale: 1.5 });
    await session.loadStatus();

    const tab: PreviewTabSnapshot = {
      tabId: 'preview-1',
      label: 'preview-1',
      url: 'http://127.0.0.1:4173/',
      title: '127.0.0.1',
      faviconUrl: null,
      generation: 1,
      loading: false,
      canGoBack: false,
      canGoForward: false,
    };
    let revision = 0;
    const recording = createRecordingPreviewTabIpc(({ cmd, args }) =>
      cmd === 'tab_list'
        ? { tabs: [tab], activeTabId: tab.tabId }
        : cmd === 'tab_set_device'
          ? {
              device: args?.device ?? null,
              revision: ++revision,
              effectiveScale: 1,
              accepted: true,
            }
          : undefined,
    );
    const { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents } =
      recording.port;
    if (
      !listTabs ||
      !openTab ||
      !closeTab ||
      !switchTab ||
      !setZoom ||
      !setTheme ||
      !subscribeTabEvents
    ) {
      throw new Error('Recording IPC is missing preview tab commands');
    }
    let captures = 0;
    const tabSession = createPreviewTabSession({
      ipc: {
        ...recording.port,
        listTabs,
        openTab,
        closeTab,
        switchTab,
        setZoom,
        setTheme,
        subscribeTabEvents,
        captureTabPreview: async () => {
          captures += 1;
          return 'data:image/jpeg;base64,AA==';
        },
      },
    });
    await tabSession.loadTabs();

    const backing = new Map<string, string>();
    const history = createPreviewHistory({
      projectId: 'chrome-test',
      storage: {
        getItem: (key) => backing.get(key) ?? null,
        setItem: (key, value) => void backing.set(key, value),
        removeItem: (key) => void backing.delete(key),
      },
    });
    const [findOpen, setFindOpen] = createSignal(false);
    const annotationModes: string[] = [];
    const annotator = createBrowserAnnotator({
      port: {
        setBrowserAnnotation: async ({ tabId, mode, pinned }) => {
          annotationModes.push(mode);
          return { tabId, mode, pinned };
        },
      },
      theme: () => readAnnotationTheme(document.documentElement),
      labels: () => ({}) as AnnotationLabels,
      onCreated: () => undefined,
    });
    const i18n = createI18n('en');

    try {
      const view = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <BrowserPreviewPanel
            session={session}
            locale="en"
            chrome={{
              session: tabSession,
              history,
              annotator,
              get findOpen() {
                return findOpen();
              },
              onOpenFind: () => setFindOpen(true),
              onCloseFind: () => setFindOpen(false),
            }}
          />
        </PrimitiveI18nProvider>
      ));

      expect(view.container.querySelector('[data-browser-chrome="true"]')).not.toBeNull();
      expect(view.getByLabelText(i18n.t('preview.title' as never))).toBeTruthy();
      expect(view.queryByRole('heading', { name: i18n.t('preview.title' as never) })).toBeNull();

      // Entering device mode opens the bar without forcing a fixed viewport.
      const deviceToggle = view.getByRole('button', {
        name: i18n.t('preview.device.label' as never),
      });
      expect(deviceToggle.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(deviceToggle);
      const rotate = view.getByRole('button', { name: i18n.t('preview.device.rotate') });
      expect((rotate as HTMLButtonElement).disabled).toBe(true);
      const phones = view.getByRole('button', { name: 'Phones' });
      const iphone = view.getByRole('button', { name: 'iPhone 14', hidden: true });
      const slot = view.container.querySelector<HTMLElement>('[data-native-preview-slot]');
      if (!slot) throw new Error('Missing native viewport slot');
      slot.getBoundingClientRect = () => new window.DOMRect(0, 40, 420, 600);
      window.dispatchEvent(new window.Event('resize'));
      expect(view.getByRole('button', { name: 'Fit' }).getAttribute('aria-pressed')).toBe('true');
      expect(phones.getAttribute('aria-expanded')).toBe('false');
      // The full list opens in the bar, so the native view keeps its full-pane bounds and is never cut.
      const all = view.getByRole('button', { name: 'All devices' });
      fireEvent.click(all);
      expect(all.getAttribute('aria-expanded')).toBe('true');
      expect(view.queryByRole('listbox')).toBeNull();
      fireEvent.keyDown(all, { key: 'Escape' });
      expect(all.getAttribute('aria-expanded')).toBe('false');
      window.dispatchEvent(new window.Event('resize'));
      expect(slot.getAttribute('data-native-preview-hidden')).toBe('false');
      await waitFor(() => {
        const latestBounds = recording.calls.filter(({ cmd }) => cmd === 'tab_set_bounds').at(-1)
          ?.args as {
          bounds?: {
            x: number;
            y: number;
            width: number;
            height: number;
            overlayCutouts?: readonly unknown[];
          };
        };
        expect(latestBounds?.bounds?.overlayCutouts).toBeUndefined();
        expect(latestBounds?.bounds).toMatchObject({ x: 0, y: 40, width: 420, height: 600 });
      });
      fireEvent.click(iphone);
      expect(phones.getAttribute('aria-expanded')).toBe('true');
      // Mobile preset keeps the native WebView2 pinned to 100% of the 420x600 outer slot and
      // lets CDP Emulation.setDeviceMetricsOverride frame and center the device internally.
      await waitFor(() =>
        expect(recording.calls.filter(({ cmd }) => cmd === 'tab_set_device').at(-1)?.args).toEqual({
          tabId: tab.tabId,
          device: {
            presetId: 'mobile-iphone-emulated',
            labelKey: 'preview.preset.mobileIphone',
            viewportWidth: 390,
            viewportHeight: 844,
            deviceScaleFactor: 3,
            userAgent: expect.stringContaining('iPhone'),
            orientation: 'portrait',
            hasTouch: true,
            isMobile: true,
            certificationNotice: 'emulated_not_real_device',
          },
        }),
      );
      await waitFor(() => {
        const pinnedBounds = recording.calls.filter(({ cmd }) => cmd === 'tab_set_bounds').at(-1)
          ?.args as { bounds?: Record<string, number> };
        expect(pinnedBounds?.bounds).toEqual({
          x: 0,
          y: 40,
          width: 420,
          height: 600,
          physicalX: 0,
          physicalY: 40,
          physicalWidth: 420,
          physicalHeight: 600,
          bottomLeftRadius: 0,
          bottomRightRadius: 0,
        });
      });
      expect(deviceToggle.getAttribute('aria-pressed')).toBe('true');
      expect(iphone.getAttribute('aria-pressed')).toBe('true');
      const width = view.getByRole('spinbutton', { name: /viewport width/i }) as HTMLInputElement;
      const height = view.getByRole('spinbutton', { name: /viewport height/i }) as HTMLInputElement;
      expect([width.value, height.value]).toEqual(['390', '844']);
      expect(view.getByTitle(i18n.t('preview.device.scale')).textContent).toContain('71%');
      fireEvent.input(width, { target: { value: '500' } });
      fireEvent.keyDown(width, { key: 'Enter' });
      fireEvent.input(height, { target: { value: '700' } });
      fireEvent.blur(height);
      // A typed size is no preset: its group stays open with nothing chosen.
      expect(iphone.getAttribute('aria-pressed')).toBe('false');
      expect(phones.getAttribute('aria-expanded')).toBe('true');
      fireEvent.input(width, { target: { value: '0' } });
      fireEvent.blur(width);
      expect([width.value, height.value]).toEqual(['500', '700']);
      fireEvent.click(rotate);
      expect([width.value, height.value]).toEqual(['700', '500']);
      await waitFor(() =>
        expect(
          recording.calls.filter(({ cmd }) => cmd === 'tab_set_device').at(-1)?.args,
        ).toMatchObject({
          tabId: tab.tabId,
          device: {
            presetId: 'custom',
            viewportWidth: 700,
            viewportHeight: 500,
            orientation: 'landscape',
            hasTouch: true,
          },
        }),
      );
      // Touch toggle flips touch capability independently on the active emulated device.
      const touchToggle = view.getByRole('button', { name: i18n.t('preview.device.touch') });
      expect(touchToggle.getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(touchToggle);
      expect(touchToggle.getAttribute('aria-pressed')).toBe('false');
      await waitFor(() =>
        expect(
          (
            recording.calls.filter(({ cmd }) => cmd === 'tab_set_device').at(-1)?.args as {
              device?: { hasTouch?: boolean };
            }
          )?.device?.hasTouch,
        ).toBe(false),
      );
      fireEvent.click(touchToggle);
      await waitFor(() =>
        expect(
          (
            recording.calls.filter(({ cmd }) => cmd === 'tab_set_device').at(-1)?.args as {
              device?: { hasTouch?: boolean };
            }
          )?.device?.hasTouch,
        ).toBe(true),
      );

      // Rotated 700x500 (@ 0.6 => 420x300) keeps native WebView2 pinned to the full 420x600 outer slot
      // (CDP Emulation.setDeviceMetricsOverride handles vertical centering via positionY: 150).
      await waitFor(() => {
        const pinnedBounds = recording.calls.filter(({ cmd }) => cmd === 'tab_set_bounds').at(-1)
          ?.args as { bounds?: Record<string, number> };
        expect(pinnedBounds?.bounds).toEqual({
          x: 0,
          y: 40,
          width: 420,
          height: 600,
          physicalX: 0,
          physicalY: 40,
          physicalWidth: 420,
          physicalHeight: 600,
          bottomLeftRadius: 0,
          bottomRightRadius: 0,
        });
      });

      // The host re-applies the device when the view shows again. A second write from here could
      // undo an agent's change.
      const writes = () => recording.calls.filter(({ cmd }) => cmd === 'tab_set_device').length;
      const writesBefore = writes();
      tabSession.setCovered(true);
      await Promise.resolve();
      tabSession.setCovered(false);
      await tabSession.resyncVisibility();
      window.dispatchEvent(new window.Event('resize'));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(writes()).toBe(writesBefore);

      // An agent's change reaches every control of the bar at once and is not written back.
      const emitDevice = (device: DeviceState | null, at: number) => {
        recording.emit({ tabId: tab.tabId, device, revision: at, effectiveScale: 0.5 });
        flush();
      };
      const pixel = BROWSER_DEVICE_PRESETS.find((d) => d.presetId === 'android-pixel-emulated');
      if (!pixel) throw new Error('Missing preset');
      emitDevice(
        { ...pixel, viewportWidth: 915, viewportHeight: 412, orientation: 'landscape' },
        ++revision,
      );
      expect([width.value, height.value]).toEqual(['915', '412']);
      expect(
        view.getAllByRole('button', { name: 'Pixel 7' })[0]?.getAttribute('aria-pressed'),
      ).toBe('true');
      expect(view.getByTitle(i18n.t('preview.device.scale')).textContent).toContain('46%');
      expect((rotate as HTMLButtonElement).disabled).toBe(false);
      // A late event with an older revision is ignored.
      emitDevice(null, revision - 1);
      expect([width.value, height.value]).toEqual(['915', '412']);
      expect(writes()).toBe(writesBefore);

      // Closing the bar removes the device, opening it brings it back.
      fireEvent.click(deviceToggle);
      await waitFor(() => expect(tabSession.device()).toBeNull());
      fireEvent.click(deviceToggle);
      expect(tabSession.device()).toMatchObject({ viewportWidth: 915 });
      await waitFor(() => expect(writes()).toBe(writesBefore + 2));

      fireEvent.click(view.getByRole('button', { name: i18n.t('preview.browser.themeDark') }));
      await waitFor(() => expect(tabSession.theme()).toBe('dark'));
      const floatingNotices = view.container.querySelector(
        '[data-preview-floating-notices="true"]',
      );
      expect(floatingNotices).toBeNull();
      fireEvent.click(deviceToggle);
      await waitFor(() =>
        expect(recording.calls.filter(({ cmd }) => cmd === 'tab_set_device').at(-1)?.args).toEqual({
          tabId: tab.tabId,
          device: null,
        }),
      );
      await tabSession.captureSnapshot();
      expect(slot.getAttribute('data-native-preview-hidden')).toBe('false');
      const picture = () => view.container.querySelector('[data-preview-snapshot="true"]');
      await waitFor(() => expect(picture()).toBeNull());

      // While the pane slides in its clipping box, the page picture slides with it and the native view waits.
      view.container.setAttribute('data-motion-clip', 'true');
      const endSlide = trackLayoutMotion();
      flush();
      expect(slot.getAttribute('data-native-preview-hidden')).toBe('true');
      expect(picture()).not.toBeNull();
      view.container.removeAttribute('data-motion-clip');
      endSlide();
      await waitFor(() => expect(slot.getAttribute('data-native-preview-hidden')).toBe('false'));
      expect(picture()).not.toBeNull();
      await waitFor(() => expect(picture()).toBeNull());

      // When the split expands, the native view goes off-screen at its final size at once and the picture moves
      // instead; interrupting it re-aims the view, and the end brings it back.
      const originalImage = globalThis.Image;
      const originalAnimations = document.getAnimations;
      const originalEffect = globalThis.KeyframeEffect;
      const restingRect = slot.getBoundingClientRect;
      class FakeEffect {
        target = view.container.querySelector('section');
        getComputedTiming = () => ({ endTime: 650 });
      }
      const animation = { playState: 'running', effect: new FakeEffect(), currentTime: 0 };
      let targetLeft = 20;
      const lastBounds = () => {
        const args = recording.calls.filter(({ cmd }) => cmd === 'tab_set_bounds').at(-1)?.args;
        return (args as { bounds: unknown } | undefined)?.bounds;
      };
      Object.assign(globalThis, {
        KeyframeEffect: FakeEffect,
        Image: class {
          src = '';
          naturalWidth = 400;
          decode = async () => undefined;
        },
      });
      document.getAnimations = () => [animation as unknown as Animation];
      slot.getBoundingClientRect = () => {
        const left = animation.currentTime > 600 ? targetLeft : 100;
        return new window.DOMRect(left, 40, 420 - left, 600);
      };
      try {
        let endMotion = trackLayoutMotion();
        await waitFor(() =>
          expect(lastBounds()).toMatchObject({ physicalX: -20000, physicalWidth: 400 }),
        );
        expect(animation.currentTime).toBe(0);
        expect(picture()).not.toBeNull();
        expect(slot.getAttribute('data-native-preview-hidden')).toBe('false');

        targetLeft = 220;
        endMotion();
        endMotion = trackLayoutMotion();
        await waitFor(() =>
          expect(lastBounds()).toMatchObject({ physicalX: -20000, physicalWidth: 200 }),
        );
        endMotion();
        await waitFor(() =>
          expect(lastBounds()).toMatchObject({ physicalX: 100, physicalWidth: 320 }),
        );
        await waitFor(() => expect(picture()).toBeNull());

        // An animation that leaves the pane where it is does not touch the native view.
        targetLeft = 100;
        const sent = recording.calls.length;
        endMotion = trackLayoutMotion();
        await new Promise((resolve) => setTimeout(resolve, 60));
        endMotion();
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(
          recording.calls.slice(sent).filter(({ cmd }) => cmd === 'tab_set_bounds'),
        ).toHaveLength(0);
      } finally {
        Object.assign(globalThis, { KeyframeEffect: originalEffect, Image: originalImage });
        document.getAnimations = originalAnimations;
        slot.getBoundingClientRect = restingRect;
      }

      // Its edge colours stand behind the native view, and one resize refreshes them once.
      expect(
        view.container.querySelector('[data-preview-resize-underlay="true"] canvas'),
      ).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 350));
      const capturesBefore = captures;
      const slotRect = slot.getBoundingClientRect;
      for (const width of [400, 380, 360]) {
        slot.getBoundingClientRect = () => new window.DOMRect(420 - width, 40, width, 600);
        window.dispatchEvent(new window.Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(captures).toBe(capturesBefore + 1);
      slot.getBoundingClientRect = slotRect;

      // The annotate button mirrors the tool of the active tab.
      const annotate = view.getByRole('button', { name: i18n.t('preview.annotate.toggle') });
      expect(annotate.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(annotate);
      await waitFor(() => expect(annotate.getAttribute('aria-pressed')).toBe('true'));
      expect(slot.getAttribute('data-native-preview-hidden')).toBe('false');
      fireEvent.keyDown(annotate, { key: 'Escape' });
      await waitFor(() => expect(annotate.getAttribute('aria-pressed')).toBe('false'));
      expect(annotationModes).toEqual(['element', 'off']);

      // The toolbar has no inspector button.
      expect(
        view.queryByRole('button', { name: i18n.t('preview.inspector.open' as never) }),
      ).toBeNull();
      cleanup();
    } finally {
      tabSession.dispose();
    }
  });

  test('GlobalGlassTooltip flips above its anchor to avoid overlapping a visible native preview slot', async () => {
    const view = render(() => (
      <div>
        <button type="button" title="Device Emulation">
          Trigger
        </button>
        <div data-native-preview-slot="true" data-native-preview-hidden="false" />
        <GlobalGlassTooltip />
      </div>
    ));

    const trigger = view.getByRole('button', { name: 'Trigger' });
    trigger.getBoundingClientRect = () => new window.DOMRect(650, 90, 28, 28);
    const slot = view.container.querySelector<HTMLElement>('[data-native-preview-slot="true"]');
    if (!slot) throw new Error('Missing native preview slot');
    slot.getBoundingClientRect = () => new window.DOMRect(600, 122, 500, 600);

    fireEvent.pointerOver(trigger);
    await new Promise((r) => setTimeout(r, 25));

    const liveTooltip = view.container.querySelector<HTMLElement>('[data-global-tooltip="true"]');
    expect(liveTooltip).not.toBeNull();
    const topPx = Number.parseFloat(liveTooltip?.style.top ?? '999');
    expect(topPx).toBeLessThan(90);
  });
});
