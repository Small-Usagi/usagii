import { createSignal } from 'solid-js';
import { Dialog, Input } from '../../../components/primitives';
import {
  GenUiArchitectureStack,
  GenUiChart,
  type GenUiChartKind,
  GenUiChoice,
  GenUiCodeSnippet,
  GenUiForm,
  GenUiKeyValueCard,
  GenUiMetricBars,
  GenUiMultiChoice,
  GenUiPagedPrompt,
  GenUiSecretInput,
  GenUiStatRow,
  GenUiStatusCards,
  GenUiSteps,
  GenUiTabs,
} from '../../../features/genui';
import { Button, MediaCard, SegmentedControl, toast } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

// Stands in for the composer quote popover, which only the live chat host mounts.
const quote = (): void => {
  toast.info('Quote: opens the composer quote popover');
};

export const genuiDocs: readonly ComponentDocEntry[] = [
  {
    id: 'genui-choice',
    name: 'GenUiChoice',
    section: 'genui',
    status: 'canonical',
    summary:
      'Interactive single- or multi-choice prompt rendered inline by the agent (supersedes legacy InlineQuestionCard), with optional free-text custom answer and attachments.',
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
                desc: 'SectionCard & ChecklistBlock surface',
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
    id: 'genui-multi-choice',
    name: 'GenUiMultiChoice',
    section: 'genui',
    status: 'canonical',
    summary:
      'Multi-select question for picking several options at once: CheckboxRowList rows (title, description, trailing check) that fill amber when picked, a live selected count, and a count on the primary pill. Choice with multiple renders it.',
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
      'Dynamic multi-field form block supporting text, textarea, number, stepper, range, select, segmented, switch, checkbox, date, and color fields.',
    importStatement: "import { GenUiForm } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiForm.tsx',
    keywords: ['genui', 'form', 'fields', 'input', 'date', 'color', 'stepper'],
    props: [
      { name: 'title', type: 'string', description: 'Form card title.' },
      {
        name: 'fields',
        type: 'readonly GenUiFormField[]',
        description: 'Typed field descriptors (11 input types).',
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
              { name: 'sign', label: 'Sign installer', type: 'boolean', def: true },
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
            description="Kit stand-in for the app's native prompt. What you type here is discarded."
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
  {
    id: 'genui-chart',
    name: 'GenUiChart',
    section: 'genui',
    status: 'canonical',
    summary:
      'Pure-SVG tokenized data charts supporting bar, line, donut, and radar modes with interactive hover tooltips.',
    importStatement: "import { GenUiChart } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiChart.tsx',
    keywords: ['genui', 'chart', 'bar', 'line', 'donut', 'radar', 'svg'],
    props: [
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
    ],
    playground: () => {
      const [kind, setKind] = createSignal<GenUiChartKind>('bar');
      return (
        <div class="flex flex-col gap-3">
          <GenUiChart
            onQuote={quote}
            title="Verification Duration by Suite (s)"
            kind={kind()}
            labels={['Tokens', 'Biome', 'TSC', 'Core', 'UI']}
            series={[
              { name: 'Current', values: [0.4, 1.2, 2.8, 14, 19], tone: 'accent' },
              { name: 'Baseline', values: [0.5, 1.5, 3.6, 18, 24], tone: 'info' },
            ]}
            caption="Lower is faster."
          />
          <SegmentedControl
            ariaLabel="Chart kind"
            compact
            value={kind()}
            onChange={setKind}
            options={[
              { value: 'bar', label: 'bar' },
              { value: 'line', label: 'line' },
              { value: 'donut', label: 'donut' },
              { value: 'radar', label: 'radar' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'genui-metric-bars',
    name: 'GenUiMetricBars & GenUiStatRow',
    section: 'genui',
    status: 'canonical',
    summary:
      'Proportional horizontal metric bars and KPI stat strip with directional delta indicators.',
    importStatement: "import { GenUiMetricBars, GenUiStatRow } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiMetricBars.tsx',
    keywords: ['genui', 'metrics', 'bars', 'kpi', 'stats', 'delta'],
    props: [
      {
        name: 'GenUiMetricBars.items',
        type: 'readonly GenUiMetricBarItem[]',
        description: '{ label, value, display?, tone? }.',
      },
      {
        name: 'GenUiStatRow.items',
        type: 'readonly GenUiStatItem[]',
        description: '{ value, label, delta?, deltaDir? }.',
      },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
        <GenUiStatRow
          onQuote={quote}
          title="Component Kit Health"
          items={[
            { value: '70+', label: 'Doc Pages', delta: '+18', deltaDir: 'up' },
            { value: '0', label: 'Radius Drift', delta: 'resolved', deltaDir: 'up' },
            { value: '68', label: 'Color Tokens', delta: 'WCAG AA', deltaDir: 'flat' },
          ]}
        />
        <GenUiMetricBars
          onQuote={quote}
          title="Bundle Share by Layer"
          items={[
            { label: 'Primitives', value: 82, display: '82%', tone: 'accent' },
            { label: 'Features', value: 58, display: '58%', tone: 'info' },
            { label: 'Legacy', value: 14, display: '14%', tone: 'warning' },
          ]}
        />
      </div>
    ),
  },
  {
    id: 'genui-status-cards',
    name: 'GenUiStatusCards & GenUiKeyValueCard',
    section: 'genui',
    status: 'canonical',
    summary:
      'Status summary cards with semantic badges & bullet points, paired with structured key-value inspection cards.',
    importStatement: "import { GenUiStatusCards, GenUiKeyValueCard } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiStatusCards.tsx',
    keywords: ['genui', 'status', 'cards', 'keyvalue', 'summary'],
    props: [
      {
        name: 'GenUiStatusCards.items',
        type: 'readonly GenUiStatusCardItem[]',
        description: '{ title, badge?, tone?, description?, bullets? }.',
      },
      {
        name: 'GenUiKeyValueCard.items',
        type: 'readonly GenUiKeyValueItem[]',
        description: '{ k, v } pairs supporting inline :badge[...] markup.',
      },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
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
        <GenUiKeyValueCard
          onQuote={quote}
          title="Active Branch"
          items={[
            { k: 'Branch', v: 'docs/component-library-and-radii' },
            { k: 'Target', v: 'dev :badge[PR #72|info]' },
            { k: 'Token Gate', v: ':badge[Passing|success]' },
          ]}
        />
      </div>
    ),
  },
  {
    id: 'genui-steps',
    name: 'GenUiSteps & GenUiArchitectureStack',
    section: 'genui',
    status: 'canonical',
    summary:
      'Ordered vertical step timelines and layered system architecture stack diagrams rendered inline.',
    importStatement: "import { GenUiSteps, GenUiArchitectureStack } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiSteps.tsx',
    keywords: ['genui', 'steps', 'timeline', 'architecture', 'layers'],
    props: [
      {
        name: 'GenUiSteps.items',
        type: 'readonly GenUiStepItem[]',
        description: '{ title, description?, badge?, tone? }.',
      },
      {
        name: 'GenUiArchitectureStack.layers',
        type: 'readonly GenUiArchitectureLayer[]',
        description: 'Stacked horizontal architecture bands.',
      },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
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
      </div>
    ),
  },
  {
    id: 'genui-code-snippet',
    name: 'GenUiCodeSnippet & GenUiTabs',
    section: 'genui',
    status: 'canonical',
    summary:
      'Syntax-highlighted code block with line highlighting and copy button, plus stateful inline GenUiTabs.',
    importStatement: "import { GenUiCodeSnippet, GenUiTabs } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiCodeSnippet.tsx',
    keywords: ['genui', 'code', 'snippet', 'tabs', 'highlight'],
    props: [
      {
        name: 'GenUiCodeSnippet.code / language / filename',
        type: 'string',
        description: 'Code content, language, and header filename.',
      },
      {
        name: 'GenUiTabs.items',
        type: 'readonly GenUiTabEntry[]',
        description: '{ label, body } tab panes.',
      },
    ],
    playground: () => {
      const [tabState, setTabState] = createSignal<Record<string, unknown>>({ activeTab: 0 });
      return (
        <div class="flex flex-col gap-4">
          <GenUiCodeSnippet
            onQuote={quote}
            filename="springs.ts"
            language="typescript"
            highlightLines={[2]}
            code={`export const SPRING_PRESETS = {\n  snappy: { visualDuration: 0.22, bounce: 0.14 },\n  popover: { visualDuration: 0.3, bounce: 0.18 },\n} as const;`}
          />
          <GenUiTabs
            onQuote={quote}
            blockState={tabState()}
            onLocalPatch={(patch) => setTabState((prev) => ({ ...prev, ...patch }))}
            items={[
              { label: 'Overview', body: 'GenUiTabs persists active tab index via blockState.' },
              { label: 'Usage', body: 'Shared across agent comparison cards and inline docs.' },
            ]}
          />
        </div>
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
