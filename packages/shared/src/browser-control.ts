import { z } from 'zod';
import {
  annotationLabelsSchema,
  annotationModeSchema,
  annotationStateSchema,
  annotationThemeSchema,
  browserAnnotationAttachmentSchema,
} from './browser-annotation';
import {
  BROWSER_MENU_MAX_ITEMS,
  BROWSER_OVERLAY_FRAME_MAX_BASE64,
  browserMenuAnchorSchema,
  browserMenuEntrySchema,
  browserMenuEventSchema,
  browserMenuThemeSchema,
  browserPageStateSchema,
} from './browser-menu';

export * from './browser-menu';

const PROTOCOL_VERSION = 1 as const;
const messageId = z.string().min(1).max(64);
const tabId = z.string().regex(/^preview-\d{1,9}$/);
const requestId = z.string().regex(/^bcr-[0-9a-f]{32}$/);

/** Browser tools served by the `usagii-subagents` MCP bridge, in catalog order. */
export const BROWSER_BRIDGE_TOOL_NAMES = [
  'browser_navigate',
  'browser_snapshot',
  'browser_screenshot',
  'browser_interact',
  'browser_set_viewport',
  'browser_request_credential_fill',
  'browser_fallback_agent',
] as const;
export type BrowserBridgeToolName = (typeof BROWSER_BRIDGE_TOOL_NAMES)[number];

/** Actions accepted by `browser_interact`. */
export const BROWSER_INTERACT_ACTIONS = [
  'click',
  'type',
  'fill',
  'press',
  'submit',
  'scroll',
] as const;
export type BrowserInteractAction = (typeof BROWSER_INTERACT_ACTIONS)[number];

/** Actions accepted by `browser_fallback_agent` (separate headless browser, never the user's tab). */
export const BROWSER_FALLBACK_ACTIONS = [
  'open',
  'snapshot',
  'click',
  'fill',
  'press',
  'scroll',
  'close',
] as const;
export type BrowserFallbackAction = (typeof BROWSER_FALLBACK_ACTIONS)[number];

/** Largest base64 screenshot carried by `browser.bridge.result`. */
export const BROWSER_SCREENSHOT_MAX_BASE64 = 8_000_000;

/** Kinds of secret field an agent may ask the user to fill. */
export const BROWSER_CREDENTIAL_FIELD_KINDS = ['password', 'otp', 'token', 'username'] as const;
export const browserCredentialFieldKindSchema = z.enum(BROWSER_CREDENTIAL_FIELD_KINDS);
export type BrowserCredentialFieldKind = z.infer<typeof browserCredentialFieldKindSchema>;

/** Who drives a browser tab right now. */
export const BROWSER_CONTROL_MODES = [
  'idle',
  'agent',
  'human_takeover',
  'credential_fill',
] as const;
export const browserControlModeSchema = z.enum(BROWSER_CONTROL_MODES);
export type BrowserControlMode = z.infer<typeof browserControlModeSchema>;

/** One-shot reference tying a private-pipe secret to a pending browser credential request. */
export const BROWSER_CREDENTIAL_REF_RE = /^browser:[0-9a-f]{32}$/;

const origin = z.string().min(1).max(512);
const fieldLabel = z.string().max(80);

export const browserControlLeaseStateSchema = z.strictObject({
  tabId,
  mode: browserControlModeSchema,
  leaseEpoch: z.int().nonnegative(),
  ownerLabel: z.string().max(80).nullable(),
});
export type BrowserControlLeaseState = z.infer<typeof browserControlLeaseStateSchema>;

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

/**
 * @primitive Browser control & credential frames (`browser.bridge.*`, `browser.host.*`,
 * `browser.control.*`, `browser.credential.*`, `browser.annotation.*`)
 * @invariants
 * - No frame has a field that can carry a secret: every payload is a strict object, a credential
 *   request/receipt names only the origin, the field and an opaque id, and a receipt never reports
 *   a suffix, prefix or length. Secrets travel only over the `-private-v1` pipe.
 * - `browser.bridge.call` (per-turn bridge token) and `browser.host.tab` (carries the per-tab broker
 *   nonce) are webview-forbidden in `src-tauri/src/protocol.rs`; neither is ever broadcast.
 * - `browser.control.state`, `browser.credential.request` and `browser.credential.receipt` are
 *   pushes; a reply to `browser.control.get` / `.action` reuses the request id.
 * - `browser.annotation.set` is answered by `browser.annotation.state`, which is also pushed whenever
 *   the tool changes on its own; `browser.annotation.created` is a push and carries a blob digest,
 *   never image bytes.
 * @consumers `BrowserAgentService`, `mcp-spawn-bridge.ts`, `EnginePipeServer`, `engine-ipc.ts`,
 * `src-tauri/src/protocol.rs`, `src-tauri/src/supervisor.rs`
 */
export const browserControlMessageSchema = z.discriminatedUnion('type', [
  envelope(
    'browser.bridge.call',
    z.strictObject({
      token: z.string().regex(/^[0-9a-f]{64}$/),
      tool: z.enum(BROWSER_BRIDGE_TOOL_NAMES),
      arguments: z.record(z.string(), z.unknown()),
    }),
  ),
  envelope(
    'browser.bridge.result',
    z.strictObject({
      ok: z.boolean(),
      text: z.string().max(65_536),
      /** `browser_screenshot` only. */
      image: z
        .strictObject({
          mimeType: z.literal('image/jpeg'),
          data: z.string().min(1).max(BROWSER_SCREENSHOT_MAX_BASE64),
        })
        .optional(),
      errorCode: z.string().min(1).max(64).optional(),
    }),
  ),
  envelope(
    'browser.host.tab',
    z.discriminatedUnion('state', [
      z.strictObject({
        state: z.literal('opened'),
        tabId,
        openedUrl: z.string().min(1).max(8192),
        pipeName: z.string().min(1).max(256),
        attachNonce: z.string().min(8).max(128),
      }),
      z.strictObject({ state: z.literal('activated'), tabId }),
      z.strictObject({ state: z.literal('closed'), tabId }),
    ]),
  ),
  envelope('browser.host.ack', z.strictObject({ ok: z.boolean() })),
  envelope('browser.control.get', z.strictObject({})),
  envelope(
    'browser.control.action',
    z.strictObject({ tabId, action: z.enum(['take_over', 'hand_back', 'stop']) }),
  ),
  envelope(
    'browser.control.state',
    z.strictObject({ leases: z.array(browserControlLeaseStateSchema).max(64) }),
  ),
  envelope(
    'browser.credential.request',
    z.strictObject({
      requestId,
      tabId,
      origin,
      fieldKind: browserCredentialFieldKindSchema,
      fieldLabel,
      ownerLabel: z.string().max(80),
      reason: z.string().max(200),
    }),
  ),
  envelope('browser.credential.cancel', z.strictObject({ requestId })),
  envelope(
    'browser.credential.receipt',
    z.strictObject({
      requestId,
      status: z.enum(['filled', 'canceled', 'rejected']),
      fieldKind: browserCredentialFieldKindSchema,
      origin,
    }),
  ),
  envelope(
    'browser.annotation.set',
    z.strictObject({
      tabId,
      mode: annotationModeSchema,
      pinned: z.boolean(),
      theme: annotationThemeSchema,
      labels: annotationLabelsSchema,
    }),
  ),
  envelope('browser.annotation.state', annotationStateSchema),
  envelope(
    'browser.annotation.created',
    z.strictObject({ tabId, annotation: browserAnnotationAttachmentSchema }),
  ),
  envelope(
    'browser.menu.open',
    z.strictObject({
      tabId,
      menuToken: z.int().positive(),
      anchor: browserMenuAnchorSchema,
      items: z.array(browserMenuEntrySchema).min(1).max(BROWSER_MENU_MAX_ITEMS),
      theme: browserMenuThemeSchema,
      ariaLabel: z.string().min(1).max(120),
      initialFocus: z.enum(['first', 'last', 'none']).optional(),
    }),
  ),
  envelope(
    'browser.menu.close',
    z.strictObject({
      tabId,
      menuToken: z.int().positive().optional(),
    }),
  ),
  envelope(
    'browser.menu.ack',
    z.strictObject({
      ok: z.boolean(),
      tabId,
      menuToken: z.int().positive().optional(),
      reason: z.string().min(1).max(64).optional(),
    }),
  ),
  envelope('browser.menu.event', browserMenuEventSchema),
  envelope('browser.page.probe', z.strictObject({ tabId })),
  envelope('browser.page.state', browserPageStateSchema),
  envelope(
    'browser.overlay.park',
    z.strictObject({
      tabId,
      parked: z.boolean(),
    }),
  ),
  envelope('browser.overlay.ack', z.strictObject({ ok: z.boolean() })),
  envelope(
    'browser.overlay.frame',
    z.strictObject({
      tabId,
      mimeType: z.enum(['image/png', 'image/jpeg']),
      data: z.string().min(1).max(BROWSER_OVERLAY_FRAME_MAX_BASE64),
    }),
  ),
]);
export type BrowserControlMessage = z.infer<typeof browserControlMessageSchema>;

export const BROWSER_CONTROL_MESSAGE_TYPES = [
  'browser.bridge.call',
  'browser.bridge.result',
  'browser.host.tab',
  'browser.host.ack',
  'browser.control.get',
  'browser.control.action',
  'browser.control.state',
  'browser.credential.request',
  'browser.credential.cancel',
  'browser.credential.receipt',
  'browser.annotation.set',
  'browser.annotation.state',
  'browser.annotation.created',
  'browser.menu.open',
  'browser.menu.close',
  'browser.menu.ack',
  'browser.menu.event',
  'browser.page.probe',
  'browser.page.state',
  'browser.overlay.park',
  'browser.overlay.ack',
  'browser.overlay.frame',
] as const;
