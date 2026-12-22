import {
  AGENT_DPR_MAX,
  AGENT_DPR_MIN,
  AGENT_VIEWPORT_MAX,
  AGENT_VIEWPORT_MIN,
  BROWSER_CREDENTIAL_FIELD_KINDS,
  BROWSER_DEVICE_PRESETS,
  BROWSER_FALLBACK_ACTIONS,
  BROWSER_INTERACT_ACTIONS,
  type BrowserBridgeToolName,
} from '@usagii/shared';

const tabId = {
  type: 'string',
  description: 'Browser tab, e.g. preview-1. Omit to keep using your current tab.',
} as const;

const viewportSide = {
  type: 'integer',
  minimum: AGENT_VIEWPORT_MIN,
  maximum: AGENT_VIEWPORT_MAX,
} as const;

function tool(
  name: BrowserBridgeToolName,
  description: string,
  properties: Readonly<Record<string, unknown>>,
  required: readonly string[] = [],
) {
  const inputSchema = { type: 'object', additionalProperties: false, properties, required };
  return Object.freeze({ name, description, inputSchema });
}

const DESCRIPTORS = {
  browser_navigate: tool(
    'browser_navigate',
    'Opens a public web page, or a dev server of this workspace, in the browser tab the user can see.',
    { tabId, url: { type: 'string', maxLength: 8192 } },
    ['url'],
  ),
  browser_snapshot: tool(
    'browser_snapshot',
    'Lists the interactive elements of the visible browser tab with short refs such as @e1. Take one before acting, and again after STALE_REF or REOBSERVE_REQUIRED.',
    {
      tabId,
      diff: {
        type: 'boolean',
        description: 'Return only what changed since your last snapshot of this page.',
      },
    },
  ),
  browser_screenshot: tool(
    'browser_screenshot',
    'Takes a picture of the visible browser tab. Prefer browser_snapshot unless the look of the page matters.',
    {
      tabId,
      annotate: { type: 'boolean', description: 'Label elements with their current @eN refs.' },
      fullPage: { type: 'boolean', description: 'Capture the whole page, not only the viewport.' },
    },
  ),
  browser_interact: tool(
    'browser_interact',
    'Acts on an element of the visible browser tab. type and fill take the text in value, press a key name in value, scroll up or down in value. Never enter secrets; use browser_request_credential_fill.',
    {
      tabId,
      action: { type: 'string', enum: BROWSER_INTERACT_ACTIONS },
      ref: { type: 'string', description: 'Ref from the latest snapshot, e.g. @e1.' },
      value: { type: 'string', maxLength: 16384 },
    },
    ['action'],
  ),
  browser_set_viewport: tool(
    'browser_set_viewport',
    'Emulates a phone, tablet or desktop viewport in the visible browser tab: size, rotation, pixel ratio, touch and user agent. mode preset needs presetId; mode custom sets single values; mode reset puts back the device the user had before your changes, or removes emulation if you changed nothing yet. All refs become stale, so take a browser_snapshot afterwards.',
    {
      tabId,
      mode: { type: 'string', enum: ['preset', 'custom', 'reset'] },
      presetId: { type: 'string', enum: BROWSER_DEVICE_PRESETS.map(({ presetId }) => presetId) },
      orientation: { type: 'string', enum: ['portrait', 'landscape'] },
      width: {
        ...viewportSide,
        description:
          'For custom, in CSS pixels. Values you omit keep those of the current device; without one, width and height are required.',
      },
      height: viewportSide,
      deviceScaleFactor: { type: 'number', minimum: AGENT_DPR_MIN, maximum: AGENT_DPR_MAX },
      isMobile: { type: 'boolean' },
      hasTouch: { type: 'boolean' },
      userAgent: {
        type: 'string',
        maxLength: 512,
        description: 'For custom. An empty string keeps the real one.',
      },
      reload: {
        type: 'boolean',
        description:
          'Reload the page if the change needs it (requiresReload in the result). Unsaved page input is lost.',
      },
    },
    ['mode'],
  ),
  browser_request_credential_fill: tool(
    'browser_request_credential_fill',
    'Asks the user to enter a secret in a private system prompt and fills it into one field. You never see the value; the result only says whether it was filled.',
    {
      tabId,
      targetRef: { type: 'string', description: 'Ref of the field from the latest snapshot.' },
      fieldKind: { type: 'string', enum: BROWSER_CREDENTIAL_FIELD_KINDS },
      reason: { type: 'string', maxLength: 200, description: 'Shown to the user in the prompt.' },
    },
    ['targetRef', 'fieldKind', 'reason'],
  ),
  browser_fallback_agent: tool(
    'browser_fallback_agent',
    'Drives a separate headless browser that the user cannot see and that is not signed in. Use it for isolated checks, or when the regular browser tools fail with BROWSER_UNAVAILABLE. Never enter secrets here.',
    {
      action: { type: 'string', enum: BROWSER_FALLBACK_ACTIONS },
      url: { type: 'string', maxLength: 8192, description: 'Page for open.' },
      tabId: {
        type: 'string',
        description: 'For open instead of url: the visible tab whose regular tools just failed.',
      },
      ref: { type: 'string', description: 'Ref from the latest fallback snapshot.' },
      value: { type: 'string', maxLength: 16384 },
    },
    ['action'],
  ),
} satisfies Record<BrowserBridgeToolName, unknown>;

/** Returns frozen MCP tool descriptors for the requested browser tools. */
export function buildBrowserMcpTools(names: readonly BrowserBridgeToolName[]) {
  return names.map((name) => DESCRIPTORS[name]);
}
