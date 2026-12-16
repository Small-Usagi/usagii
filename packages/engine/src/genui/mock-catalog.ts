/**
 * @primitive Engine on-demand Mock* OpenUI Lang catalog & intent detector (engine service).
 * @invariants
 * - Separate from the frozen `OPENUI_GENUI_LIBRARY` / `FRONTIER` static system prompt so Turn 2+
 *   provider prompt-cache prefixes remain byte-for-byte unchanged.
 * - Exposes neutral `MockCanvas` + 16 `Mock*` app-preview primitives (`MockScreen`, `MockNav`,
 *   `MockSidebar`, `MockSection`, `MockGrid`, `MockCard`, `MockTabs`, `MockStat`, `MockTable`,
 *   `MockList`, `MockBadge`, `MockForm`, `MockInput`, `MockSelect`, `MockToggle`, `MockButton`)
 *   strictly on demand when the user asks for an app mock/wireframe/preview, invokes `/mock`, or
 *   edits an existing `MockCanvas` block.
 * - Never triggers on unit-test mocking prompts (`mock.module`, `vi.mock`, `jest.mock`, mock API/data).
 * @consumers `edit-mode.ts`, `stream-parser.ts`, `DurableChatService`, `packages/engine/test/`
 */
import { createLibrary, defineComponent, type LibraryJSONSchema } from '@openuidev/lang-core';
import { z } from 'zod';
import { OPENUI_GENUI_JSON_SCHEMA } from './catalog-compiler';

const noopRenderer = () => null;

const MockToneSchema = z.enum(['neutral', 'accent', 'success', 'warning', 'error']);
const MockSizeSchema = z.enum(['sm', 'md', 'lg']);
const MockGapSchema = z.enum(['none', 'sm', 'md', 'lg']);
const MockPaddingSchema = z.enum(['none', 'sm', 'md', 'lg']);

const MOCK_OPENUI_LIBRARY = createLibrary({
  id: 'usagii-mock-app',
  components: [
    defineComponent({
      name: 'MockCanvas',
      description: 'Isolated app preview canvas with viewport toggle and --mock-* theme tokens',
      props: z.object({
        title: z.string().optional(),
        mode: z.enum(['light', 'dark']).optional(),
        accent: z.string().optional(),
        canvas: z.string().optional(),
        surface: z.string().optional(),
        radius: z.enum(['none', 'sm', 'md', 'lg', 'full']).optional(),
        font: z.enum(['sans', 'serif', 'mono']).optional(),
        density: z.enum(['compact', 'comfortable', 'spacious']).optional(),
        viewport: z.enum(['desktop', 'mobile']).optional(),
        children: z.array(z.any()),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockScreen',
      description: 'Top-level app screen container inside MockCanvas',
      props: z.object({
        layout: z.enum(['stack', 'sidebar-left', 'sidebar-right']).optional(),
        gap: MockGapSchema.optional(),
        padding: MockPaddingSchema.optional(),
        children: z.array(z.any()),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockNav',
      description: 'Top navigation bar with brand, links, and trailing actions',
      props: z.object({
        brand: z.string(),
        items: z.array(z.string()).optional(),
        active: z.string().optional(),
        actionLabel: z.string().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockSidebar',
      description: 'Vertical sidebar navigation list with local active selection',
      props: z.object({
        title: z.string().optional(),
        items: z.array(z.string()),
        active: z.string().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockSection',
      description: 'Titled content section with optional subtitle and spacing',
      props: z.object({
        title: z.string().optional(),
        subtitle: z.string().optional(),
        gap: MockGapSchema.optional(),
        padding: MockPaddingSchema.optional(),
        children: z.array(z.any()),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockGrid',
      description: 'Responsive multi-column grid inside a mock screen',
      props: z.object({
        columns: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
        gap: MockGapSchema.optional(),
        children: z.array(z.any()),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockCard',
      description: 'Neutral surface card with optional title, subtitle, variant, and children',
      props: z.object({
        title: z.string().optional(),
        subtitle: z.string().optional(),
        variant: z.enum(['elevated', 'outlined', 'subtle']).optional(),
        padding: MockPaddingSchema.optional(),
        children: z.array(z.any()).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockTabs',
      description: 'Local-state tabbed panel switcher inside a mock preview',
      props: z.object({
        items: z.array(z.object({ label: z.string(), content: z.string() })),
        defaultIndex: z.number().optional(),
        variant: z.enum(['underline', 'pill']).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockStat',
      description: 'Single KPI metric block with optional delta and tone',
      props: z.object({
        label: z.string(),
        value: z.string(),
        delta: z.string().optional(),
        tone: MockToneSchema.optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockTable',
      description: 'Neutral data table inside a mock preview',
      props: z.object({
        columns: z.array(z.string()),
        rows: z.array(z.array(z.string())),
        striped: z.boolean().optional(),
        compact: z.boolean().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockList',
      description: 'Vertical list of items with optional secondary text and badge',
      props: z.object({
        items: z.array(
          z.object({
            title: z.string(),
            subtitle: z.string().optional(),
            badge: z.string().optional(),
            tone: MockToneSchema.optional(),
          }),
        ),
        divided: z.boolean().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockBadge',
      description: 'Compact status or category badge inside a mock preview',
      props: z.object({
        label: z.string(),
        tone: MockToneSchema.optional(),
        variant: z.enum(['soft', 'solid', 'outline']).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockForm',
      description: 'Local-only preview form container (never submits to engine)',
      props: z.object({
        title: z.string().optional(),
        submitLabel: z.string().optional(),
        children: z.array(z.any()),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockInput',
      description: 'Local-state text input field inside a mock preview',
      props: z.object({
        label: z.string(),
        placeholder: z.string().optional(),
        value: z.string().optional(),
        type: z.enum(['text', 'email', 'password', 'search', 'number']).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockSelect',
      description: 'Local-state select dropdown inside a mock preview',
      props: z.object({
        label: z.string(),
        options: z.array(z.string()),
        value: z.string().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockToggle',
      description: 'Local-state boolean switch inside a mock preview',
      props: z.object({
        label: z.string(),
        description: z.string().optional(),
        checked: z.boolean().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MockButton',
      description: 'Local-only preview button with transient feedback (never triggers chat turns)',
      props: z.object({
        label: z.string(),
        variant: z.enum(['primary', 'secondary', 'ghost', 'danger']).optional(),
        size: MockSizeSchema.optional(),
        weight: z.enum(['normal', 'medium', 'semibold']).optional(),
        fullWidth: z.boolean().optional(),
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

/** Frozen JSON Schema for the neutral `Mock*` app-preview library. */
export const MOCK_OPENUI_JSON_SCHEMA: LibraryJSONSchema = deepFreeze(
  MOCK_OPENUI_LIBRARY.toJSONSchema(),
);

const EXTENDED_CHART_JSON_SCHEMA: LibraryJSONSchema = EXTENDED_CHART_LIBRARY.toJSONSchema();

/** Combined JSON Schema (standard GenUI + chart aliases + on-demand `Mock*`) for stream validation. */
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
  'When building an isolated app preview/mockup, wrap it in `MockCanvas(title, mode, accent, canvas, surface, radius, font, density, viewport, children)` and compose ONLY neutral `Mock*` primitives inside:',
  MOCK_SIGNATURES,
  'Rules: All `Mock*` controls are local-preview-only (never submit chat turns). Use safe hex/rgb/hsl colors for `accent`/`canvas`/`surface`. Never mix Usagii timeline macros inside `MockCanvas`.',
  '</genui_mock_catalog>',
].join('\n');

const SLASH_MOCK_RE = /(?:^|\s)\/mock(?:\s|$)/i;
const TEST_MOCK_FALSE_POSITIVE_RE =
  /\b(?:mock\.module|vi\.mock|jest\.mock|bun:test|unit\s+test|mock\s+(?:server|api|data|function|fn|response|http|fetch|service|store|db|database|implementation|object|class|handler))\b/i;
const UI_MOCK_INTENT_RE =
  /\b(?:ui\s+mock(?:up)?|app\s+mock(?:up)?|mock(?:up)?\s+(?:of|for)\s+(?:a|an|the|my|our)?\s*(?:app|ui|screen|page|dashboard|form|settings|modal|landing|sidebar|nav|checkout|profile|pricing|login|signup|onboarding)|wireframe|interactive\s+(?:ui\s+)?(?:preview|prototype|mockup)|prototype\s+(?:a|an|the|my|our)?\s*(?:app|ui|screen|page|dashboard|interface)|mock\s+up\s+(?:a|an|the|my|our)?\s*(?:app|ui|screen|page|dashboard|interface))\b/i;
const EXISTING_MOCK_SOURCE_RE = /\bMock(?:Canvas|Screen)\s*\(/;

/**
 * Determines whether the on-demand `Mock*` catalog should be injected into the dynamic turn tail.
 * Returns true for `/mock`, editing an existing `MockCanvas`/`MockScreen` block, or explicit
 * UI/app mockup/wireframe requests — while rejecting unit-test mocking prompts.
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

/** Returns the deterministic, frozen dynamic-tail catalog snippet for `Mock*` app previews. */
export function compileMockCatalogTail(): string {
  return MOCK_CATALOG_TAIL;
}
