import { For } from 'solid-js';
import {
  Bot,
  BrainIcon,
  Check,
  ChevronDown,
  Columns2,
  Copy,
  Cpu,
  FolderOpen,
  GitBranch,
  Globe,
  Lightbulb,
  MessageSquareQuote,
  Moon,
  PanelRight,
  Plus,
  Search,
  Sparkles,
  Star,
  Sun,
  Terminal,
  Trash2,
  X,
} from '../../../primitives/icon';
import { ConcentricPlayground } from '../concentric';
import type { ComponentDocEntry } from '../types';

const SURFACE_SWATCHES = [
  { name: 'Shell Surface', token: '--ura-bg-surface', swatchClass: 'bg-bg-surface' },
  { name: 'App Canvas', token: '--ura-bg-canvas', swatchClass: 'bg-bg-canvas' },
  { name: 'Elevated Card', token: '--ura-bg-elevated', swatchClass: 'bg-bg-elevated' },
  { name: 'Subtle Well (chat blocks)', token: '--ura-bg-subtle', swatchClass: 'bg-bg-subtle' },
  { name: 'Accent Solid', token: '--ura-accent-solid', swatchClass: 'bg-accent-solid' },
  { name: 'Accent Subtle', token: '--ura-accent-subtle', swatchClass: 'bg-accent-subtle' },
  {
    name: 'Status Success',
    token: '--ura-status-success-bg',
    swatchClass: 'bg-status-success-bg border-status-success-border',
  },
  {
    name: 'Status Info',
    token: '--ura-status-info-bg',
    swatchClass: 'bg-status-info-bg border-status-info-border',
  },
  {
    name: 'Safety Warning',
    token: '--ura-safety-warning-bg',
    swatchClass: 'bg-safety-warning-bg border-safety-warning-border',
  },
  {
    name: 'Safety Error',
    token: '--ura-safety-error-bg',
    swatchClass: 'bg-safety-error-bg border-safety-error-border',
  },
  {
    name: 'Safety Elevated',
    token: '--ura-safety-elevated-bg',
    swatchClass: 'bg-safety-elevated-bg border-safety-elevated-border',
  },
] as const;

const RADIUS_SWATCHES = [
  { label: 'row · 8px', cls: 'rounded-row' },
  { label: 'control · 12px', cls: 'rounded-control' },
  { label: 'floating · 14px', cls: 'rounded-floating' },
  { label: 'panel · 16px', cls: 'rounded-panel' },
  { label: 'pill · 9999px', cls: 'rounded-pill' },
] as const;

const ICON_SAMPLES = [
  { name: 'BrainIcon (thinking)', render: () => <BrainIcon class="w-4 h-4" /> },
  { name: 'MessageSquareQuote (quote)', render: () => <MessageSquareQuote class="w-4 h-4" /> },
  { name: 'X', render: () => <X class="w-4 h-4" /> },
  { name: 'Plus', render: () => <Plus class="w-4 h-4" /> },
  { name: 'Check', render: () => <Check class="w-4 h-4" /> },
  { name: 'Star', render: () => <Star class="w-4 h-4" /> },
  { name: 'Lightbulb', render: () => <Lightbulb class="w-4 h-4" /> },
  { name: 'Globe', render: () => <Globe class="w-4 h-4" /> },
  { name: 'GitBranch', render: () => <GitBranch class="w-4 h-4" /> },
  { name: 'Terminal', render: () => <Terminal class="w-4 h-4" /> },
  { name: 'Columns2', render: () => <Columns2 class="w-4 h-4" /> },
  { name: 'PanelRight', render: () => <PanelRight class="w-4 h-4" /> },
  { name: 'FolderOpen', render: () => <FolderOpen class="w-4 h-4" /> },
  { name: 'Copy', render: () => <Copy class="w-4 h-4" /> },
  { name: 'Trash2', render: () => <Trash2 class="w-4 h-4" /> },
  { name: 'Sparkles', render: () => <Sparkles class="w-4 h-4" /> },
  { name: 'ChevronDown', render: () => <ChevronDown class="w-4 h-4" /> },
  { name: 'Search', render: () => <Search class="w-4 h-4" /> },
  { name: 'Sun', render: () => <Sun class="w-4 h-4" /> },
  { name: 'Moon', render: () => <Moon class="w-4 h-4" /> },
  { name: 'Bot', render: () => <Bot class="w-4 h-4" /> },
  { name: 'Cpu', render: () => <Cpu class="w-4 h-4" /> },
] as const;

export const foundationDocs: readonly ComponentDocEntry[] = [
  {
    id: 'tokens-surfaces',
    name: 'Tokens & Surfaces',
    section: 'foundations',
    status: 'canonical',
    summary:
      'Live --ura-* surface, honey-gold accent, status, role tint, and WCAG-AA contrast-clamped safety tokens — all registered in COLOR_TOKEN_VARS and recolourable by themes.',
    importStatement: "import './styles/tokens.css';",
    sourcePath: 'packages/ui/src/styles/tokens.css',
    guidelines: {
      doUse: [
        'Reference semantic Tailwind tokens (bg-bg-canvas, text-fg-primary, border-border-subtle).',
        'Use --ura-safety-* tokens for warnings, errors, elevated gates, and focus rings (automatically clamped to WCAG AA on imported themes).',
        'Put in-chat blocks (thinking, tool calls, the plan dock, inline diffs, approvals, compaction summaries) on --ura-bg-subtle: it sits a step above the canvas in dark mode, where the shell surface is darker than the canvas.',
        'Keep --ura-bg-elevated for the composer, cards and popovers. In dark mode it is #1a191d, a small step above the subtle well. Both come from the theme: an imported VS Code theme sets them from its hover and widget colours, flattened to solid, and a theme without those keys gets them blended from its own canvas and text colours.',
        "Chat bubbles use --ura-chat-corner (16px) with a --ura-chat-tail-corner (4px) bottom corner on the speaker's side.",
      ],
      avoid: [
        'Hardcoded hex/rgb/hsl literals or arbitrary Tailwind [...] values in .tsx.',
        'Retired --ura-section-1..7 tints or pruned --ura-accent-blush.',
      ],
    },
    playground: () => (
      <div class="flex flex-col gap-4">
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <For each={SURFACE_SWATCHES}>
            {(swatch) => (
              <div class="rounded-control border border-solid border-border-subtle bg-bg-elevated overflow-hidden flex flex-col">
                <div class={`h-8 ura-divider-b ${swatch.swatchClass}`} />
                <div class="px-2.5 py-2 flex flex-col gap-1">
                  <span class="text-caption font-label text-fg-primary">{swatch.name}</span>
                  <span class="text-caption font-code text-fg-muted truncate">{swatch.token}</span>
                </div>
              </div>
            )}
          </For>
        </div>
        <div class="flex flex-wrap gap-2">
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-honey-bg text-role-honey-fg">
            honey
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-sky-bg text-role-sky-fg">
            sky
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-emerald-bg text-role-emerald-fg">
            emerald
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-violet-bg text-role-violet-fg">
            violet
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-coral-bg text-role-coral-fg">
            coral
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-amber-bg text-role-amber-fg">
            amber
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-rose-bg text-role-rose-fg">
            rose
          </span>
          <span class="rounded-pill px-2.5 py-1 text-caption font-label bg-role-slate-bg text-role-slate-fg">
            slate
          </span>
        </div>
      </div>
    ),
  },
  {
    id: 'radii-typography',
    name: 'Radii & Typography',
    section: 'foundations',
    status: 'canonical',
    summary:
      'Concentric 4-step (+ pill) corner radius hierarchy (row 8px, control 12px, floating 14px, panel 16px, pill 9999px) and Inter / JetBrains Mono type scale — zero active radius drift.',
    guidelines: {
      doUse: [
        'Pick the radius by nesting: row 8px inside control 12px inside floating 14px inside panel 16px, and pill for standalone buttons.',
        'Use the type scale tokens for every text size.',
      ],
      avoid: [
        'Arbitrary radius or font-size values in classes.',
        'Mono type for prose; keep it for code, paths and figures.',
      ],
    },
    importStatement: '/* Tailwind utilities bridged in packages/ui/src/styles/index.css */',
    sourcePath: 'packages/ui/src/styles/index.css',
    playground: () => (
      <div class="flex flex-wrap gap-2">
        <For each={RADIUS_SWATCHES}>
          {(item) => (
            <div
              class={`px-3 py-2 border border-solid border-border-strong bg-bg-elevated text-caption font-code text-fg-primary ${item.cls}`}
            >
              {item.label}
            </div>
          )}
        </For>
      </div>
    ),
    examples: [
      {
        title: 'Typography Scale',
        render: () => (
          <div class="flex flex-col gap-2">
            <div class="text-heading font-heading text-fg-primary">
              Heading — Workspace Architecture
            </div>
            <div class="text-body font-label text-fg-primary">
              Body Label — Panel &amp; Modal Header
            </div>
            <div class="text-body text-fg-primary">
              Body — Standard UI copy and chat surface prose.
            </div>
            <div class="text-caption text-fg-muted">
              Caption — Helper text, badges, and metadata labels.
            </div>
            <div class="text-code font-code text-fg-secondary">Code — bun run verify:changed</div>
          </div>
        ),
      },
    ],
  },
  {
    id: 'concentric-corners',
    name: 'Concentric corners',
    section: 'foundations',
    status: 'canonical',
    summary:
      'Nested corners that run parallel to their parent: a parent publishes its radius, inset and border with concentric-* utilities, and a child with rounded-concentric draws max(0px, outer - inset - border). Pure CSS custom properties, so a theme swap of --ura-radius-* reflows every nested corner.',
    importStatement: '/* @utility rules in packages/ui/src/styles/index.css */',
    sourcePath: 'packages/ui/src/styles/index.css',
    guidelines: {
      doUse: [
        'Put concentric-panel / concentric-floating / concentric-control next to the matching rounded-* class on the parent, and concentric-p-* instead of p-* so the inset and the math cannot drift.',
        'Use rounded-concentric on a child whose corner sits inside the parent corner curve (inset smaller than the outer radius).',
        'On an intermediate container, publish a fresh context (its own concentric-* class) instead of reading --ura-r-outer in its own declaration.',
      ],
      avoid: [
        'rounded-concentric when the inset is as large as the corner (a 20px-padded modal body): the formula clamps to 0px, so keep the token radius there.',
        'Pills and circles: they stay rounded-pill wherever they sit.',
      ],
    },
    props: [
      {
        name: 'concentric-panel | -floating | -control',
        type: 'context utility',
        description:
          'Sets --ura-r-outer to the radius token and --ura-r-border to 1px; resets the inset.',
      },
      {
        name: 'concentric-p-<spacing>',
        type: 'padding utility',
        description: 'Sets padding and the concentric inset from one spacing token (or [length]).',
      },
      {
        name: 'rounded-concentric',
        type: 'radius utility',
        description: 'max(0px, outer - inset - border), from the nearest context.',
      },
      {
        name: 'corners',
        type: '"token" | "concentric"',
        defaultValue: '"token"',
        description:
          'Option on GlassPopover, GlassMenu and Select: switches their rows to rounded-concentric.',
      },
    ],
    playground: () => <ConcentricPlayground />,
    keywords: ['concentric', 'radius', 'corner', 'nested', 'inset', 'rounded-concentric'],
  },
  {
    id: 'icons',
    name: 'Icons (Hugeicons)',
    section: 'foundations',
    status: 'canonical',
    summary:
      'Semantic icon components backed by @hugeicons/core-free-icons rendered through Icon.tsx (1.75 stroke default).',
    guidelines: {
      doUse: [
        'Use the semantic icon components from Icon.tsx, at the default 1.75 stroke.',
        'Give icon-only controls an accessible name on the control, not the icon.',
      ],
      avoid: [
        'Importing icons from other sets or pasting raw SVG.',
        'Changing stroke widths per use.',
        'Other brain or quote glyphs for thinking and quoting: BrainIcon (AiBrain03) is the thinking icon and MessageSquareQuote (Quote) the quote icon everywhere.',
      ],
    },
    importStatement: "import { Globe, GitBranch, Terminal, Lightbulb } from '../primitives/icon';",
    sourcePath: 'packages/ui/src/primitives/icon/icons.tsx',
    props: [
      {
        name: 'class',
        type: 'string',
        defaultValue: 'undefined',
        description: 'Size via w-3 / w-3.5 / w-4 and stroke-icon.',
      },
      {
        name: 'strokeWidth',
        type: 'number',
        defaultValue: '1.75',
        description: 'Forced onto every child SVG path.',
      },
      {
        name: 'color',
        type: 'string',
        defaultValue: '"currentColor"',
        description: 'Inherits text color by default.',
      },
    ],
    playground: () => (
      <div class="grid grid-cols-4 sm:grid-cols-5 gap-2">
        <For each={ICON_SAMPLES}>
          {(item) => (
            <div class="flex flex-col items-center justify-center gap-1.5 rounded-control border border-solid border-border-subtle bg-bg-elevated p-2.5 text-fg-primary">
              {item.render()}
              <span class="text-caption font-code text-fg-muted truncate max-w-full">
                {item.name}
              </span>
            </div>
          )}
        </For>
      </div>
    ),
  },
];
