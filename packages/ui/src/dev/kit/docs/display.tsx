import { BUILTIN_THEMES } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { themePalette } from '../../../pages/appearance-palette';
import {
  ActionCardGrid,
  Badge,
  type BadgeShape,
  type BadgeSize,
  type BadgeTone,
  type BadgeVariant,
  Button,
  ChangeList,
  ChoiceCardGrid,
  CollapsibleCard,
  CommitGraph,
  DashedLine,
  DashedOutline,
  DeviceViewport,
  type DeviceViewportMode,
  EmptyState,
  MiddleTruncate,
  MoonProgress,
  ProgressBar,
  type ProgressBarTone,
  RangeSlider,
  SectionCard,
  SegmentedControl,
  Switch,
  ThemeSwatchPreview,
  toast,
} from '../../../primitives';
import { Bot, Cpu, FolderOpen, Monitor, Smartphone } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

export const displayDocs: readonly ComponentDocEntry[] = [
  {
    id: 'badge',
    name: 'Badge',
    section: 'display',
    status: 'canonical',
    summary:
      'Borderless tonal or solid status badge across 7 semantic tones, 2 sizes (xs/sm), and pill/square shapes. Warning enforces accessible "Warning:" prefix (R6).',
    guidelines: {
      doUse: [
        'Use it for a short status or count beside a title, in one of the 7 tones.',
        'Keep warning badges with their Warning: prefix, so the meaning does not rely on colour.',
      ],
      avoid: [
        'Badges as buttons; they are not interactive.',
        'Long text in a badge; put sentences in the body instead.',
      ],
    },
    importStatement: "import { Badge } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/Badge.tsx',
    props: [
      {
        name: 'tone',
        type: '"neutral" | "accent" | "info" | "success" | "warning" | "error" | "elevated"',
        defaultValue: '"neutral"',
        description: 'Semantic palette.',
      },
      {
        name: 'size',
        type: '"xs" | "sm"',
        defaultValue: '"sm"',
        description: 'Compact 18px (xs) vs default 20px (sm).',
      },
      {
        name: 'variant',
        type: '"subtle" | "solid"',
        defaultValue: '"subtle"',
        description: 'Borderless tonal tint or high-contrast solid fill.',
      },
      {
        name: 'shape',
        type: '"pill" | "square"',
        defaultValue: '"pill"',
        description: '9999px pill vs 8px rounded-row badge.',
      },
      {
        name: 'showIcon',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Toggle leading semantic icon (always shown on warning per R6).',
      },
      {
        name: 'interactive',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Adds focus ring and snappy spring press feedback.',
      },
      {
        name: 'disabled / loading / error',
        type: 'boolean / string',
        description: 'Disabled state, loading note, or inline error note.',
      },
    ],
    playground: () => {
      const [tone, setTone] = createSignal<BadgeTone>('success');
      const [size, setSize] = createSignal<BadgeSize>('sm');
      const [variant, setVariant] = createSignal<BadgeVariant>('subtle');
      const [shape, setShape] = createSignal<BadgeShape>('pill');
      const [showIcon, setShowIcon] = createSignal(true);
      const [interactive, setInteractive] = createSignal(false);
      return (
        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-center rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <Badge
              tone={tone()}
              size={size()}
              variant={variant()}
              shape={shape()}
              showIcon={showIcon()}
              interactive={interactive()}
            >
              {tone() === 'warning' ? 'quota low' : `Status: ${tone()}`}
            </Badge>
          </div>
          <SegmentedControl
            ariaLabel="Badge tone"
            compact
            value={tone()}
            onChange={setTone}
            options={[
              { value: 'neutral', label: 'neutral' },
              { value: 'accent', label: 'accent' },
              { value: 'info', label: 'info' },
              { value: 'success', label: 'success' },
              { value: 'warning', label: 'warning' },
              { value: 'error', label: 'error' },
              { value: 'elevated', label: 'elevated' },
            ]}
          />
          <div class="flex flex-wrap items-center gap-3">
            <SegmentedControl
              ariaLabel="Badge variant"
              compact
              value={variant()}
              onChange={setVariant}
              options={[
                { value: 'subtle', label: 'subtle' },
                { value: 'solid', label: 'solid' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Badge size"
              compact
              value={size()}
              onChange={setSize}
              options={[
                { value: 'xs', label: 'xs' },
                { value: 'sm', label: 'sm' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Badge shape"
              compact
              value={shape()}
              onChange={setShape}
              options={[
                { value: 'pill', label: 'pill' },
                { value: 'square', label: 'square' },
              ]}
            />
            <Switch label="Icon" checked={showIcon()} onChange={setShowIcon} />
            <Switch label="Interactive" checked={interactive()} onChange={setInteractive} />
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'All 7 Tones — Subtle & Solid',
        render: () => (
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">neutral</Badge>
              <Badge tone="accent">accent</Badge>
              <Badge tone="info">info</Badge>
              <Badge tone="success">success</Badge>
              <Badge tone="warning">quota low</Badge>
              <Badge tone="error">failed</Badge>
              <Badge tone="elevated">elevated</Badge>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="solid" tone="neutral">
                neutral
              </Badge>
              <Badge variant="solid" tone="accent">
                accent
              </Badge>
              <Badge variant="solid" tone="info">
                info
              </Badge>
              <Badge variant="solid" tone="success">
                success
              </Badge>
              <Badge variant="solid" tone="warning">
                quota low
              </Badge>
              <Badge variant="solid" tone="error">
                failed
              </Badge>
              <Badge variant="solid" tone="elevated">
                elevated
              </Badge>
            </div>
          </div>
        ),
      },
    ],
  },
  {
    id: 'section-card',
    name: 'SectionCard',
    section: 'display',
    status: 'canonical',
    summary:
      'Borderless 16px (--ura-radius-panel) tonal container with idle, static header, and zero-snap collapsible (<Collapse />) modes.',
    guidelines: {
      doUse: [
        'Use it to group related content on a page or in a pane.',
        'Use the collapsible mode for secondary content people open now and then.',
      ],
      avoid: [
        'Nesting SectionCards inside each other.',
        'Adding borders or shadows; the tonal surface already sets it apart.',
      ],
    },
    importStatement: "import { SectionCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/SectionCard.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible region label.' },
      { name: 'title', type: 'JSX.Element', description: 'Card heading.' },
      {
        name: 'trailing',
        type: 'JSX.Element',
        description: 'Right-aligned header badge or status.',
      },
      {
        name: 'header',
        type: 'JSX.Element',
        description: 'Custom header slot (non-idle, non-collapsible).',
      },
      {
        name: 'idle',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Compact single-row idle card.',
      },
      {
        name: 'collapsible',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Turns the header into a zero-snap animated <Collapse /> disclosure.',
      },
      {
        name: 'open / defaultOpen',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Controlled or initial expanded state.',
      },
      { name: 'onOpenChange', type: '(open: boolean) => void', description: 'Called on toggle.' },
    ],
    playground: () => (
      <div class="flex flex-col gap-3">
        <SectionCard
          ariaLabel="Collapsible section"
          title="Subagents"
          trailing={
            <Badge size="xs" tone="accent" showIcon={false}>
              2 active
            </Badge>
          }
          collapsible
          defaultOpen
        >
          <div class="flex items-center justify-between rounded-row bg-element-fill-rest px-2.5 py-2 text-caption text-fg-primary">
            <span>Explore UI tokens</span>
            <span class="font-code text-fg-muted">3/3</span>
          </div>
          <div class="flex items-center justify-between rounded-row bg-element-fill-rest px-2.5 py-2 text-caption text-fg-primary">
            <span>Audit badges</span>
            <span class="font-code text-fg-muted">2/4</span>
          </div>
        </SectionCard>
        <SectionCard
          ariaLabel="Idle section"
          title="Tasks"
          trailing={<span class="text-caption text-fg-muted">No active tasks</span>}
          idle
        />
      </div>
    ),
  },
  {
    id: 'collapsible-card',
    name: 'CollapsibleCard',
    section: 'display',
    status: 'canonical',
    summary:
      'Reusable collapsible disclosure primitive in two presets: default (borderless tonal card) and inline (transparent at rest, darker --ura-bg-surface on hover/open, 4px concentric inset header).',
    guidelines: {
      doUse: [
        'Use the default preset for a card that folds on its own, and inline inside dense lists such as the timeline.',
        'Write the header so people know what is inside before they open it.',
      ],
      avoid: [
        'Collapsing content that people need every time; leave it open.',
        'Building your own disclosure with Show and a chevron.',
      ],
    },
    importStatement: "import { CollapsibleCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/inline-block/CollapsibleCard.tsx',
    props: [
      {
        name: 'title / subtitle',
        type: 'JSX.Element',
        description: 'Header label and optional muted mono subtitle.',
      },
      {
        name: 'variant',
        type: '"default" | "inline"',
        defaultValue: '"default"',
        description: 'Borderless tonal card vs Thought/Tool-Calls inline disclosure.',
      },
      {
        name: 'icon / statusBadge / actions',
        type: 'JSX.Element',
        description: 'Optional leading icon, right-side badge, and action controls.',
      },
      {
        name: 'open / defaultOpen / lazy',
        type: 'boolean',
        description: 'Controlled or initial open state, plus lazy body mounting.',
      },
    ],
    playground: () => {
      const [variant, setVariant] = createSignal<'default' | 'inline'>('inline');
      return (
        <div class="flex flex-col gap-3">
          <CollapsibleCard
            variant={variant()}
            title="CollapsibleCard Primitive"
            subtitle="variant demo"
            statusBadge={
              <Badge size="xs" tone="accent" showIcon={false}>
                {variant()}
              </Badge>
            }
            defaultOpen
          >
            <p class="m-0 text-caption text-fg-secondary leading-relaxed">
              Shared disclosure primitive powering SubagentCard, approval gates and other inline
              collapsible blocks across the workspace.
            </p>
          </CollapsibleCard>
          <SegmentedControl
            ariaLabel="CollapsibleCard variant"
            compact
            value={variant()}
            onChange={setVariant}
            options={[
              { value: 'inline', label: 'inline' },
              { value: 'default', label: 'default' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'choice-card-grid',
    name: 'ChoiceCardGrid',
    section: 'display',
    status: 'canonical',
    summary:
      '148px tall selection cards (min 260px, 12px radius) with 2px honey-gold selection ring and badges.',
    guidelines: {
      doUse: [
        'Use it for two to six options that each need a title, a sentence and maybe a badge.',
        'Keep cards the same height so the grid reads as one choice.',
      ],
      avoid: [
        'Using it for long lists; RadioRowList scans faster.',
        'Putting actions inside the cards; the whole card is the choice.',
      ],
    },
    importStatement: "import { ChoiceCardGrid } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ChoiceCardGrid.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible radiogroup label.' },
      {
        name: 'items',
        type: 'readonly ChoiceCardItem[]',
        description: '{ id, label, description?, badges?, media?, disabled? }.',
      },
      { name: 'value', type: 'string | null', description: 'Controlled selected card ID.' },
      {
        name: 'busyId',
        type: 'string | null',
        description: 'Shows spinner on the card while applying.',
      },
      { name: 'onChange', type: '(id: string) => void', description: 'Called on card selection.' },
    ],
    playground: () => {
      const [selected, setSelected] = createSignal<string | null>('official');
      return (
        <ChoiceCardGrid
          ariaLabel="Auth route choice"
          value={selected()}
          onChange={setSelected}
          items={[
            {
              id: 'official',
              label: 'Official Binary Route',
              description: 'Uses signed local CLI credentials and managed updates.',
              badges: [{ label: 'Recommended', tone: 'success' }],
            },
            {
              id: 'direct',
              label: 'Direct API Key Route',
              description: 'Connect to custom OpenAI-compatible or Anthropic endpoints.',
              badges: [{ label: 'BYOK', tone: 'info' }],
            },
          ]}
        />
      );
    },
  },
  {
    id: 'action-card-grid',
    name: 'ActionCardGrid',
    section: 'display',
    status: 'canonical',
    summary:
      'Actionable card grid (72px default, 120px tall) with optional dashed leading add-card.',
    guidelines: {
      doUse: [
        'Use it for a set of things people open or start, such as templates.',
        'Add the dashed lead card when people can create a new one.',
      ],
      avoid: [
        'Using it for picking one option; use ChoiceCardGrid.',
        'Mixing card heights in one grid.',
      ],
    },
    importStatement: "import { ActionCardGrid } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ActionCardGrid.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible grid label.' },
      {
        name: 'items',
        type: 'readonly ActionCardItem[]',
        description: '{ id, label, description?, chips?, leading?, trailing?, footer? }.',
      },
      {
        name: 'leadingAction',
        type: 'ActionCardLeadingAction',
        description: 'Optional dashed add-card at index 0.',
      },
      {
        name: 'density',
        type: '"default" | "tall"',
        defaultValue: '"default"',
        description: '72px default or 120px tall rows.',
      },
      {
        name: 'onOpen',
        type: '(id: string) => void',
        description: 'Called when a card is activated.',
      },
    ],
    playground: () => (
      <ActionCardGrid
        ariaLabel="Subagent actions"
        onOpen={(id) => toast.info(`Opened ${id}`)}
        leadingAction={{
          label: 'New Subagent',
          description: 'Add a specialized worker',
          onClick: () => toast.info('Add subagent'),
        }}
        items={[
          {
            id: 'explore',
            label: 'Explore Scout',
            description: 'Read-only codebase mapping',
            chips: [{ label: 'read-only' }, { label: 'fast', tone: 'success' }],
            leading: () => <Bot class="w-4 h-4" />,
          },
          {
            id: 'verifier',
            label: 'Test Runner',
            description: 'Runs changed tests and reports failures',
            chips: [{ label: 'verify', tone: 'info' }],
            leading: () => <Cpu class="w-4 h-4" />,
          },
        ]}
      />
    ),
  },
  {
    id: 'change-list',
    name: 'ChangeList',
    section: 'display',
    status: 'canonical',
    summary: 'Named values before and after; long text is compared line by line.',
    guidelines: {
      doUse: [
        'Use it where someone has to agree to a change and must see all of it.',
        'Give it values that are ready to read, such as On instead of true.',
      ],
      avoid: ['Using it for code; use InlineDiffBlock.', 'Leaving out values to save space.'],
    },
    importStatement: "import { ChangeList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/ChangeList.tsx',
    props: [
      {
        name: 'items',
        type: 'readonly ChangeListItem[]',
        description: 'Label, old value and new value; null shows the empty label.',
      },
      { name: 'ariaLabel', type: 'string', description: 'Names the list for screen readers.' },
      { name: 'emptyLabel', type: 'string', description: 'Shown for a side without a value.' },
      { name: 'beforeLabel', type: 'string', description: 'Read out before an old value.' },
      { name: 'afterLabel', type: 'string', description: 'Read out before a new value.' },
    ],
    playground: () => (
      <ChangeList
        ariaLabel="Change Reviewer"
        emptyLabel="Not set"
        beforeLabel="Before:"
        afterLabel="After:"
        items={[
          { label: 'Sound', before: 'chime', after: 'none' },
          { label: 'Menu note', before: null, after: 'Audit' },
          {
            label: 'Instructions',
            before: 'Review for defects and risks.\nBe brief.',
            after: 'Review for defects and risks.\nCheck that new code has tests.',
          },
        ]}
      />
    ),
  },
  {
    id: 'progress-bar',
    name: 'ProgressBar',
    section: 'display',
    status: 'canonical',
    summary: '6px pill progress track supporting 6 semantic tones.',
    guidelines: {
      doUse: [
        'Use it for progress toward a known total, with the tone that matches the state.',
        'Pair it with a label or figure that says what is measured.',
      ],
      avoid: [
        'Using it for work with no known total; use a spinner or ShimmerText.',
        'Recolouring the track with classes.',
      ],
    },
    importStatement: "import { ProgressBar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/ProgressBar.tsx',
    props: [
      { name: 'value', type: 'number', description: 'Progress percentage clamped to 0–100.' },
      {
        name: 'tone',
        type: '"neutral"|"accent"|"info"|"success"|"warning"|"error"',
        defaultValue: '"info"',
        description: 'Semantic bar fill.',
      },
      { name: 'ariaLabel', type: 'string', description: 'Accessible progressbar label.' },
    ],
    playground: () => {
      const [val, setVal] = createSignal(68);
      const [tone, setTone] = createSignal<ProgressBarTone>('accent');
      return (
        <div class="flex flex-col gap-3">
          <ProgressBar value={val()} tone={tone()} ariaLabel="Demo progress" />
          <RangeSlider
            ariaLabel="Progress value"
            label="Value"
            value={val()}
            valueText={`${val()}%`}
            onChange={setVal}
          />
          <SegmentedControl
            ariaLabel="Progress tone"
            compact
            value={tone()}
            onChange={setTone}
            options={[
              { value: 'neutral', label: 'neutral' },
              { value: 'accent', label: 'accent' },
              { value: 'info', label: 'info' },
              { value: 'success', label: 'success' },
              { value: 'warning', label: 'warning' },
              { value: 'error', label: 'error' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'moon-progress',
    name: 'MoonProgress',
    section: 'display',
    status: 'canonical',
    summary: 'The rabbit from the logo before a moon that waxes with the progress.',
    guidelines: {
      doUse: [
        'Use it for the one big thing on a page about Usagii itself, such as an update.',
        'Say the same in text beside it; the moon is the picture, not the message.',
      ],
      avoid: ['Using it for everyday progress; use ProgressBar.', 'More than one on a page.'],
    },
    importStatement: "import { MoonProgress } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/shell/MoonProgress.tsx',
    props: [
      { name: 'value', type: 'number', description: 'How much of the moon is lit, 0 to 1.' },
      { name: 'label', type: 'string', description: 'Accessible name.' },
      {
        name: 'progress',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Announces the value as a progress bar.',
      },
      { name: 'class', type: 'string', description: 'Sets the width.' },
    ],
    playground: () => {
      const [value, setValue] = createSignal(12);
      return (
        <div class="flex flex-col gap-3">
          <div class="max-w-xs">
            <MoonProgress value={value() / 100} label="Demo moon" progress />
          </div>
          <RangeSlider
            ariaLabel="Lit part"
            label="Lit"
            value={value()}
            valueText={`${value()}%`}
            onChange={setValue}
          />
        </div>
      );
    },
  },
  {
    id: 'commit-graph',
    name: 'CommitGraph',
    section: 'workspace',
    status: 'canonical',
    summary:
      'Multi-lane (MAX_LANES = 5) SVG git commit graph with refs, diff stats, and keyboard-focusable rows.',
    guidelines: {
      doUse: [
        "Use it to show a branch's recent commits with their refs and diff stats.",
        'Use the inline variant inside chat blocks and the full one in panels. Long histories use CommitRow.',
      ],
      avoid: [
        'Feeding it hundreds of commits at once; page or trim the history first.',
        'Drawing more than five lanes; the graph is capped to stay readable.',
      ],
    },
    importStatement: "import { CommitGraph } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/CommitGraph.tsx',
    props: [
      {
        name: 'items',
        type: 'readonly CommitGraphItem[]',
        description: 'Commit nodes with optional parents, refs, and diff stats.',
      },
      {
        name: 'variant',
        type: '"default" | "inline"',
        defaultValue: '"default"',
        description: 'Standard panel or borderless inline chat card.',
      },
      {
        name: 'compact',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Omits author column and caps ref pills for narrow cards.',
      },
      {
        name: 'oneLineRows',
        type: 'boolean',
        defaultValue: 'false',
        description:
          'Inline rows only: one line per commit (subject and age) on shorter rows, with no branch tag, short id or author. The hover card still lists them.',
      },
      {
        name: 'onSelectCommit',
        type: '(id: string) => void',
        description: 'Makes commit rows interactive buttons.',
      },
    ],
    playground: () => (
      <CommitGraph
        title="Recent History"
        subtitle="dev"
        statusLabel="Clean"
        onSelectCommit={(id) => toast.info(`Selected commit ${id}`)}
        items={[
          {
            id: 'c3',
            shortId: 'a1b2c3d',
            title: 'docs: structure live component library per component',
            author: 'peter',
            timeLabel: '2m ago',
            parents: ['c2'],
            refs: ['HEAD', 'dev'],
            filesChanged: 6,
            additions: 420,
            deletions: 18,
            tone: 'accent',
          },
          {
            id: 'c2',
            shortId: 'e4f5a6b',
            title: 'fix(ui): align PaneTabBar outward scoops',
            author: 'peter',
            timeLabel: '1h ago',
            parents: ['c1'],
            filesChanged: 2,
            additions: 34,
            deletions: 12,
            tone: 'success',
          },
          {
            id: 'c1',
            shortId: '9876543',
            title: 'chore: Solid 2.0 dev build guardrails',
            author: 'peter',
            timeLabel: '3h ago',
            filesChanged: 4,
            additions: 90,
            deletions: 45,
          },
        ]}
      />
    ),
  },
  {
    id: 'empty-state',
    name: 'EmptyState',
    section: 'display',
    status: 'canonical',
    summary:
      'Centered empty placeholder with a 40×40px icon well, optional heading, explanatory copy, and action button.',
    guidelines: {
      doUse: [
        'Use it wherever a list or pane has nothing to show yet.',
        'Say what will appear here and offer the one action that fills it.',
      ],
      avoid: [
        'Leaving a blank pane with no explanation.',
        'Using it for errors; use InlineAlert or ErrorBoundaryCard.',
      ],
    },
    importStatement: "import { EmptyState } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/EmptyState.tsx',
    props: [
      { name: 'description', type: 'string', description: 'Required explanatory copy.' },
      {
        name: 'icon',
        type: 'JSX.Element',
        description: 'Optional Hugeicons glyph inside the 40×40px well.',
      },
      { name: 'title', type: 'string', description: 'Optional heading above description.' },
      {
        name: 'action',
        type: 'JSX.Element',
        description: 'Optional primary or secondary CTA button.',
      },
      {
        name: 'compact',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Reduces vertical padding for inline cards.',
      },
    ],
    playground: () => {
      const [compact, setCompact] = createSignal(false);
      return (
        <div class="flex flex-col gap-3">
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas">
            <EmptyState
              compact={compact()}
              icon={<FolderOpen class="w-4 h-4" />}
              title="No active worktrees"
              description="Create a topic branch from dev to start isolated work."
              action={
                <Button size="sm" variant="secondary" onClick={() => toast.info('Create worktree')}>
                  New Worktree
                </Button>
              }
            />
          </div>
          <Switch label="Compact" checked={compact()} onChange={setCompact} />
        </div>
      );
    },
  },
  {
    id: 'middle-truncate',
    name: 'MiddleTruncate',
    section: 'display',
    status: 'canonical',
    summary:
      'Dynamic middle-ellipsis text primitive preserving both head and tail of long file paths or IDs via ResizeObserver.',
    guidelines: {
      doUse: [
        'Use it for file paths, branch names and IDs, where the start and the end both matter.',
        'Put the full value in a tooltip or title.',
      ],
      avoid: [
        'Using it for prose; end truncation reads better for sentences.',
        'Wrapping it in a container with no width limit; it only cuts when space runs out.',
      ],
    },
    importStatement: "import { MiddleTruncate } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/MiddleTruncate.tsx',
    props: [
      {
        name: 'text',
        type: 'string',
        description:
          'Full string dynamically truncated in the middle when wider than its container.',
      },
      { name: 'class', type: 'string', description: 'Optional typography or color classes.' },
    ],
    playground: () => {
      const [width, setWidth] = createSignal(240);
      return (
        <div class="flex flex-col gap-4">
          <div class="flex items-center justify-center rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <div
              class="ura-kit-truncate-box rounded-row bg-element-fill-rest px-3 py-2 font-code text-caption text-fg-primary"
              style={{ '--ura-kit-truncate-width': `${width()}px` }}
            >
              <MiddleTruncate text="packages/ui/src/primitives/webview-surface/WebViewPopoverBackdrop.tsx" />
            </div>
          </div>
          <RangeSlider
            ariaLabel="MiddleTruncate container width"
            label={`Container width (${width()}px)`}
            min={140}
            max={440}
            step={10}
            value={width()}
            onChange={setWidth}
          />
        </div>
      );
    },
  },
  {
    id: 'theme-swatch-preview',
    name: 'ThemeSwatchPreview',
    section: 'display',
    status: 'canonical',
    summary:
      'Miniature app shell preview painted strictly from a structural SwatchPalette across icon, compact, card, and hero sizes.',
    guidelines: {
      doUse: [
        'Use it to preview a theme before people apply it.',
        'Pick the size that fits: icon or compact in lists, card or hero in the theme picker.',
      ],
      avoid: [
        'Passing raw colours; give it a SwatchPalette so it stays structural.',
        'Using it as a general illustration.',
      ],
    },
    importStatement: "import { ThemeSwatchPreview } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/ThemeSwatchPreview.tsx',
    props: [
      {
        name: 'palette',
        type: 'SwatchPalette | null',
        description:
          'Structural palette ({ shell, canvas, surface, border, fg, fgMuted, accent, accentFg }).',
      },
      {
        name: 'size',
        type: '"icon" | "compact" | "card" | "hero"',
        defaultValue: '"card"',
        description: 'Preview size tier.',
      },
      {
        name: 'label / tag',
        type: 'string',
        description: 'Accessible label and optional mono corner tag.',
      },
    ],
    playground: () => (
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {/* Painted from the built-in theme data the Appearance panel uses, so the preview can't drift. */}
        <ThemeSwatchPreview
          size="card"
          label="Warm Usagi Light"
          tag="built-in"
          palette={themePalette(BUILTIN_THEMES['usagii-warm-light'])}
        />
        <ThemeSwatchPreview
          size="card"
          label="Warm Usagi Dark"
          tag="built-in"
          palette={themePalette(BUILTIN_THEMES['usagii-dark'])}
        />
      </div>
    ),
  },
  {
    id: 'device-viewport',
    name: 'DeviceViewport',
    section: 'display',
    status: 'canonical',
    summary:
      'Frames a preview at a device width: desktop fills its host, mobile caps it at 390px (--ura-device-viewport-mobile-width). Switching eases the width, and snaps under reduced motion.',
    guidelines: {
      doUse: [
        'Use it for any preview that offers a Desktop / Mobile switch, such as MockCanvas.',
        'Pass a mode and let it own the widths, so every preview uses the same ones.',
      ],
      avoid: [
        'Setting preview widths in a feature yourself.',
        'Styling the content through it; it only sets width and clipping.',
      ],
    },
    importStatement: "import { DeviceViewport } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/DeviceViewport.tsx',
    keywords: ['viewport', 'device', 'mobile', 'desktop', 'preview', 'width'],
    props: [
      {
        name: 'mode',
        type: '"desktop" | "mobile"',
        description: 'Desktop fills the host; mobile caps the width at 390px.',
      },
      { name: 'class', type: 'string', description: 'Extra classes on the frame.' },
    ],
    playground: () => {
      const [mode, setMode] = createSignal<DeviceViewportMode>('desktop');
      return (
        <div class="flex flex-col gap-3">
          <div>
            <Button
              size="xs"
              variant="ghost"
              ariaLabel={
                mode() === 'mobile' ? 'Switch to desktop preview' : 'Switch to mobile preview'
              }
              onClick={() => setMode(mode() === 'mobile' ? 'desktop' : 'mobile')}
            >
              <Show
                when={mode() === 'mobile'}
                fallback={<Monitor class="w-3 h-3 stroke-icon" aria-hidden="true" />}
              >
                <Smartphone class="w-3 h-3 stroke-icon" aria-hidden="true" />
              </Show>
              <span>{mode() === 'mobile' ? 'Mobile' : 'Desktop'}</span>
            </Button>
          </div>
          <DeviceViewport mode={mode()}>
            <div class="flex flex-col gap-2 p-4 bg-bg-elevated text-body text-fg-secondary">
              <span class="text-fg-primary">
                {mode() === 'mobile' ? 'Mobile, 390px' : 'Desktop, full width'}
              </span>
              <span>
                The frame clips its content to the device width and keeps its own corners.
              </span>
            </div>
          </DeviceViewport>
        </div>
      );
    },
  },
  {
    id: 'dashed-outline',
    name: 'DashedOutline',
    section: 'display',
    status: 'canonical',
    summary:
      'Even, round-ended dashes drawn as SVG in place of border-style: dashed. DashedOutline outlines a box; DashedLine is a single rule.',
    guidelines: {
      doUse: [
        'Use it for drop zones, add slots and placeholders that show where something can go.',
        'Give the parent position: relative, isolation: isolate and a solid transparent border; the outline takes its width and corners.',
        'Set --ura-dash-color on the parent to change the dash colour, for example on hover.',
      ],
      avoid: [
        'border-style: dashed for new surfaces; its dash length and corners are left to the browser.',
        'Dashing a surface that holds real content; dashes read as empty or not yet there.',
      ],
    },
    importStatement: "import { DashedOutline } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/DashedOutline.tsx',
    props: [
      {
        name: 'radius',
        type: 'number',
        defaultValue: "parent's",
        description: 'Corner radius in px.',
      },
      { name: 'dash', type: 'number', defaultValue: '5', description: 'Dash length in px.' },
      {
        name: 'gap',
        type: 'number',
        defaultValue: '4',
        description: 'Space between dashes in px.',
      },
      {
        name: 'strokeWidth',
        type: 'number',
        defaultValue: "parent's border",
        description: 'Line width in px.',
      },
      {
        name: 'from (DashedLine)',
        type: "'start' | 'end'",
        defaultValue: "'start'",
        description: 'The end the dashes start from, such as the side next to a label.',
      },
      {
        name: 'marching (DashedLine)',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Moves the dashes toward the start end while work runs.',
      },
    ],
    playground: () => (
      <div class="grid w-full grid-cols-2 gap-3">
        <div class="ura-kit-dash-tile ura-kit-dash-tile-css rounded-control text-caption text-fg-muted">
          border-style: dashed
        </div>
        <div
          class="ura-kit-dash-tile rounded-control text-caption text-fg-muted"
          style={{ '--ura-dash-color': 'var(--ura-border-strong)' }}
        >
          <DashedOutline radius={12} />
          DashedOutline
        </div>
        <div
          class="ura-kit-dash-tile rounded-floating text-caption text-fg-muted"
          style={{ '--ura-dash-color': 'var(--ura-accent-solid)' }}
        >
          <DashedOutline radius={20} dash={8} gap={6} strokeWidth={1.5} />
          Longer dashes, 1.5px
        </div>
        <div
          class="ura-kit-dash-tile rounded-pill text-caption text-fg-muted"
          style={{ '--ura-dash-color': 'var(--ura-fg-muted)' }}
        >
          <DashedOutline radius={48} dash={2} gap={4} />
          Dotted pill
        </div>
        <div class="ura-kit-dash-rule col-span-2 text-caption text-fg-muted">
          <span class="ura-kit-dash-rule-cell">
            <DashedLine from="end" />
          </span>
          <span>DashedLine</span>
          <span class="ura-kit-dash-rule-cell">
            <DashedLine marching />
          </span>
        </div>
      </div>
    ),
  },
];
