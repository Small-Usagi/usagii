/**
 * @primitive Engine on-demand Two-Tier Mocking catalog & intent detector (engine service).
 * @invariants
 * - Separate from the frozen `OPENUI_GENUI_LIBRARY` / `FRONTIER` static system prompt so Turn 2+
 *   provider prompt-cache prefixes remain byte-for-byte unchanged.
 * - Exposes Tier 1 `MockHtmlView(title, html, css?, js?)` for small inline component/widget mocks
 *   (rendered inside a dual-layer sandboxed `srcdoc` iframe in `<MockCanvas />`) with separate
 *   `mockHtml`, `mockCss`, and `mockJs` OpenUI Lang statements so `editMode` + `mergeStatements`
 *   patches only the changed layer.
 * - Routes Tier 2 full-page / multi-screen app mocks to `.usagii/mocks/<kebab-slug>.html` served
 *   from the loopback `MockPreviewServer` (`/__usagii/tw.js` + SSE live-reload) with `open_mock_preview`
 *   auto-opening `<RightSplitHost />`.
 * - Never triggers on unit-test mocking prompts (`mock.module`, `vi.mock`, `jest.mock`, mock API/data).
 * @consumers `edit-mode.ts`, `stream-parser.ts`, `DurableChatService`, `packages/engine/test/`
 */
import { createLibrary, defineComponent, type LibraryJSONSchema } from '@openuidev/lang-core';
import { z } from 'zod';
import { OPENUI_GENUI_JSON_SCHEMA } from './catalog-compiler';

const noopRenderer = () => null;

const MOCK_OPENUI_LIBRARY = createLibrary({
  id: 'usagii-mock-html',
  components: [
    defineComponent({
      name: 'MockHtmlView',
      description:
        'Tier 1 sandboxed component/widget mock rendered inside a CSP-isolated srcdoc iframe in MockCanvas. Bind mockHtml, mockCss, and optional mockJs to separate statements.',
      props: z.object({
        title: z.string(),
        html: z.string(),
        css: z.string().optional(),
        js: z.string().optional(),
      }),
      component: noopRenderer,
    }),
  ],
});

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const ChartSeriesSchema = z.object({
  name: z.string(),
  values: z.array(z.number()),
  tone: z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']).optional(),
});

const DirectChartPropsSchema = z.object({
  title: z.string().optional(),
  labels: z.array(z.string()),
  series: z.array(ChartSeriesSchema),
  caption: z.string().optional(),
  valuePrefix: z.string().optional(),
  valueSuffix: z.string().optional(),
  accent: z.string().optional(),
  tone: z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']).optional(),
  variant: z.enum(['default', 'subtle', 'elevated', 'outline']).optional(),
  density: z.enum(['compact', 'comfortable', 'spacious']).optional(),
  striped: z.boolean().optional(),
  bordered: z.boolean().optional(),
});

const EXTENDED_CHART_LIBRARY = createLibrary({
  id: 'usagii-genui-charts-ext',
  components: [
    defineComponent({
      name: 'BarChart',
      description: 'SVG bar chart',
      // A distinct schema object per component: a shared one is emitted once and referenced by the
      // other, which then has no `$defs` entry of its own and fails as an unknown component.
      props: DirectChartPropsSchema.extend({}),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'LineChart',
      description: 'SVG line chart',
      props: DirectChartPropsSchema.extend({}),
      component: noopRenderer,
    }),
  ],
});

/** Frozen JSON Schema for the Tier 1 `MockHtmlView` library. */
export const MOCK_OPENUI_JSON_SCHEMA: LibraryJSONSchema = deepFreeze(
  MOCK_OPENUI_LIBRARY.toJSONSchema(),
);

const EXTENDED_CHART_JSON_SCHEMA: LibraryJSONSchema = EXTENDED_CHART_LIBRARY.toJSONSchema();

/** Combined JSON Schema (standard GenUI + chart aliases + on-demand `MockHtmlView`) for stream validation. */
export const OPENUI_EXTENDED_JSON_SCHEMA: LibraryJSONSchema = deepFreeze({
  ...OPENUI_GENUI_JSON_SCHEMA,
  $defs: {
    ...OPENUI_GENUI_JSON_SCHEMA.$defs,
    ...EXTENDED_CHART_JSON_SCHEMA.$defs,
    ...MOCK_OPENUI_JSON_SCHEMA.$defs,
  },
  properties: {
    ...OPENUI_GENUI_JSON_SCHEMA.properties,
    ...EXTENDED_CHART_JSON_SCHEMA.properties,
    ...MOCK_OPENUI_JSON_SCHEMA.properties,
  },
});

const MOCK_SIGNATURES = Object.values(MOCK_OPENUI_LIBRARY.toSpec().components)
  .map((c) => c.signature)
  .filter(Boolean)
  .join('; ');

const MOCK_CATALOG_TAIL = [
  '<genui_mock_catalog>',
  'Two-Tier AI Visual Mocking Routing:',
  '1. TIER 1 — Small Component / Widget Mock (navbar, card, button, modal, widget, micro-interaction):',
  `   Emit an inline \`\`\`openui block using: ${MOCK_SIGNATURES}`,
  '   ALWAYS bind `mockHtml`, `mockCss`, and `mockJs` to SEPARATE OpenUI Lang statements so follow-up `editMode` tweaks patch ONLY the changed layer (e.g., CSS-only edits without re-streaming HTML):',
  '   ```openui',
  '   mockHtml = "<div class=\\"p-4 rounded-xl border\\">...</div>"',
  '   mockCss = ".btn { border-radius: 9999px; }"',
  '   mockJs = ""',
  '   root = MockHtmlView("Widget Title", mockHtml, mockCss, mockJs)',
  '   ```',
  '   Tailwind v4 utility classes are loaded offline automatically inside the sandboxed iframe (`/__usagii/tw.js`). External network URLs are blocked by CSP; use inline SVG/CSS or data URIs.',
  '2. TIER 2 — Large Page / Full App Mock (full screen, landing page, dashboard, multi-section app):',
  '   Write a complete, self-contained HTML file to `.usagii/mocks/<kebab-slug>.html` (include `<script src="/__usagii/tw.js"></script>` in `<head>` if using Tailwind v4 — never external CDNs).',
  '   Writing `.usagii/mocks/<kebab-slug>.html` automatically emits `open_mock_preview` to open/focus the Right Split Pane Browser Preview with SSE live-reload on subsequent `apply_patch` edits.',
  '</genui_mock_catalog>',
].join('\n');

const SLASH_MOCK_RE = /(?:^|\s)\/mock(?:\s|$)/i;
const TEST_MOCK_FALSE_POSITIVE_RE =
  /\b(?:mock\.module|vi\.mock|jest\.mock|bun:test|unit\s+test|mock\s+(?:server|api|data|function|fn|response|http|fetch|service|store|db|database|implementation|object|class|handler))\b/i;
const UI_MOCK_INTENT_RE =
  /\b(?:ui\s+mock(?:up)?|app\s+mock(?:up)?|mock(?:up)?\s+(?:of|for)\s+(?:a|an|the|my|our)?\s*(?:app|ui|screen|page|dashboard|form|settings|modal|landing|sidebar|nav|checkout|profile|pricing|login|signup|onboarding|card|button|widget|navbar|component)|wireframe|interactive\s+(?:ui\s+)?(?:preview|prototype|mockup)|prototype\s+(?:a|an|the|my|our)?\s*(?:app|ui|screen|page|dashboard|interface|widget|component)|mock\s+up\s+(?:a|an|the|my|our)?\s*(?:app|ui|screen|page|dashboard|interface|widget|component))\b/i;
const EXISTING_MOCK_SOURCE_RE = /\bMock(?:HtmlView|Canvas|Screen)\s*\(/;

/**
 * Determines whether the on-demand two-tier mock catalog should be injected into the dynamic turn tail.
 * Returns true for `/mock`, editing an existing `MockHtmlView` block, or explicit
 * UI/component/page mockup/wireframe requests — while rejecting unit-test mocking prompts.
 */
export function detectMockIntent(prompt: string, targetSource?: string | null): boolean {
  if (targetSource && EXISTING_MOCK_SOURCE_RE.test(targetSource)) {
    return true;
  }
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  if (SLASH_MOCK_RE.test(trimmed)) {
    return true;
  }
  if (TEST_MOCK_FALSE_POSITIVE_RE.test(trimmed)) {
    return false;
  }
  return UI_MOCK_INTENT_RE.test(trimmed);
}

/** Returns the deterministic, frozen dynamic-tail catalog snippet for two-tier mocking. */
export function compileMockCatalogTail(): string {
  return MOCK_CATALOG_TAIL;
}
