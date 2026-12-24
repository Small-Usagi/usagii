import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  DEVICE_STATE_CHANGED_EVENT,
  deviceSnapshotSchema,
  deviceStateChangedSchema,
} from '../src/browser-device';
import {
  decodeMessage,
  encodeMessage,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  ProtocolError,
} from '../src/index';
import {
  annotationShapeSchema,
  baselineKeySchema,
  decodePreviewBrokerMessage,
  deviceDescriptorSchema,
  encodePreviewBrokerMessage,
  frozenFrameMetadataSchema,
  PREVIEW_BROKER_MESSAGE_TYPES,
  PREVIEW_BROKER_VERSION,
  traceRetentionPolicySchema,
} from '../src/preview-protocol';
import {
  BROWSER_TABS_MESSAGE_TYPES,
  type BrowserTabsRestorePlan,
  BrowserTabsRestorePlanSchema,
  DEFAULT_BLANK_TAB_URL,
  type PersistedBrowserTabRecord,
  PersistedBrowserTabRecordSchema,
  type PersistedPreviewTabs,
  PersistedPreviewTabsSchema,
  type PreviewTabEvent,
  PreviewTabEventSchema,
  type PreviewTabSnapshot,
  PreviewTabSnapshotSchema,
  planLazyTabRestore,
  type RestoredBrowserTab,
  RestoredBrowserTabSchema,
} from '../src/preview-tabs';

// ---------------------------------------------------------------------------
// 1. Preview broker protocol v1 & M5 domain schemas
// ---------------------------------------------------------------------------

interface BrokerFixtureCase {
  name: string;
  raw: string;
  expect: 'ok' | 'malformed' | 'unsupported_version';
  expectEnvelope: string;
}

interface BrokerFixture {
  protocolVersion: number;
  messageTypes: string[];
  cases: BrokerFixtureCase[];
}

const brokerFixture: BrokerFixture = await Bun.file(
  new URL('../fixtures/preview-broker-v1.json', import.meta.url),
).json();

const EXPECTED_BROKER_TYPES = [
  'broker.attach',
  'broker.attach.ack',
  'broker.detach',
  'broker.cdp.call',
  'broker.cdp.result',
  'broker.cdp.event',
  'broker.error',
  'broker.control.set',
  'broker.control.ack',
  'broker.credential.prompt',
  'broker.credential.result',
  'broker.device.get',
  'broker.device.set',
  'broker.device.state',
] as const;

describe('preview broker protocol v1 & M5 domain schemas', () => {
  test('fixture declares all 14 broker v1 message types and valid/negative cases', () => {
    expect(brokerFixture.protocolVersion).toBe(1);
    expect([...brokerFixture.messageTypes].sort()).toEqual([...EXPECTED_BROKER_TYPES].sort());
    expect(brokerFixture.cases.length).toBeGreaterThanOrEqual(16);
  });

  test('preview protocol module exports matching version, types and round-trips every fixture', () => {
    expect(PREVIEW_BROKER_VERSION).toBe(brokerFixture.protocolVersion);
    expect(([...PREVIEW_BROKER_MESSAGE_TYPES] as string[]).sort()).toEqual(
      ([...brokerFixture.messageTypes] as string[]).sort(),
    );

    for (const c of brokerFixture.cases) {
      let outcome = 'ok';
      try {
        const parsed = decodePreviewBrokerMessage(c.raw);
        expect(decodePreviewBrokerMessage(encodePreviewBrokerMessage(parsed))).toEqual(parsed);
      } catch (err) {
        if (err instanceof ProtocolError) {
          outcome = err.code;
        } else {
          throw err;
        }
      }
      expect(outcome, `case ${c.name}`).toBe(c.expect);
    }
  });

  test('malformed broker frames never echo smuggled secret field names or values', () => {
    for (const field of ['apiKey', 'token', 'secret', 'password', 'cookie', 'profile', 'actorId']) {
      const sentinel = `SENTINEL_${field}_9911`;
      const raw = JSON.stringify({
        v: 1,
        id: 'sec-1',
        type: 'broker.attach',
        payload: {
          targetId: 'preview-1',
          sessionHandle: 'sess-1',
          attachNonce: 'nonce-12345678',
          [field]: sentinel,
        },
      });
      let caught: unknown;
      try {
        decodePreviewBrokerMessage(raw);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ProtocolError);
      const serialized = JSON.stringify(caught);
      const message = caught instanceof Error ? caught.message : '';
      expect(serialized).not.toContain(sentinel);
      expect(message).not.toContain(sentinel);
      expect(message).not.toContain(field);
    }
  });

  test('M5 domain schemas validate device descriptors, frozen frames, all 4 annotation tools, baselines and retention', () => {
    expect(
      deviceDescriptorSchema.safeParse({
        presetId: 'android-pixel-emulated',
        labelKey: 'preview.device.androidPixel',
        viewportWidth: 412,
        viewportHeight: 915,
        deviceScaleFactor: 2.625,
        userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile',
        orientation: 'portrait',
        hasTouch: true,
        isMobile: true,
        certificationNotice: 'emulated_not_real_device',
      }).success,
    ).toBe(true);

    expect(
      deviceDescriptorSchema.safeParse({
        presetId: 'bad',
        labelKey: 'preview.device.bad',
        viewportWidth: 0,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        userAgent: 'UA',
        orientation: 'portrait',
        hasTouch: false,
        isMobile: false,
      }).success,
    ).toBe(false);

    expect(
      frozenFrameMetadataSchema.safeParse({
        targetId: 'preview-1',
        frameId: 'frame-main',
        navigationGeneration: 4,
        pageUrl: 'http://127.0.0.1:4173/dashboard',
        viewportWidthCss: 1280,
        viewportHeightCss: 720,
        imageWidthPx: 2560,
        imageHeightPx: 1440,
        scrollX: 0,
        scrollY: 180,
        zoom: 1.25,
        deviceScaleFactor: 2,
        hostDpiScale: 1.5,
        screenshotHash: 'a'.repeat(64),
        capturedAt: 1_763_000_000_000,
      }).success,
    ).toBe(true);

    for (const shape of [
      { tool: 'box', rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } },
      {
        tool: 'freehand',
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.2, y: 0.25 },
        ],
      },
      { tool: 'arrow', from: { x: 0.2, y: 0.2 }, to: { x: 0.7, y: 0.8 } },
      { tool: 'text', at: { x: 0.4, y: 0.5 }, label: 'Button misaligned' },
    ]) {
      expect(annotationShapeSchema.safeParse(shape).success).toBe(true);
    }

    expect(
      annotationShapeSchema.safeParse({
        tool: 'box',
        rect: { x: 1.5, y: 0, width: 0.2, height: 0.2 },
      }).success,
    ).toBe(false);

    expect(
      baselineKeySchema.safeParse({
        browserKind: 'chromium',
        browserBuild: '153.0.8010.12',
        viewportWidth: 1280,
        viewportHeight: 720,
        deviceScaleFactor: 1,
        fontSetDigest: 'b'.repeat(64),
        commitSha: 'e3c3934abcdef',
      }).success,
    ).toBe(true);

    expect(
      traceRetentionPolicySchema.safeParse({
        maxAgeMs: 7 * 24 * 60 * 60 * 1000,
        maxTracesPerProfile: 25,
        maxTotalBytes: 64 * 1024 * 1024,
        requireRedactedBeforeExport: true,
      }).success,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. Preview tabs v1, lifecycle events, persistence & lazy restore
// ---------------------------------------------------------------------------

interface TabsFixture {
  protocolVersion: number;
  snapshot: PreviewTabSnapshot;
  events: PreviewTabEvent[];
  persisted: PersistedPreviewTabs;
  lifecycleEvents: PreviewTabEvent[];
}

const tabsFixture = (await Bun.file(
  new URL('../fixtures/preview-tabs-v1.json', import.meta.url),
).json()) as unknown as TabsFixture;
const { snapshot, events, persisted, lifecycleEvents } = tabsFixture;

describe('preview tabs v1', () => {
  test('preserves the compatibility fixture through validated JSON round trips', () => {
    expect(tabsFixture.protocolVersion).toBe(1);

    const tab: PreviewTabSnapshot = PreviewTabSnapshotSchema.parse(snapshot);
    expect(PreviewTabSnapshotSchema.parse(JSON.parse(JSON.stringify(tab)))).toEqual(snapshot);

    expect(events.map(({ kind }) => kind)).toEqual([
      'started',
      'committed',
      'completed',
      'failed',
      'url_changed',
      'title_changed',
      'favicon_changed',
      'history_changed',
    ]);
    for (const payload of events) {
      const event: PreviewTabEvent = PreviewTabEventSchema.parse(payload);
      expect(PreviewTabEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(payload);
    }

    const state: PersistedPreviewTabs = PersistedPreviewTabsSchema.parse(persisted);
    expect(PersistedPreviewTabsSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(persisted);
  });

  test('requires preview tab IDs in snapshots and events', () => {
    for (const tabId of ['main', 'preview-', 'preview--1', 'preview-1a', 'xpreview-1', 1]) {
      expect(PreviewTabSnapshotSchema.safeParse({ ...snapshot, tabId }).success).toBe(false);
      expect(PreviewTabEventSchema.safeParse({ ...events[0], tabId }).success).toBe(false);
    }
  });

  test('rejects malformed, wrongly typed, and extra snapshot fields', () => {
    const { generation, ...withoutGeneration } = snapshot;
    for (const input of [
      null,
      [],
      withoutGeneration,
      { ...snapshot, generation: String(generation) },
      { ...snapshot, label: false },
      { ...snapshot, url: 42 },
      { ...snapshot, title: [] },
      { ...snapshot, faviconUrl: true },
      { ...snapshot, loading: 'false' },
      { ...snapshot, canGoBack: 1 },
      { ...snapshot, canGoForward: 'false' },
      { ...snapshot, extra: true },
    ]) {
      expect(PreviewTabSnapshotSchema.safeParse(input).success).toBe(false);
    }
  });

  test('rejects malformed, wrongly typed, and extra event fields', () => {
    const started = { tabId: snapshot.tabId, navigationGeneration: 3, kind: 'started' };
    for (const input of [
      null,
      [],
      { tabId: started.tabId, kind: started.kind },
      { ...started, kind: 'stopped' },
      { ...started, navigationGeneration: '3' },
      { ...started, kind: 'url_changed', url: false },
      { ...started, kind: 'title_changed', title: [] },
      { ...started, kind: 'favicon_changed', faviconUrl: false },
      { ...started, kind: 'history_changed', canGoBack: 'true', canGoForward: false },
      { ...started, kind: 'history_changed', canGoBack: true, canGoForward: 0 },
      { ...started, kind: 'failed', errorCode: {} },
      { ...started, extra: true },
    ]) {
      expect(PreviewTabEventSchema.safeParse(input).success).toBe(false);
    }
  });

  test('requires an integer failureKind only on process_failed events', () => {
    const base = { tabId: snapshot.tabId, navigationGeneration: 3 };
    const crash = { ...base, kind: 'process_failed' } as const;
    for (const failureKind of [0, 2, 99]) {
      const payload = { ...crash, failureKind };
      expect(PreviewTabEventSchema.parse(JSON.parse(JSON.stringify(payload)))).toEqual(payload);
    }
    for (const input of [
      crash,
      ...[null, '2', 1.5, Infinity, NaN].map((failureKind) => ({ ...crash, failureKind })),
      { ...crash, failureKind: 2, errorCode: 'unexpected' },
      { ...base, kind: 'completed', failureKind: 2 },
    ]) {
      expect(PreviewTabEventSchema.safeParse(input).success).toBe(false);
    }
  });

  test('rejects malformed persistence objects and tab entries', () => {
    const [tab] = persisted.tabs;
    for (const input of [
      null,
      [],
      { tabs: persisted.tabs },
      { ...persisted, activeIndex: '1' },
      { ...persisted, tabs: {} },
      { ...persisted, extra: true },
      { ...persisted, tabs: [null] },
      { ...persisted, tabs: [{ ...tab, url: 1 }] },
      { ...persisted, tabs: [{ ...tab, title: false }] },
      { ...persisted, tabs: [{ ...tab, order: '0' }] },
      { ...persisted, tabs: [{ ...tab, extra: true }] },
    ]) {
      expect(PersistedPreviewTabsSchema.safeParse(input).success).toBe(false);
    }
  });

  test('rejects secret-bearing fields before serialization', () => {
    for (const field of ['apiKey', 'accessToken', 'cookies', 'authorization', 'password']) {
      const secret = { [field]: 'test-secret' };
      expect(() =>
        JSON.stringify(PreviewTabSnapshotSchema.parse({ ...snapshot, ...secret })),
      ).toThrow();
      expect(() =>
        JSON.stringify(PreviewTabEventSchema.parse({ ...events[0], ...secret })),
      ).toThrow();
      expect(() =>
        JSON.stringify(PersistedPreviewTabsSchema.parse({ ...persisted, ...secret })),
      ).toThrow();
      expect(() =>
        JSON.stringify(
          PersistedPreviewTabsSchema.parse({
            ...persisted,
            tabs: persisted.tabs.map((tab) => ({ ...tab, ...secret })),
          }),
        ),
      ).toThrow();
    }
  });
});

describe('preview tab lifecycle events', () => {
  const [opened, closed] = lifecycleEvents as unknown as [
    Record<string, unknown> & { tab: PreviewTabSnapshot },
    Record<string, unknown>,
  ];

  test('round-trips the tab_opened and tab_closed fixture entries', () => {
    expect(lifecycleEvents.map(({ kind }) => kind)).toEqual(['tab_opened', 'tab_closed']);
    for (const payload of lifecycleEvents) {
      const event: PreviewTabEvent = PreviewTabEventSchema.parse(payload);
      expect(PreviewTabEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(payload);
    }
    const { openerTabId, ...withoutOpener } = opened;
    expect(openerTabId).toBe('preview-12');
    expect(PreviewTabEventSchema.safeParse(withoutOpener).success).toBe(true);
  });

  test('rejects malformed lifecycle payloads and lifecycle fields on other kinds', () => {
    const { tab, ...openedWithoutTab } = opened;
    const started = { tabId: 'preview-12', navigationGeneration: 3, kind: 'started' };
    for (const input of [
      openedWithoutTab,
      { ...opened, tab: { ...tab, extra: true } },
      { ...opened, tab: { ...tab, tabId: 'main' } },
      { ...opened, openerTabId: 'main' },
      { ...opened, openerTabId: 7 },
      { ...opened, extra: true },
      { ...closed, tab },
      { ...closed, openerTabId: 'preview-12' },
      { ...closed, extra: true },
      { ...closed, tabId: 'main' },
      { ...started, tab },
      { ...started, openerTabId: 'preview-12' },
      { ...started, kind: 'title_changed', title: 'x', tab },
    ]) {
      expect(PreviewTabEventSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('S11.33 browser tab persistence and lazy restore', () => {
  test('plans lazy restore sorted by order with only the active tab eager', () => {
    expect(DEFAULT_BLANK_TAB_URL).toBe('about:blank');

    const record: PersistedBrowserTabRecord = PersistedBrowserTabRecordSchema.parse({
      url: 'https://example.test/docs',
      title: 'Docs',
      order: 0,
      active: true,
    });
    expect(record.active).toBe(true);

    const plan: BrowserTabsRestorePlan = planLazyTabRestore({
      tabs: [
        { url: 'https://example.test/second', title: 'Second', order: 1 },
        { url: 'https://example.test/first', title: 'First', order: 0 },
        { url: 'https://example.test/third', title: 'Third', order: 2 },
      ],
      activeIndex: 0,
    });

    expect(BrowserTabsRestorePlanSchema.parse(plan)).toEqual(plan);
    expect(plan.fallbackUsed).toBe(false);
    expect(plan.activeIndex).toBe(1);
    const tabs: RestoredBrowserTab[] = plan.tabs.map((tab) => RestoredBrowserTabSchema.parse(tab));
    expect(tabs).toEqual([
      {
        url: 'https://example.test/first',
        title: 'First',
        order: 0,
        active: false,
        loadMode: 'lazy',
      },
      {
        url: 'https://example.test/second',
        title: 'Second',
        order: 1,
        active: true,
        loadMode: 'eager',
      },
      {
        url: 'https://example.test/third',
        title: 'Third',
        order: 2,
        active: false,
        loadMode: 'lazy',
      },
    ]);
  });

  test('fails closed to a single blank eager tab on corrupt or partial state', () => {
    const expectedFallback: BrowserTabsRestorePlan = {
      tabs: [
        {
          url: 'about:blank',
          title: '',
          order: 0,
          active: true,
          loadMode: 'eager',
        },
      ],
      activeIndex: 0,
      fallbackUsed: true,
    };

    for (const corrupt of [
      null,
      undefined,
      'corrupt-string',
      42,
      {},
      { tabs: [], activeIndex: 0 },
      { tabs: [{ url: 'https://example.test/', title: 'Ok', order: 0 }], activeIndex: 1 },
      { tabs: [{ url: 'https://example.test/', order: 0 }], activeIndex: 0 },
      {
        tabs: [{ url: 'https://example.test/', title: 'Ok', order: 0, extra: true }],
        activeIndex: 0,
      },
      { tabs: [{ url: 'https://example.test/', title: 'Ok', order: 0, active: false }] },
    ]) {
      expect(planLazyTabRestore(corrupt)).toEqual(expectedFallback);
    }
  });

  test('declares strict browser tab persistence protocol messages and rejects secret fields', () => {
    expect(BROWSER_TABS_MESSAGE_TYPES).toEqual([
      'browser.tabs.load',
      'browser.tabs.save',
      'browser.tabs.state',
    ]);
    for (const typeName of BROWSER_TABS_MESSAGE_TYPES) {
      expect<readonly string[]>(MESSAGE_TYPES).toContain(typeName);
    }

    const frames = [
      {
        v: PROTOCOL_VERSION,
        id: 'bt-1',
        type: 'browser.tabs.load',
        payload: { projectId: 'proj-1' },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'bt-2',
        type: 'browser.tabs.save',
        payload: {
          projectId: 'proj-1',
          state: {
            tabs: [{ url: 'https://example.test/', title: 'Home', order: 0 }],
            activeIndex: 0,
          },
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'bt-3',
        type: 'browser.tabs.state',
        payload: {
          projectId: 'proj-1',
          tabs: [
            {
              url: 'https://example.test/',
              title: 'Home',
              order: 0,
              active: true,
              loadMode: 'eager',
            },
          ],
          activeIndex: 0,
          fallbackUsed: false,
        },
      },
    ] as const;

    for (const frame of frames) {
      const decoded = decodeMessage(frame);
      expect(decodeMessage(encodeMessage(decoded))).toEqual(decoded);
    }

    for (const secretField of ['apiKey', 'token', 'password', 'cookies', 'authorization']) {
      expect(() =>
        decodeMessage({
          v: PROTOCOL_VERSION,
          id: 'bt-bad',
          type: 'browser.tabs.save',
          payload: {
            projectId: 'proj-1',
            state: persisted,
            [secretField]: 'should-never-pass',
          },
        }),
      ).toThrow(ProtocolError);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Preview IPC contract fixture v1 (pinned with src-tauri/tests/preview_ipc_contract.rs)
// ---------------------------------------------------------------------------

interface CommandEntry {
  readonly method: string;
  readonly params: readonly unknown[];
  readonly request: Record<string, unknown> | null;
  readonly response: unknown;
}

interface EventEntry {
  readonly method: string;
  readonly samples: readonly unknown[];
}

interface ContractFixture {
  readonly protocolVersion: number;
  readonly commands: Record<string, CommandEntry>;
  readonly events: Record<string, EventEntry>;
}

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
type ListenFn = (
  channel: string,
  handler: (event: { event: string; id: number; payload: unknown }) => void,
) => Promise<() => void>;
type PortMethod = (...args: unknown[]) => unknown;
type PortFactory = (invoke: InvokeFn, listen: ListenFn) => Record<string, PortMethod>;

const ipcContractFixture = (await Bun.file(
  new URL('../fixtures/preview-ipc-contract-v1.json', import.meta.url),
).json()) as ContractFixture;

// Loaded by URL because the shared package cannot depend on the UI package at
// type level; the real port is what the fixture must match.
const uiPortModule = new URL('../../ui/src/lib/preview-ipc.ts', import.meta.url).href;
const { createTauriPreviewIpc } = (await import(uiPortModule)) as {
  createTauriPreviewIpc: PortFactory;
};

const previewTabId = z.string().regex(/^preview-\d+$/);
const availability = z.enum(['supported', 'unsupported']);

const brokerStatusSchema = z.strictObject({
  targetId: z.string(),
  kind: z.enum(['isolated_webview2', 'pinned_chromium_independent']),
  url: z.string(),
  isolationVerdict: z.enum(['proven', 'blocked']),
  certificationKind: z.enum(['isolated_webview2_brokered', 'independent_chromium_fidelity']),
  isWebView2Certification: z.boolean(),
  isRealDeviceCertification: z.boolean(),
  attachedBy: z.string().nullable(),
  navigationGeneration: z.int().nonnegative(),
  blockedReasonCode: z.string().optional(),
  pipeName: z.string().optional(),
  attachNonce: z.string().optional(),
});
const tabListSchema = z.strictObject({
  tabs: z.array(PreviewTabSnapshotSchema),
  activeTabId: previewTabId.nullable(),
});
const capabilitiesSchema = z.strictObject({
  favicon: availability,
  theme: availability,
  find: availability,
});
const keyRelaySchema = z.strictObject({
  key: z.string().min(1).max(32),
  ctrlKey: z.boolean(),
  shiftKey: z.boolean(),
  altKey: z.boolean(),
  metaKey: z.boolean(),
  isComposing: z.boolean(),
});
const unit = z.null();

const RESPONSE_SCHEMAS: Record<string, z.ZodType> = {
  preview_broker_status: brokerStatusSchema,
  preview_open: brokerStatusSchema,
  preview_navigate: brokerStatusSchema,
  preview_set_bounds: unit,
  preview_set_visibility: unit,
  preview_focus: unit,
  tab_list: tabListSchema,
  tab_open: PreviewTabSnapshotSchema,
  tab_close: unit,
  tab_switch: unit,
  tab_navigate: unit,
  tab_set_bounds: unit,
  tab_set_visibility: unit,
  tab_set_suspended: unit,
  tab_back: unit,
  tab_forward: unit,
  tab_reload: unit,
  tab_stop: unit,
  tab_hard_reload: unit,
  tab_open_devtools: unit,
  tab_set_zoom: unit,
  tab_clear_data: unit,
  tab_find: z.string(),
  tab_set_color_scheme: unit,
  tab_set_device: deviceSnapshotSchema,
  tab_get_device: deviceSnapshotSchema,
  open_external: unit,
  tab_capture_preview: z.string(),
  tab_runtime_capabilities: capabilitiesSchema,
};

const EVENT_SCHEMAS: Record<string, z.ZodType> = {
  'preview-tab-event': PreviewTabEventSchema,
  'preview-key-relay': keyRelaySchema,
  [DEVICE_STATE_CHANGED_EVENT]: deviceStateChangedSchema,
};

interface Recorder {
  readonly invocations: { cmd: string; args: Record<string, unknown> | undefined }[];
  readonly listeners: Map<string, (event: { event: string; id: number; payload: unknown }) => void>;
  readonly port: Record<string, PortMethod>;
}

function recordingPort(): Recorder {
  const invocations: Recorder['invocations'] = [];
  const listeners: Recorder['listeners'] = new Map();
  const invoke: InvokeFn = async (cmd, args) => {
    invocations.push({ cmd, args });
    const entry = ipcContractFixture.commands[cmd];
    if (!entry) throw new Error(`port invoked "${cmd}", which the contract fixture lacks`);
    return entry.response;
  };
  const listen: ListenFn = async (channel, handler) => {
    listeners.set(channel, handler);
    return () => listeners.delete(channel);
  };
  return { invocations, listeners, port: createTauriPreviewIpc(invoke, listen) };
}

const methodOwners = new Map<string, string>([
  ...Object.entries(ipcContractFixture.commands).map(
    ([cmd, entry]) => [entry.method, cmd] as const,
  ),
  ...Object.entries(ipcContractFixture.events).map(
    ([channel, entry]) => [entry.method, channel] as const,
  ),
]);

describe('preview IPC contract fixture v1', () => {
  test('is version 1 and maps each port method to exactly one command or event', () => {
    expect(ipcContractFixture.protocolVersion).toBe(1);
    const declared = [
      ...Object.values(ipcContractFixture.commands).map((entry) => entry.method),
      ...Object.values(ipcContractFixture.events).map((entry) => entry.method),
    ];
    expect(new Set(declared).size).toBe(declared.length);
  });

  test('covers every method of the real Tauri port, and nothing else', () => {
    const portMethods = Object.keys(recordingPort().port).sort();
    const missingFromFixture = portMethods.filter((method) => !methodOwners.has(method));
    const missingFromPort = [...methodOwners.keys()].filter(
      (method) => !portMethods.includes(method),
    );
    expect({ missingFromFixture, missingFromPort }).toEqual({
      missingFromFixture: [],
      missingFromPort: [],
    });
  });

  test('declares a strict response schema for every fixture command', () => {
    const commands = Object.keys(ipcContractFixture.commands).sort();
    expect(commands).toEqual(Object.keys(RESPONSE_SCHEMAS).sort());
    expect(Object.keys(ipcContractFixture.events).sort()).toEqual(
      Object.keys(EVENT_SCHEMAS).sort(),
    );
  });

  for (const [cmd, entry] of Object.entries(ipcContractFixture.commands)) {
    test(`${cmd}: the port sends the fixture request and returns a schema-valid response`, async () => {
      const schema = RESPONSE_SCHEMAS[cmd];
      if (!schema) throw new Error(`no response schema for fixture command "${cmd}"`);
      const parsed = schema.safeParse(entry.response);
      if (!parsed.success) {
        throw new Error(`${cmd} response violates its schema: ${parsed.error.message}`);
      }
      expect(parsed.data).toEqual(entry.response);

      const { invocations, port } = recordingPort();
      const method = port[entry.method];
      if (!method) throw new Error(`port has no "${entry.method}" for "${cmd}"`);
      const result = await method(...entry.params);

      expect(invocations).toEqual([{ cmd, args: entry.request ?? undefined }]);
      expect(result).toEqual(entry.response);
    });
  }

  for (const [channel, entry] of Object.entries(ipcContractFixture.events)) {
    test(`${channel}: every sample is schema-valid and reaches the port subscriber unchanged`, async () => {
      const schema = EVENT_SCHEMAS[channel];
      if (!schema) throw new Error(`no event schema for fixture channel "${channel}"`);
      for (const sample of entry.samples) {
        const parsed = schema.safeParse(sample);
        if (!parsed.success) {
          throw new Error(`${channel} sample violates its schema: ${parsed.error.message}`);
        }
        expect(parsed.data).toEqual(sample);
      }

      const { listeners, port } = recordingPort();
      const subscribe = port[entry.method];
      if (!subscribe) throw new Error(`port has no "${entry.method}" for "${channel}"`);
      const received: unknown[] = [];
      await subscribe((value: unknown) => received.push(value));
      const deliver = listeners.get(channel);
      if (!deliver) throw new Error(`${entry.method} did not listen on "${channel}"`);
      entry.samples.forEach((payload, id) => {
        deliver({ event: channel, id, payload });
      });
      expect(received).toEqual([...entry.samples]);
    });
  }

  test('covers every preview tab event kind', () => {
    const samples = ipcContractFixture.events['preview-tab-event']?.samples ?? [];
    const kinds = samples.map((sample) => (sample as { kind: string }).kind).sort();
    const schemaKinds = PreviewTabEventSchema.options.map((option) => option.shape.kind.value);
    expect(kinds).toEqual([...schemaKinds].sort());
  });
});
