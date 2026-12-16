import type { JsonPatchOp } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { Dialog, Input } from '../../../components/primitives';
import {
  GenUiArchitectureStack,
  GenUiChart,
  type GenUiChartKind,
  GenUiChoice,
  GenUiCodeSnippet,
  GenUiDiagram,
  GenUiForm,
  GenUiInfoCardGrid,
  GenUiKeyValueCard,
  GenUiMetricBars,
  GenUiMultiChoice,
  GenUiOpenUiHostContext,
  type GenUiOpenUiHostContextValue,
  GenUiPagedPrompt,
  GenUiSecretInput,
  GenUiSkeleton,
  GenUiStatRow,
  GenUiStatusCards,
  GenUiSteps,
  GenUiStyleScope,
  GenUiTable,
  GenUiTabs,
  usagiiOpenUiLibrary,
} from '../../../features/genui';
import { Button, MediaCard, toast } from '../../../primitives';
import { OpenUiRenderer } from '../../../primitives/genui/openui-solid';
import type { ComponentDocEntry } from '../types';

// Stands in for the composer quote popover, which only the live chat host mounts.
const quote = (): void => {
  toast.info('Quote: opens the composer quote popover');
};

const CHART_PROPS = [
  {
    name: 'kind',
    type: '"bar" | "line" | "donut" | "radar"',
    description: 'Chart visualization type.',
  },
  { name: 'labels', type: 'readonly string[]', description: 'Category or axis labels.' },
  {
    name: 'series',
    type: 'readonly GenUiChartSeries[]',
    description: 'Data series ({ name, values, tone? }).',
  },
  {
    name: 'valuePrefix / valueSuffix',
    type: 'string',
    description: 'Donut only: text around each value and the total, such as "$".',
  },
  {
    name: 'totalLabel',
    type: 'string',
    defaultValue: '"Total"',
    description: 'Donut only: line under the center total.',
  },
  {
    name: 'itemsLabel',
    type: 'string',
    defaultValue: '"items"',
    description: 'Donut only: plural noun for the footer count, such as "regions".',
  },
  {
    name: 'max',
    type: 'number',
    defaultValue: 'largest value + 10%',
    description: 'Radar only: the value at the outer ring, such as 100 for a score out of 100.',
  },
  {
    name: 'scaleLabel',
    type: 'string',
    description: 'Radar only: footer text after the axis count, such as "0–100 score".',
  },
] as const;

interface ChartDemo {
  readonly kind: GenUiChartKind;
  readonly label: string;
  readonly summary: string;
  readonly title: string;
  readonly labels: readonly string[];
  readonly series: readonly {
    readonly name: string;
    readonly values: readonly number[];
    readonly tone?: 'accent' | 'info';
  }[];
  readonly caption: string;
  readonly valuePrefix?: string;
  readonly totalLabel?: string;
  readonly itemsLabel?: string;
  readonly max?: number;
  readonly scaleLabel?: string;
}

const CHART_DEMOS: readonly ChartDemo[] = [
  {
    kind: 'bar',
    label: 'Bar',
    summary: 'Grouped bars for comparing values across categories.',
    title: 'Verification Duration by Suite (s)',
    labels: ['Tokens', 'Biome', 'TSC', 'Core', 'UI'],
    series: [
      { name: 'Current', values: [0.4, 1.2, 2.8, 14, 19], tone: 'accent' },
      { name: 'Baseline', values: [0.5, 1.5, 3.6, 18, 24], tone: 'info' },
    ],
    caption: 'Lower is faster.',
  },
  {
    kind: 'line',
    label: 'Line',
    summary: 'Lines for a trend over ordered steps such as days or builds.',
    title: 'UI Test Runtime by Day (s)',
    labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    series: [
      { name: 'Current', values: [24, 22, 21, 19, 18], tone: 'accent' },
      { name: 'Baseline', values: [24, 24, 23, 24, 23], tone: 'info' },
    ],
    caption: 'Lower is faster.',
  },
  {
    kind: 'donut',
    label: 'Donut',
    summary:
      'A donut for the parts of one whole, with the total in the middle and a value and share per slice.',
    title: 'Revenue by region, 2025',
    labels: ['North America', 'EMEA', 'APAC', 'LATAM'],
    series: [{ name: 'Revenue', values: [7_420_000, 4_860_000, 2_750_000, 1_160_000] }],
    caption: 'Regional revenue breakdown',
    valuePrefix: '$',
    totalLabel: 'Total sales',
    itemsLabel: 'regions',
  },
  {
    kind: 'radar',
    label: 'Radar',
    summary:
      'A radar for comparing a few series across the same set of axes, with the lead series filled and each axis listed beside it.',
    title: 'Embedded cards vs legacy',
    labels: ['Speed', 'Contrast', 'Density', 'A11y', 'Motion', 'Bundle'],
    series: [
      { name: 'Embedded redesign', values: [88, 96, 82, 94, 90, 92], tone: 'accent' },
      { name: 'Legacy cards', values: [64, 78, 58, 70, 62, 54], tone: 'info' },
    ],
    caption: 'Embedded redesign vs legacy cards',
    max: 100,
    scaleLabel: '0–100 score',
  },
];

const CHART_GUIDELINES: Record<string, NonNullable<ComponentDocEntry['guidelines']>> = {
  bar: {
    doUse: [
      'Use bars to compare values across categories.',
      'Keep to a few series and label the axis units.',
    ],
    avoid: [
      'Using bars for a trend over time; use a line chart.',
      'More than about ten categories.',
    ],
  },
  line: {
    doUse: [
      'Use lines for a trend over ordered steps, such as days or builds.',
      'Keep to a few series so the lines stay readable.',
    ],
    avoid: ['Using lines for unordered categories.', 'Plotting a single point.'],
  },
  donut: {
    doUse: [
      'Use a donut for the parts of one whole, with the total in the middle.',
      'Keep to about six slices.',
    ],
    avoid: [
      'Using it for values that do not add up to a whole.',
      'Comparing two wholes with two donuts; use bars.',
    ],
  },
  radar: {
    doUse: [
      'Use a radar to compare a few series across the same set of axes.',
      'Keep every axis on the same scale, and set max and scaleLabel when the scores have a fixed top, such as 100.',
      'Put the series you are comparing first: it is filled, its points are marked and its value leads each row.',
      'Name the series in the caption, since the radar has no legend.',
    ],
    avoid: ['Using it for one series; use bars.', 'More than about eight axes.'],
  },
};

const chartDocs: readonly ComponentDocEntry[] = CHART_DEMOS.map((demo) => ({
  id: `genui-chart-${demo.kind}`,
  name: `GenUiChart · ${demo.label}`,
  section: 'genui',
  status: 'canonical',
  summary: `${demo.summary} Pure SVG with tokenized colors and hover tooltips.`,
  guidelines: CHART_GUIDELINES[demo.kind],
  importStatement: "import { GenUiChart } from '../features/genui';",
  sourcePath: 'packages/ui/src/features/genui/GenUiChart.tsx',
  keywords: ['genui', 'chart', demo.kind, 'svg'],
  props: CHART_PROPS,
  playground: () => (
    <GenUiChart
      onQuote={quote}
      title={demo.title}
      kind={demo.kind}
      labels={demo.labels}
      series={demo.series}
      caption={demo.caption}
      valuePrefix={demo.valuePrefix}
      totalLabel={demo.totalLabel}
      itemsLabel={demo.itemsLabel}
      max={demo.max}
      scaleLabel={demo.scaleLabel}
    />
  ),
}));

export const CHOICE_CARDS_PROGRAM = `root = Choice("Default workspace layout", [
  {id: "focused", label: "Focused Chat", desc: "Single calm canvas; inspector and terminal stay collapsed until summoned.", meta: "1 pane", tag: "Default"},
  {id: "split", label: "Chat + Diff Split", desc: "Main chat beside live git diff and file explorer in a right split pane.", meta: "2 panes", tag: "Review"},
  {id: "studio", label: "Full Studio", desc: "Chat, live WebView2 preview, and docked bottom terminal open together.", meta: "3 panes", tag: "Preview"}
], "Use layout", false, "cards")`;

const CALCULATOR_PROGRAM = [
  '$seats = 12',
  '$tokens = 20',
  '$rate = 0.75',
  '$cache = true',
  'root = Calculator("Monthly API Cost Estimator", [totals, inputs, tier, cache, bars, actions])',
  'totals = Stack([total, per, saved], "horizontal", "sm")',
  'total = Badge("Est. monthly $" + @Round($seats * $tokens * $rate * ($cache ? 0.71 : 1)), "accent")',
  'per = Badge("Per developer $" + @Round($tokens * $rate * ($cache ? 0.71 : 1), 2))',
  'saved = Badge("Cache saves $" + ($cache ? @Round($seats * $tokens * $rate * 0.29) : 0), "success")',
  'inputs = Grid([seats, tokens], 2)',
  'seats = Stepper("Active engineers", $seats, 1, 50, 1)',
  'tokens = Slider("M tokens / seat / mo ($tokens)", $tokens, 1, 40, 1, "M")',
  'tier = Segmented("Model tier ($rate)", $rate, [{label: "Flash ($0.75/M)", value: 0.75}, {label: "Balanced ($3.00/M)", value: 3}, {label: "Frontier ($10.00/M)", value: 10}])',
  'cache = Checkbox("Use the frozen prefix cache", $cache, "Cuts about 29% off cached input.")',
  'bars = Stack([uncached, cachedBar], "vertical", "sm")',
  'uncached = Progress("Uncached input & output", $cache ? 71 : 100, "$" + @Round($seats * $tokens * $rate * ($cache ? 0.71 : 1)), "warning")',
  'cachedBar = Progress("Saved by frozen prefix cache", $cache ? 29 : 0, "$" + ($cache ? @Round($seats * $tokens * $rate * 0.29) : 0), "success")',
  'actions = ActionButton("Reset", @Reset($seats, $tokens, $rate, $cache), "ghost")',
].join('\n');

/** Applies GenUI `/state/<key>` JSON Patch ops to a local state bag, as the chat block does. */
function applyStatePatches(
  prev: Record<string, unknown>,
  patches: readonly JsonPatchOp[],
): Record<string, unknown> {
  const next = { ...prev };
  for (const patch of patches) {
    if (!patch.path.startsWith('/state/')) continue;
    const key = patch.path.slice('/state/'.length);
    if (patch.op === 'add' || patch.op === 'replace') next[key] = patch.value;
    else if (patch.op === 'remove') delete next[key];
  }
  return next;
}

/** Runs a GenUI Table with its `/state` patches applied locally, as the chat block does. */
function KitTable(props: {
  readonly title?: string;
  readonly cols: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly sortable?: boolean;
  readonly pageSize?: number;
}) {
  const [state, setState] = createSignal<Record<string, unknown>>({});
  return (
    <GenUiTable
      {...props}
      blockState={state()}
      onLocalPatch={(patches) => setState((prev) => applyStatePatches(prev, patches))}
      onQuote={quote}
    />
  );
}

const SUITE_TIMINGS: readonly (readonly string[])[] = [
  ['test:core', 'Shared global (--parallel=6)', '84', '38s'],
  ['test:ui', 'Isolated DOM (--isolate)', '62', '61s'],
  ['test:integration', 'Serial isolated processes', '19', '49s'],
  ['test:engine', 'Shared global (--parallel=4)', '47', '33s'],
  ['test:shared', 'Shared global', '31', '6s'],
  ['test:desktop', 'Isolated WebView2 harness', '12', '74s'],
  ['test:adapters', 'Recorded fixtures', '28', '17s'],
  ['test:e2e', 'Serial isolated processes', '9', '122s'],
  ['test:scripts', 'Shared global', '7', '3s'],
];

export const MOCK_DASHBOARD_PROGRAM = `nav = MockNav("Lumen", ["Overview", "Projects", "Billing"], "Overview", "Invite")
stats = MockGrid(3, "md", [MockStat("Active users", "12,480", "+8.2%", "success"), MockStat("Churn", "1.9%", "-0.4%", "accent"), MockStat("MRR", "$48.2k", "+3.1%", "success")])
table = MockTable(["Project", "Owner", "Status"], [["Atlas", "Mina", "Live"], ["Beacon", "Ravi", "In review"], ["Cobalt", "Jo", "Draft"]], true, false)
recent = MockCard("Recent projects", "Updated in the last 7 days", "outlined", "md", [table])
screen = MockScreen("stack", "md", "md", [nav, stats, recent])
root = MockCanvas("Lumen dashboard", "light", "#6366f1", null, null, "md", "sans", "comfortable", "desktop", [screen])`;

export const MOCK_SETTINGS_PROGRAM = `side = MockSidebar("Settings", ["Profile", "Notifications", "Security"], "Notifications")
form = MockForm("Notifications", "Save", [MockInput("Email", "you@lumen.app", null, "email"), MockSelect("Digest", ["Daily", "Weekly", "Never"], "Weekly"), MockToggle("Push alerts", "Mentions and replies", true)])
tabs = MockTabs([{label: "Channels", content: "Email, push and in-app alerts."}, {label: "Quiet hours", content: "Pause alerts from 10 PM to 8 AM."}], 0, "pill")
main = MockSection("Notifications", "Choose how Lumen reaches you", "md", "none", [tabs, form])
screen = MockScreen("sidebar-left", "md", "md", [side, main])
root = MockCanvas("Lumen settings", "dark", "#22c55e", "#0b0f19", "#111827", "lg", "sans", "comfortable", "desktop", [screen])`;

// Gives the kit's mock previews the Quote button that a live GenUI block wires up.
const KIT_GENUI_HOST: GenUiOpenUiHostContextValue = {
  status: () => 'ready',
  submittedValue: () => undefined,
  rejectionCode: () => undefined,
  turnActive: () => true,
  blockState: () => ({}),
  makeQuoteHandler: () => quote,
};

const MockProgram = (props: { readonly program: string }) => (
  <GenUiOpenUiHostContext value={KIT_GENUI_HOST}>
    <OpenUiRenderer library={usagiiOpenUiLibrary} streamText={props.program} isStreaming={false} />
  </GenUiOpenUiHostContext>
);

const programSource = (program: string) => (
  <pre class="ura-genui-code-block m-0 font-code text-caption text-fg-secondary whitespace-pre-wrap">
    {program}
  </pre>
);

const STYLE_SCOPE_STATS = [
  { value: '1,772', label: 'Tests', delta: '+23', deltaDir: 'up' as const },
  { value: '0', label: 'Type errors' },
  { value: '4.2s', label: 'Verify', delta: '-0.6s', deltaDir: 'down' as const },
];

const mockDocs: readonly ComponentDocEntry[] = [
  {
    id: 'genui-mock-canvas',
    name: 'MockCanvas',
    section: 'genui',
    status: 'canonical',
    summary:
      'An isolated app preview the model builds from neutral Mock* parts, such as a nav, stats, a table or a settings form. Its header is the same frame as every other GenUI block: the title, a Mock badge, a Desktop / Mobile toggle and the usual Quote button. The app inside is styled only by its own mode, accent, canvas, surface, radius, font and density, so it never picks up the chat theme.',
    guidelines: {
      doUse: [
        'Use it when someone asks to see a screen or flow of their own app, rather than an answer.',
        'Set mode, accent and radius to match the app being mocked; colours are checked before they are applied.',
        'Use Quote to ask for changes: the next turn edits this mock in place instead of drawing a new one.',
      ],
      avoid: [
        'Using it for Usagii data or decisions; use the timeline widgets, which follow the chat theme.',
        'Expecting its buttons or forms to do anything: they only change the preview, and never send a message.',
      ],
    },
    importStatement: "import { MockCanvas } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/MockCanvas.tsx',
    keywords: ['genui', 'mock', 'preview', 'app', 'canvas', 'viewport', 'openui'],
    props: [
      {
        name: 'title',
        type: 'string',
        defaultValue: '"App Preview"',
        description: 'Header title.',
      },
      {
        name: 'mode',
        type: '"light" | "dark"',
        defaultValue: '"light"',
        description: 'Colour mode of the app inside.',
      },
      {
        name: 'accent / canvas / surface',
        type: 'string',
        description:
          'CSS colours for the mock only; anything that is not a plain colour is dropped.',
      },
      {
        name: 'radius',
        type: '"none" | "sm" | "md" | "lg" | "full"',
        defaultValue: '"md"',
        description: 'Corner rounding of the mock parts.',
      },
      {
        name: 'font / density',
        type: '"sans" | "serif" | "mono" / "compact" | "comfortable" | "spacious"',
        description: 'Type family and spacing of the mock.',
      },
      {
        name: 'viewport',
        type: '"desktop" | "mobile"',
        defaultValue: '"desktop"',
        description: 'Starting width; the header toggle switches between the two.',
      },
      {
        name: 'onQuote',
        type: '(anchorEl: HTMLButtonElement) => void',
        description:
          'Shows the standard Quote button, which quotes the mock into the composer for an edit.',
      },
    ],
    playground: () => <MockProgram program={MOCK_DASHBOARD_PROGRAM} />,
    examples: [
      {
        title: 'Dark settings screen with a sidebar',
        render: () => <MockProgram program={MOCK_SETTINGS_PROGRAM} />,
      },
      {
        title: 'OpenUI Lang source (dashboard)',
        render: () => programSource(MOCK_DASHBOARD_PROGRAM),
      },
    ],
  },
  {
    id: 'genui-mock-parts',
    name: 'Mock* parts',
    section: 'genui',
    status: 'canonical',
    summary:
      '16 neutral parts that only render inside MockCanvas: MockScreen, MockNav, MockSidebar, MockSection, MockGrid, MockCard, MockTabs, MockStat, MockTable, MockList, MockBadge, MockForm, MockInput, MockSelect, MockToggle and MockButton. Tabs, nav links, toggles and buttons keep their own preview state.',
    guidelines: {
      doUse: [
        'Start with a MockScreen, using the sidebar-left or sidebar-right layout for an app with side navigation.',
        'Build sections from MockCard, MockGrid and MockSection, and fill them with stats, tables, lists and forms.',
      ],
      avoid: [
        'Using a Mock* part outside MockCanvas.',
        'Wiring a mock part to a real action; a click only changes the preview.',
      ],
    },
    importStatement: "import { MOCK_OPENUI_COMPONENTS } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/mock-primitives.tsx',
    keywords: ['genui', 'mock', 'nav', 'sidebar', 'table', 'form', 'stat', 'openui'],
    props: [
      {
        name: 'MockScreen(layout, gap, padding, children)',
        type: 'MockScreen',
        description: 'Top-level screen: stack, sidebar-left or sidebar-right.',
      },
      {
        name: 'MockNav(brand, items, active, actionLabel)',
        type: 'MockNav',
        description: 'Top bar with a brand, links and an optional button.',
      },
      {
        name: 'MockSidebar(title, items, active)',
        type: 'MockSidebar',
        description: 'Side navigation list.',
      },
      {
        name: 'MockSection / MockCard / MockGrid',
        type: 'Layout',
        description: 'Titled groups, cards and 1 to 4 column grids.',
      },
      {
        name: 'MockStat / MockTable / MockList / MockBadge / MockTabs',
        type: 'Content',
        description: 'Read-outs, rows, lists, pills and tabs.',
      },
      {
        name: 'MockForm / MockInput / MockSelect / MockToggle / MockButton',
        type: 'Controls',
        description: 'Form parts that keep their values in the preview.',
      },
    ],
    playground: () => programSource(MOCK_SETTINGS_PROGRAM),
  },
  {
    id: 'genui-style-scope',
    name: 'GenUiStyleScope · timeline styling',
    section: 'genui',
    status: 'canonical',
    summary:
      'Optional per-widget styling for timeline GenUI blocks: accent, tone, variant (default, subtle, elevated, outline), density (compact, comfortable, spacious), striped and bordered. It only changes the widget it wraps and falls back to the chat theme for anything left out.',
    guidelines: {
      doUse: [
        'Use a variant or density when a widget needs to sit quieter or tighter in a long answer.',
        'Use tone or a custom accent to tie a widget to a status, such as warning for a risk.',
      ],
      avoid: [
        'Restyling every widget in a turn; the defaults already match the chat.',
        "Using it to mock someone else's app; use MockCanvas.",
      ],
    },
    importStatement: "import { GenUiStyleScope } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/timeline-style.tsx',
    keywords: ['genui', 'style', 'variant', 'density', 'accent', 'tone', 'timeline'],
    props: [
      {
        name: 'accent',
        type: 'string',
        description: 'CSS colour for this widget; checked before it is applied.',
      },
      {
        name: 'tone',
        type: '"neutral" | "accent" | "info" | "success" | "warning" | "error"',
        description: 'Status colour for this widget.',
      },
      {
        name: 'variant',
        type: '"default" | "subtle" | "elevated" | "outline"',
        description: 'Surface treatment.',
      },
      {
        name: 'density',
        type: '"compact" | "comfortable" | "spacious"',
        description: 'Spacing inside the widget.',
      },
      {
        name: 'striped / bordered',
        type: 'boolean',
        description: 'Table stripes and an outer border.',
      },
    ],
    playground: () => (
      <div class="flex flex-col gap-3">
        <GenUiStyleScope variant="subtle" density="compact">
          <GenUiStatRow items={STYLE_SCOPE_STATS} />
        </GenUiStyleScope>
        <GenUiStyleScope variant="outline" tone="warning">
          <GenUiStatRow items={STYLE_SCOPE_STATS} />
        </GenUiStyleScope>
        <GenUiStyleScope variant="elevated" density="spacious" accent="#8b5cf6">
          <GenUiStatRow items={STYLE_SCOPE_STATS} />
        </GenUiStyleScope>
      </div>
    ),
  },
];

export const genuiDocs: readonly ComponentDocEntry[] = [
  {
    id: 'genui-choice',
    name: 'GenUiChoice',
    section: 'genui',
    status: 'canonical',
    summary:
      'Interactive single- or multi-choice prompt rendered inline by the agent (supersedes legacy InlineQuestionCard), with optional free-text custom answer and attachments.',
    guidelines: {
      doUse: [
        'Use it when the agent needs one answer before it can go on.',
        'Offer a custom answer when the options may not cover every case.',
      ],
      avoid: [
        'More than about six options; split the question or use a paged prompt.',
        'Asking several unrelated questions in one block; use GenUiPagedPrompt.',
      ],
    },
    importStatement: "import { GenUiChoice } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiChoice.tsx',
    keywords: ['genui', 'choice', 'question', 'prompt', 'radio', 'options'],
    props: [
      { name: 'question', type: 'string', description: 'Prompt heading shown above the choices.' },
      {
        name: 'options',
        type: 'readonly GenUiChoiceOption[]',
        description: 'Selectable options ({ id, label, desc? }).',
      },
      {
        name: 'multiple',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Allows several picks by rendering GenUiMultiChoice.',
      },
      {
        name: 'layout',
        type: "'list' | 'cards'",
        defaultValue: "'list'",
        description: 'Radio rows, or tactile cards (see the Choice card grid page).',
      },
      {
        name: 'allowCustomAnswer',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Shows an inline custom reply input.',
      },
      {
        name: 'status / onSubmit',
        type: 'GenUiBlockStatus / fn',
        description: 'Active vs submitted state and response callback.',
      },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiChoice
            onQuote={quote}
            question="Which surface grammar should floating overlays use?"
            allowCustomAnswer
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            options={[
              {
                id: 'floating',
                label: '14px Frosted Floating',
                desc: 'GlassPopover with blur(24px) & WebView2 cutouts',
              },
              {
                id: 'panel',
                label: '16px Borderless Tonal',
                desc: 'SectionCard & inspector card surface',
              },
              { id: 'row', label: '8px Compact Row', desc: 'Tooltips & stacked list items' },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiChoice');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset choice
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-choice-cards',
    name: 'Choice card grid (layout: cards)',
    section: 'genui',
    status: 'canonical',
    summary:
      'Choice rendered as tactile card buttons: a title with a radio circle, a description that wraps, and a footer with meta text and a tag. The picked card takes an accent border; Add note, Dismiss and the submit pill sit underneath.',
    importStatement: "import { GenUiChoice } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiChoiceCards.tsx',
    keywords: ['genui', 'choice', 'cards', 'card grid', 'layout', 'tactile', 'radio'],
    guidelines: {
      doUse: [
        'Use cards for two to four options that each need a sentence and a short fact, such as layouts or plans.',
        'Keep meta to a count or size and tag to one word, so the footer stays on one line.',
      ],
      avoid: ['Cards for long option lists; radio rows scan faster past four options.'],
    },
    props: [
      {
        name: "layout: 'cards'",
        type: 'Choice prop',
        description: 'Switches Choice to the card grid.',
      },
      { name: 'opts[].desc', type: 'string', description: 'Description; wraps to three lines.' },
      {
        name: 'opts[].meta',
        type: 'string',
        description: 'Optional footer text on the left, such as 2 panes.',
      },
      {
        name: 'opts[].tag',
        type: 'string',
        description: 'Optional mono footer tag on the right, such as Default.',
      },
      {
        name: 'submitLabel',
        type: 'string',
        description: 'Primary pill text, such as Use layout.',
      },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiChoice
            onQuote={quote}
            question="Default workspace layout"
            layout="cards"
            submitLabel="Use layout"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            options={[
              {
                id: 'focused',
                label: 'Focused Chat',
                desc: 'Single calm canvas; inspector and terminal stay collapsed until summoned.',
                meta: '1 pane',
                tag: 'Default',
              },
              {
                id: 'split',
                label: 'Chat + Diff Split',
                desc: 'Main chat beside live git diff and file explorer in a right split pane.',
                meta: '2 panes',
                tag: 'Review',
              },
              {
                id: 'studio',
                label: 'Full Studio',
                desc: 'Chat, live WebView2 preview, and docked bottom terminal open together.',
                meta: '3 panes',
                tag: 'Preview',
              },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted card Choice');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset choice
              </Button>
            </div>
          )}
        </div>
      );
    },
    examples: [
      {
        title: 'OpenUI Lang source',
        description: 'What the agent writes for the playground above.',
        render: () => (
          <pre class="ura-genui-code-block m-0 font-code text-caption text-fg-secondary whitespace-pre-wrap">
            {CHOICE_CARDS_PROGRAM}
          </pre>
        ),
      },
    ],
  },
  {
    id: 'genui-multi-choice',
    name: 'GenUiMultiChoice',
    section: 'genui',
    status: 'canonical',
    summary:
      'Multi-select question for picking several options at once: CheckboxRowList rows (title, description, trailing check) that fill amber when picked, a live selected count, and a count on the primary pill. Choice with multiple renders it.',
    guidelines: {
      doUse: [
        'Use it when several options can apply, such as features to include.',
        "Keep each option's description to one line.",
      ],
      avoid: [
        'Using it when only one answer makes sense; use GenUiChoice.',
        'Long option lists without grouping.',
      ],
    },
    importStatement: "import { GenUiMultiChoice } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiMultiChoice.tsx',
    keywords: ['genui', 'multi', 'multiple choice', 'multi-select', 'checkbox', 'question'],
    props: [
      { name: 'question', type: 'string', description: 'Prompt heading shown above the rows.' },
      {
        name: 'options',
        type: 'readonly GenUiChoiceOption[]',
        description: 'Selectable options ({ id, label, desc? }).',
      },
      {
        name: 'submitLabel',
        type: 'string',
        defaultValue: '"Submit"',
        description: 'Primary pill text; the pick count is appended, e.g. Continue (2).',
      },
      {
        name: 'allowCustomAnswer',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Adds an Other… row with a free-text answer and attachments.',
      },
      {
        name: 'status / onSubmit',
        type: 'GenUiBlockStatus / fn',
        description: 'Lifecycle and callback; submits { choiceIds, customAnswer?, note? }.',
      },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiMultiChoice
            onQuote={quote}
            question="Select pre-PR verification gates"
            submitLabel="Continue"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            options={[
              {
                id: 'tokens',
                label: 'UI token & motion guardrails',
                desc: 'Runs check:ui-tokens and check:motion-boundaries (< 2s).',
              },
              {
                id: 'oxlint',
                label: 'Oxlint type-aware + @shadcn/lint',
                desc: 'Enforces SolidJS reactivity and per-primitive restyle contracts.',
              },
              {
                id: 'integration',
                label: 'Full integration test suite',
                desc: 'Spawns real git, ConPTY, and SQLite worker processes (~50s).',
              },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiMultiChoice');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset choice
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-form',
    name: 'GenUiForm',
    section: 'genui',
    status: 'canonical',
    summary:
      'Dynamic multi-field form block built only from Input, Textarea, Checkbox, SegmentedControl, RangeSlider, NumberStepper, DatePicker and ColorPicker. Legacy select and boolean fields render as a SegmentedControl and a Checkbox.',
    guidelines: {
      doUse: [
        'Use it when the agent needs a few related values at once, such as a name and a date.',
        'Give each field a clear label and a sensible default.',
      ],
      avoid: [
        'Building long forms. Put choice, multi-choice and text questions on GenUiPagedPrompt pages; split dates, colours and numbers over several smaller GenUiForm blocks.',
        'Asking for secrets in it; use GenUiSecretInput.',
      ],
    },
    importStatement: "import { GenUiForm } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiForm.tsx',
    keywords: ['genui', 'form', 'fields', 'input', 'date', 'color', 'stepper'],
    props: [
      { name: 'title', type: 'string', description: 'Form card title.' },
      {
        name: 'fields',
        type: 'readonly GenUiFormField[]',
        description:
          'Typed field descriptors: text, number, textarea, checkbox, segmented, range, stepper, date, color.',
      },
      {
        name: 'status / onSubmit',
        type: 'GenUiBlockStatus / fn',
        description: 'Submission lifecycle and callback.',
      },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiForm
            onQuote={quote}
            title="Configure Release Build"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            fields={[
              {
                name: 'version',
                label: 'Target Version',
                type: 'text',
                def: '0.12.0',
                placeholder: 'x.y.z',
              },
              {
                name: 'channel',
                label: 'Channel',
                type: 'segmented',
                opts: ['stable', 'beta', 'canary'],
                def: 'beta',
              },
              {
                name: 'workers',
                label: 'Parallel Workers',
                type: 'stepper',
                min: 1,
                max: 12,
                def: 6,
                unit: 'workers',
              },
              { name: 'releaseDate', label: 'Release Date', type: 'date', def: '2026-12-15' },
              { name: 'accent', label: 'Brand Accent', type: 'color', def: '#e5a31a' },
              { name: 'sign', label: 'Sign installer', type: 'checkbox', def: true },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiForm');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset form
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-paged-prompt',
    name: 'GenUiPagedPrompt',
    section: 'genui',
    status: 'canonical',
    summary:
      'Multi-step wizard prompt walking the user through sequential choice, multi-choice, and text questions inside one compact card. Multi-choice pages use the same CheckboxRowList rows as GenUiMultiChoice.',
    guidelines: {
      doUse: [
        'Use it for a short sequence of questions that depend on each other.',
        'Keep each page to one question.',
      ],
      avoid: ['Using it for a single question.', 'More than about five pages.'],
    },
    importStatement: "import { GenUiPagedPrompt } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiPagedPrompt.tsx',
    keywords: ['genui', 'wizard', 'paged', 'steps', 'prompt'],
    props: [
      { name: 'title', type: 'string', description: 'Wizard heading.' },
      {
        name: 'pages',
        type: 'readonly GenUiPagedPromptPage[]',
        description: 'Ordered prompt steps (choice | multi-choice | text).',
      },
      {
        name: 'status / onSubmit',
        type: 'GenUiBlockStatus / fn',
        description: 'Submission lifecycle and callback.',
      },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiPagedPrompt
            onQuote={quote}
            title="New Subagent Wizard"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            pages={[
              {
                id: 'role',
                question: 'What role should this worker take?',
                kind: 'choice',
                opts: [
                  {
                    id: 'explore',
                    label: 'Explore (read-only)',
                    desc: 'Maps code and reports findings without editing files',
                  },
                  {
                    id: 'implementer',
                    label: 'Implementer',
                    desc: 'Edits files and runs the changed tests',
                  },
                  {
                    id: 'reviewer',
                    label: 'Reviewer',
                    desc: 'Checks finished work against the spec and the plan',
                  },
                ],
              },
              {
                id: 'tools',
                question: 'Which capabilities should be enabled?',
                kind: 'multi-choice',
                opts: [
                  { id: 'read', label: 'Read files', desc: 'Inspect source under packages/ui' },
                  { id: 'tests', label: 'Run tests', desc: 'Runs changed UI specs only' },
                  { id: 'diff', label: 'Git diff', desc: 'Reads uncommitted hunks' },
                ],
              },
              {
                id: 'notes',
                question: 'Any extra instructions?',
                kind: 'text',
                placeholder: 'e.g. Never modify migrations',
              },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiPagedPrompt');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset wizard
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-secret-input',
    name: 'GenUiSecretInput',
    section: 'genui',
    status: 'canonical',
    summary:
      'Masked ephemeral secret input block for API keys and tokens — never echoed back to the chat transcript.',
    guidelines: {
      doUse: [
        'Use it for API keys and tokens the agent needs.',
        'Say what the secret is for and where it is stored.',
      ],
      avoid: [
        "Asking for passwords to other people's accounts.",
        'Echoing the value back in chat or a later block.',
      ],
    },
    importStatement: "import { GenUiSecretInput } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiSecretInput.tsx',
    keywords: ['genui', 'secret', 'password', 'token', 'api key'],
    props: [
      {
        name: 'title / description',
        type: 'string',
        description: 'Prompt heading and explanation.',
      },
      { name: 'envVar', type: 'string', description: 'Optional target environment variable name.' },
      {
        name: 'placeholder',
        type: 'string',
        description:
          'Hint in the masked field (e.g. "sk_test_…"). The field opens the native prompt; the secret never enters the WebView.',
      },
      {
        name: 'status / onSubmit',
        type: 'GenUiBlockStatus / fn',
        description: 'Submission lifecycle and callback.',
      },
      {
        name: 'requestSecret',
        type: '() => Promise<string | null>',
        description:
          'Opens secret entry and returns a one-shot reference. Defaults to the native prompt; the kit passes a stand-in.',
      },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      // Kit-only stand-in for the app's native masked prompt: the typed value is thrown away and
      // only a fake one-shot reference comes back, as the real prompt does.
      const [promptOpen, setPromptOpen] = createSignal(false);
      const [draft, setDraft] = createSignal('');
      let settlePrompt: ((ref: string | null) => void) | undefined;
      const closePrompt = (ref: string | null): void => {
        setDraft('');
        setPromptOpen(false);
        settlePrompt?.(ref);
        settlePrompt = undefined;
      };
      const requestSecret = (): Promise<string | null> =>
        new Promise((resolve) => {
          settlePrompt = resolve;
          setPromptOpen(true);
        });
      return (
        <div class="flex flex-col gap-3">
          <GenUiSecretInput
            onQuote={quote}
            title="Staging Stripe API Key"
            envVar="STRIPE_SECRET_KEY"
            placeholder="sk_test_…"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            requestSecret={requestSecret}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Secret submitted (redacted)');
            }}
          />
          <Dialog
            open={promptOpen()}
            title="Usagii — Provide secret for this chat interaction"
            description="Kit stand-in for the app's native prompt, which is Windows' own credential window with its own eye button. What you type here is discarded."
            onClose={() => closePrompt(null)}
            actions={
              <>
                <Button size="xs" variant="secondary" onClick={() => closePrompt(null)}>
                  Cancel
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={draft().trim().length === 0}
                  onClick={() => closePrompt('genui:0000000000000000kitdemo000000000')}
                >
                  OK
                </Button>
              </>
            }
          >
            <Input
              label="Secret"
              type="password"
              revealable
              autocomplete="off"
              placeholder="sk_test_…"
              value={draft()}
              onInput={setDraft}
            />
          </Dialog>
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset secret input
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  ...chartDocs,
  ...mockDocs,
  {
    id: 'genui-metric-bars',
    name: 'GenUiMetricBars',
    section: 'genui',
    status: 'canonical',
    summary: 'Proportional horizontal metric bars with a value readout and semantic tone per row.',
    guidelines: {
      doUse: [
        'Use it for a short list of figures with a share or level each.',
        'Pick tones from the meaning of the figure.',
      ],
      avoid: ['Using it for trends over time; use a line chart.', 'Long lists; use a table.'],
    },
    importStatement: "import { GenUiMetricBars } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiMetricBars.tsx',
    keywords: ['genui', 'metrics', 'bars', 'share', 'percent'],
    props: [
      {
        name: 'items',
        type: 'readonly GenUiMetricBarItem[]',
        description: '{ label, value, display?, tone? }.',
      },
    ],
    playground: () => (
      <GenUiMetricBars
        onQuote={quote}
        title="Bundle Share by Layer"
        items={[
          { label: 'Primitives', value: 82, display: '82%', tone: 'accent' },
          { label: 'Features', value: 58, display: '58%', tone: 'info' },
          { label: 'Legacy', value: 14, display: '14%', tone: 'warning' },
        ]}
      />
    ),
  },
  {
    id: 'genui-stat-row',
    name: 'GenUiStatRow',
    section: 'genui',
    status: 'canonical',
    summary: 'KPI stat strip with directional delta indicators.',
    guidelines: {
      doUse: [
        'Use it for three to five headline figures with their change.',
        'Say what period the change covers.',
      ],
      avoid: ['Putting more than about five stats in a row.', 'Stats with no context or unit.'],
    },
    importStatement: "import { GenUiStatRow } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiStatRow.tsx',
    keywords: ['genui', 'kpi', 'stats', 'delta'],
    props: [
      {
        name: 'items',
        type: 'readonly GenUiStatItem[]',
        description: '{ value, label, delta?, deltaDir? }.',
      },
    ],
    playground: () => (
      <GenUiStatRow
        onQuote={quote}
        title="Component Kit Health"
        items={[
          { value: '70+', label: 'Doc Pages', delta: '+18', deltaDir: 'up' },
          { value: '0', label: 'Radius Drift', delta: 'resolved', deltaDir: 'up' },
          { value: '68', label: 'Color Tokens', delta: 'WCAG AA', deltaDir: 'flat' },
        ]}
      />
    ),
  },
  {
    id: 'genui-table',
    name: 'GenUiTable (Table)',
    section: 'genui',
    status: 'canonical',
    summary:
      'Structured data table for GenUI only. Sorting is optional: with sortable on, headers cycle asc → desc → unsorted and a Sortable badge shows; off, headers stay plain text. pageSize adds a pager.',
    importStatement: "import { GenUiTable } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiTable.tsx',
    keywords: ['genui', 'table', 'datatable', 'sortable', 'pagination', 'rows', 'columns'],
    guidelines: {
      doUse: [
        'Turn sortable on when people compare rows by a figure, such as durations or counts.',
        'Set pageSize once a table runs past about eight rows.',
        'Put the row name in the first column: it reads in mono and stays primary.',
      ],
      avoid: ['Sorting a reference table whose row order carries meaning, such as token scales.'],
    },
    props: [
      { name: 'title', type: 'string', description: 'Heading; the Sortable badge sits beside it.' },
      { name: 'cols', type: 'readonly string[]', description: 'Header column titles.' },
      {
        name: 'rows',
        type: 'readonly (readonly string[])[]',
        description: 'Cell rows. Cells may hold :badge[text|tone] markup.',
      },
      {
        name: 'sortable',
        type: 'boolean',
        defaultValue: 'false',
        description:
          'Optional. Header buttons cycle asc → desc → unsorted; sort state is kept in /state.',
      },
      {
        name: 'pageSize',
        type: 'number',
        description: 'Optional. Rows per page; the pager shows once rows exceed it.',
      },
    ],
    playground: () => (
      <KitTable
        title="Test Suite Timings"
        sortable
        pageSize={3}
        cols={['Suite', 'Isolation', 'Files', 'Duration']}
        rows={SUITE_TIMINGS}
      />
    ),
    examples: [
      {
        title: 'Static (sortable: false)',
        description: 'Headers stay plain text with no sort affordance.',
        render: () => (
          <KitTable
            cols={['Radius Token', 'Value', 'Used For']}
            rows={[
              ['--ura-radius-pill', '9999px', 'Buttons, badges, switches, segmented tracks'],
              ['--ura-radius-row', '8px', 'Radio rows, menu items, stacked list rows'],
              ['--ura-radius-control', '12px', 'Inputs, selects, diagram viewports, OpenUI cards'],
            ]}
          />
        ),
      },
      {
        title: 'Inline badges in cells',
        render: () => (
          <KitTable
            sortable
            cols={['Primitive', 'Layer', 'Status']}
            rows={[
              ['PaneTabBar', 'primitives/tabs', ':badge[canonical|success]'],
              ['ModalShell', 'primitives/modal', ':badge[canonical|success]'],
              ['Dialog', 'components/primitives', ':badge[legacy|warning]'],
            ]}
          />
        ),
      },
    ],
  },
  {
    id: 'genui-calculator',
    name: 'Calculator (live $variables)',
    section: 'genui',
    status: 'canonical',
    summary:
      'Live calculator frame for estimators and what-ifs. Its controls bind to $variables, and its Badge and Progress read-outs recompute on every change with no LLM round-trip. It renders only Input, TextArea, Checkbox, Segmented, Slider (RangeSlider), Stepper, DatePicker, ColorPicker, Badge, Progress, ActionButton and Tabs, laid out with Stack or Grid; any other component inside it is dropped.',
    importStatement:
      "import { usagiiOpenUiLibrary } from '../features/genui'; // OpenUI Lang: Calculator(...)",
    sourcePath: 'packages/ui/src/features/genui/openui-library.tsx',
    keywords: [
      'genui',
      'calculator',
      'estimator',
      'live',
      'reactive',
      'variables',
      'slider',
      'openui',
    ],
    guidelines: {
      doUse: [
        'Declare each input as a $variable with a sensible default, then bind it to a Slider, Stepper, Segmented, Checkbox, Input, TextArea, DatePicker or ColorPicker.',
        'Show results with Badge (a figure in a pill) and Progress (a share of a total, 0 to 100).',
        'Compute every figure from the $variables in place, with @Round for money and percentages.',
        'Lay paired sliders out with Grid([...], 2); children sit flush, and only the frame shows Quote.',
      ],
      avoid: [
        'Hard-coding a figure that depends on an input: it stops updating when the input moves.',
        'StatRow, MetricBars, Toggle, Chart or cards inside a Calculator: they are not drawn there.',
      ],
    },
    props: [
      { name: 'title', type: 'string', description: 'Heading of the frame.' },
      {
        name: 'children',
        type: 'Element[]',
        description:
          'Allowed controls and read-outs sharing $variables, optionally in Stack or Grid.',
      },
      {
        name: 'badge',
        type: 'string',
        defaultValue: '"Live"',
        description: 'Badge text beside the title.',
      },
      {
        name: 'Segmented(label, $var, options)',
        type: '{ label, value: number | string }[]',
        description: 'Picker whose selected option value is written to the $variable.',
      },
      {
        name: 'Stepper(label, $var, min, max, step?, unit?)',
        type: 'NumberStepper',
        description: 'Minus and plus buttons that write a number to the $variable.',
      },
      {
        name: 'Checkbox(label, $var, description?)',
        type: 'Checkbox',
        description: 'Writes true or false to the $variable. Toggle is a legacy alias.',
      },
      {
        name: 'Input / TextArea(label, $var, placeholder?)',
        type: 'Input / Textarea',
        description:
          'Writes the typed text to the $variable. Stops at 16,000 characters, with a counter from 12,000.',
      },
      {
        name: 'DatePicker / ColorPicker(label, $var)',
        type: 'DatePicker / ColorPicker',
        description: 'Writes an ISO date or a hex colour to the $variable.',
      },
      {
        name: 'Badge(text, tone?)',
        type: 'Badge',
        description: 'Read-out pill; text may be an expression over $variables.',
      },
      {
        name: 'Progress(label, value, display?, tone?)',
        type: 'ProgressBar',
        description: 'Read-out bar for a 0 to 100 share, with its label and display text.',
      },
    ],
    playground: () => (
      <OpenUiRenderer
        library={usagiiOpenUiLibrary}
        streamText={CALCULATOR_PROGRAM}
        isStreaming={false}
      />
    ),
    examples: [
      {
        title: 'OpenUI Lang source',
        render: () => (
          <pre class="ura-genui-code-block m-0 font-code text-caption text-fg-secondary whitespace-pre-wrap">
            {CALCULATOR_PROGRAM}
          </pre>
        ),
      },
    ],
  },
  {
    id: 'genui-diagram',
    name: 'GenUiDiagram',
    section: 'genui',
    status: 'canonical',
    summary:
      'Mermaid flowchart, sequence or ER diagram rendered synchronously by Pele, with a Visual / Source switch and copyable source.',
    guidelines: {
      doUse: [
        'Use it for flows, sequences and data models the agent explains.',
        'Keep diagrams small enough to read without scrolling.',
      ],
      avoid: [
        'Drawing layered systems with it; use GenUiArchitectureStack.',
        'Very large graphs that will not fit the timeline.',
      ],
    },
    importStatement: "import { GenUiDiagram } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiDiagram.tsx',
    keywords: ['genui', 'diagram', 'mermaid', 'pele', 'flowchart', 'pipeline'],
    props: [
      {
        name: 'kind',
        type: '"flowchart" | "sequence" | "er"',
        description: 'Diagram type, shown as the badge.',
      },
      { name: 'code', type: 'string', description: 'Mermaid source.' },
      {
        name: 'title',
        type: 'string',
        description: 'Optional heading, e.g. "GenUI Stream Pipeline".',
      },
      {
        name: 'code: <br/>',
        type: 'label syntax',
        description: 'A second line in a node label renders as a muted mono detail.',
      },
      {
        name: 'code: class X accent',
        type: 'label syntax',
        description: 'Highlights one node in the accent color.',
      },
    ],
    playground: () => (
      <GenUiDiagram
        onQuote={quote}
        kind="flowchart"
        title="GenUI Stream Pipeline"
        code={[
          'flowchart LR',
          '  A["Stream Parser<br/>```openui / ```spec"] --> B["ui_spec_patch<br/>RFC 6902 / state"]',
          '  B --> C["GenUiBlock<br/>InlineBlockHost"]',
          '  C --> D["Embedded<br/>10 widgets"]',
          '  class B accent',
        ].join('\n')}
      />
    ),
  },
  {
    id: 'genui-skeleton',
    name: 'GenUiSkeleton',
    section: 'genui',
    status: 'canonical',
    summary:
      'Calm placeholder while a GenUI block streams its first complete element: title, tier badge and three soft pulsing lines.',
    guidelines: {
      doUse: [
        'Let the host show it while a block streams its first complete element.',
        'Keep it calm: one title, a badge and three lines.',
      ],
      avoid: [
        'Showing it after the block has rendered.',
        'Using it as a general loading state outside GenUI.',
      ],
    },
    importStatement: "import { GenUiSkeleton } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiSkeleton.tsx',
    keywords: ['genui', 'skeleton', 'loading', 'streaming', 'placeholder'],
    props: [
      { name: 'tier', type: 'string', description: 'Capability tier badge, e.g. "frontier-spec".' },
    ],
    playground: () => <GenUiSkeleton tier="frontier-spec" />,
  },
  {
    id: 'genui-info-card-grid',
    name: 'GenUiInfoCardGrid',
    section: 'genui',
    status: 'canonical',
    summary:
      'GenUI-only snapshot grid: summary chips above 2–3 column tiles with a tinted icon, title, subtitle and a bold metric.',
    guidelines: {
      doUse: [
        'Use it for a snapshot of a few items, each with an icon and a bold figure.',
        'Add summary chips above when there is an overall count.',
      ],
      avoid: [
        'Using it for long lists; use a table.',
        'Cards with no figure; use GenUiStatusCards.',
      ],
    },
    importStatement: "import { GenUiInfoCardGrid } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiInfoCardGrid.tsx',
    keywords: ['genui', 'info', 'cards', 'snapshot', 'kpi', 'chips'],
    props: [
      { name: 'title / subtitle', type: 'string', description: 'Section heading and muted line.' },
      {
        name: 'chips',
        type: 'readonly string[]',
        description: 'Summary chips shown above the section (branch, counts, versions).',
      },
      {
        name: 'items',
        type: 'readonly GenUiInfoCardItem[]',
        description: '{ title, subtitle?, metric?, metricContext?, tone?, icon? }.',
      },
      {
        name: 'items[].icon',
        type: '"grid" | "clock" | "shield" | "zap" | "sparkles" | "branch" | …',
        description: 'One of 20 named icons, tinted by tone.',
      },
    ],
    playground: () => (
      <GenUiInfoCardGrid
        onQuote={quote}
        title="Release snapshot"
        subtitle="The scale and guardrails defining the v0.4 milestone."
        chips={['dev · f2e65d4', '0 oxlint errors', '111 UI tests', '4 themes']}
        items={[
          {
            title: 'Unified primitives',
            subtitle: 'Shared across Chat, Inspector & Settings',
            metric: '42 primitives',
            metricContext: 'zero classList',
            tone: 'info',
            icon: 'grid',
          },
          {
            title: 'Fast verify loop',
            subtitle: 'Changed-only Biome + isolated UI tests',
            metric: '26.4s',
            metricContext: '894 files checked',
            tone: 'warning',
            icon: 'clock',
          },
          {
            title: 'Contrast & tokens',
            subtitle: 'WCAG 2.1 AA across all built-in themes',
            metric: '100%',
            metricContext: 'zero raw literals',
            tone: 'success',
            icon: 'shield',
          },
        ]}
      />
    ),
  },
  {
    id: 'genui-status-cards',
    name: 'GenUiStatusCards',
    section: 'genui',
    status: 'canonical',
    summary: 'Status summary cards with semantic badges and bullet points.',
    guidelines: {
      doUse: [
        'Use it to summarise the state of a few things, with a tone and two or three points each.',
        'Match the badge tone to the state.',
      ],
      avoid: ['Long paragraphs in a card.', 'Using it for figures alone; use GenUiStatRow.'],
    },
    importStatement: "import { GenUiStatusCards } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiStatusCards.tsx',
    keywords: ['genui', 'status', 'cards', 'summary'],
    props: [
      {
        name: 'items',
        type: 'readonly GenUiStatusCardItem[]',
        description: '{ title, badge?, tone?, description?, bullets? }.',
      },
    ],
    playground: () => (
      <GenUiStatusCards
        onQuote={quote}
        title="Release Readiness"
        items={[
          {
            title: 'UI Primitives',
            badge: 'Ready',
            tone: 'success',
            description: 'All concentric radius and motion invariants verified.',
            bullets: ['Zero pixel shift on buttons', 'Zero-snap SectionCard collapse'],
          },
          {
            title: 'Integration Suite',
            badge: 'Pending',
            tone: 'warning',
            description: 'Deferred until UI polish pass concludes.',
          },
        ]}
      />
    ),
  },
  {
    id: 'genui-key-value-card',
    name: 'GenUiKeyValueCard',
    section: 'genui',
    status: 'canonical',
    summary: 'Structured key-value inspection card with inline badge markup.',
    guidelines: {
      doUse: [
        'Use it for the details of one thing, such as a build or a request.',
        'Put the most important keys first.',
      ],
      avoid: ['Using it for many items; use a table.', 'Values that are whole paragraphs.'],
    },
    importStatement: "import { GenUiKeyValueCard } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiKeyValueCard.tsx',
    keywords: ['genui', 'keyvalue', 'card', 'inspect'],
    props: [
      {
        name: 'items',
        type: 'readonly GenUiKeyValueItem[]',
        description: '{ k, v } pairs supporting inline :badge[...] markup.',
      },
    ],
    playground: () => (
      <GenUiKeyValueCard
        onQuote={quote}
        title="Active Branch"
        items={[
          { k: 'Branch', v: 'docs/component-library-and-radii' },
          { k: 'Target', v: 'dev :badge[PR #72|info]' },
          { k: 'Token Gate', v: ':badge[Passing|success]' },
        ]}
      />
    ),
  },
  {
    id: 'genui-steps',
    name: 'GenUiSteps',
    section: 'genui',
    status: 'canonical',
    summary: 'Ordered vertical step timeline with a badge and tone per step.',
    guidelines: {
      doUse: [
        'Use it for an ordered set of steps with their status.',
        'Write each step as something to do.',
      ],
      avoid: [
        'Using it for unordered lists.',
        "Live plans of the current turn; the composer's plan dock shows those.",
      ],
    },
    importStatement: "import { GenUiSteps } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiSteps.tsx',
    keywords: ['genui', 'steps', 'timeline'],
    props: [
      {
        name: 'items',
        type: 'readonly GenUiStepItem[]',
        description: '{ title, description?, badge?, tone? }.',
      },
    ],
    playground: () => (
      <GenUiSteps
        onQuote={quote}
        title="Release Flow"
        items={[
          {
            title: 'Topic branch → dev',
            description: 'PR against dev runs verify:ci.',
            badge: 'Done',
            tone: 'success',
          },
          {
            title: 'Version bump',
            description: 'bun run version:bump syncs all 7 manifests.',
            badge: 'Next',
            tone: 'info',
          },
          {
            title: 'Tag & Release',
            description: 'Push vX.Y.Z tag on main for NSIS build.',
            badge: 'Queued',
            tone: 'neutral',
          },
        ]}
      />
    ),
  },
  {
    id: 'genui-architecture-stack',
    name: 'GenUiArchitectureStack',
    section: 'genui',
    status: 'canonical',
    summary: 'Layered system architecture diagram of stacked horizontal bands.',
    guidelines: {
      doUse: [
        'Use it for layered systems, top to bottom.',
        'Name each layer and keep its items short.',
      ],
      avoid: ['Using it for flows; use GenUiDiagram.', 'More than about six layers.'],
    },
    importStatement: "import { GenUiArchitectureStack } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiArchitectureStack.tsx',
    keywords: ['genui', 'architecture', 'layers', 'diagram'],
    props: [
      {
        name: 'layers',
        type: 'readonly GenUiArchitectureLayer[]',
        description: 'Stacked horizontal architecture bands.',
      },
    ],
    playground: () => (
      <GenUiArchitectureStack
        onQuote={quote}
        title="UI Layer Boundaries"
        layers={[
          {
            title: 'Features',
            tone: 'accent',
            columns: [{ title: 'Chat / Git / Browser', subtitle: 'Consumers only' }],
          },
          {
            title: 'Registries',
            tone: 'info',
            columns: [{ title: '10 Typed Registries', subtitle: 'Slot contracts' }],
          },
          {
            title: 'Primitives',
            tone: 'success',
            columns: [
              {
                title: 'WorkspaceShell / PopoverPortal / Controls',
                subtitle: 'Zero feature imports',
              },
            ],
          },
        ]}
      />
    ),
  },
  {
    id: 'genui-code-snippet',
    name: 'GenUiCodeSnippet',
    section: 'genui',
    status: 'canonical',
    summary:
      'Code inside a GenUI layout: file path and language header, syntax colors, line numbers that can start mid-file, highlighted lines, a wrap toggle (on by default), Copy, and Quote.',
    guidelines: {
      doUse: [
        'Use it for code inside a GenUI layout, with the file path and highlighted lines.',
        'Start the line numbers where the snippet starts in the file.',
      ],
      avoid: [
        'Using it for code in a plain reply; a markdown fence already renders as a code block.',
        'Whole files; show the part that matters.',
      ],
    },
    importStatement: "import { GenUiCodeSnippet } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiCodeSnippet.tsx',
    keywords: ['genui', 'code', 'snippet', 'highlight', 'wrap'],
    props: [
      {
        name: 'code / language / filename',
        type: 'string',
        description: 'Code content, language badge, and header file path.',
      },
      {
        name: 'highlightLines',
        type: 'readonly number[]',
        description: 'File line numbers to highlight, counted from startLine.',
      },
      {
        name: 'startLine',
        type: 'number',
        defaultValue: '1',
        description: 'Number shown on the first line, for a snippet cut from the middle of a file.',
      },
      {
        name: 'defaultWrapped',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Whether long lines wrap at first; the header wrap button toggles it.',
      },
    ],
    playground: () => (
      <GenUiCodeSnippet
        onQuote={quote}
        filename="packages/ui/src/primitives/inline-block/EmbeddedSection.tsx"
        language="tsx"
        startLine={12}
        highlightLines={[13]}
        code={[
          'export function EmbeddedSection(props: EmbeddedSectionProps) {',
          '  const isNested = useContext(EmbeddedSectionContext);',
          '  return (',
          "    <section class={cn('ura-embedded', props.class)} data-nested={isNested ? 'true' : undefined}>",
          '      {props.children}',
          '    </section>',
          '  );',
          '}',
        ].join('\n')}
      />
    ),
  },
  {
    id: 'genui-tabs',
    name: 'GenUiTabs',
    section: 'genui',
    status: 'canonical',
    summary: 'Stateful inline tabs that keep the active tab in the block state.',
    guidelines: {
      doUse: [
        'Use tabs to put a few related views of the same subject in one block.',
        'Keep tab labels to one or two words.',
      ],
      avoid: ['Hiding important content in a later tab.', 'Nesting tabs inside tabs.'],
    },
    importStatement: "import { GenUiTabs } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiTabs.tsx',
    keywords: ['genui', 'tabs', 'panes'],
    props: [
      {
        name: 'items',
        type: 'readonly GenUiTabEntry[]',
        description: '{ label, body } tab panes.',
      },
    ],
    playground: () => {
      const [tabState, setTabState] = createSignal<Record<string, unknown>>({ activeTab: 0 });
      return (
        <GenUiTabs
          onQuote={quote}
          blockState={tabState()}
          onLocalPatch={(patches) => setTabState((prev) => applyStatePatches(prev, patches))}
          items={[
            { label: 'Overview', body: 'GenUiTabs persists active tab index via blockState.' },
            { label: 'Usage', body: 'Shared across agent comparison cards and inline docs.' },
          ]}
        />
      );
    },
  },
  {
    id: 'media-card',
    name: 'MediaCard & GenUiMediaCards',
    section: 'genui',
    status: 'canonical',
    summary:
      'Visual media card supporting overlay, split, and compact layouts with sanitized image URLs, badges, chips, and actions.',
    guidelines: {
      doUse: [
        'Use it for images and previews, picking overlay, split or compact by how much text goes with the image.',
        'Give every image alt text.',
      ],
      avoid: [
        'Using untrusted image URLs without the sanitizer.',
        'Cards with no image; use a plain card.',
      ],
    },
    importStatement: "import { MediaCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/MediaCard.tsx',
    keywords: ['genui', 'media', 'card', 'image', 'overlay', 'split'],
    props: [
      {
        name: 'variant',
        type: '"overlay" | "split" | "compact"',
        defaultValue: '"split"',
        description: 'Card layout preset.',
      },
      {
        name: 'title / subtitle',
        type: 'string',
        description: 'Primary heading and supporting description.',
      },
      {
        name: 'badge / chips',
        type: 'string / readonly string[]',
        description: 'Optional status badge and metadata tags.',
      },
      {
        name: 'actionLabel / onAction',
        type: 'string / () => void',
        description: 'Optional call-to-action button.',
      },
    ],
    playground: () => (
      <MediaCard
        variant="split"
        title="Warm Usagi Theme System"
        subtitle="Concentric 4-step radii, WCAG-AA safety clamping, and expressively sprung primitives."
        badge="v1.1"
        chips={['Solid 2.0', 'Hugeicons']}
        actionLabel="Inspect"
        onAction={() => toast.info('Opened MediaCard action')}
      />
    ),
  },
];
