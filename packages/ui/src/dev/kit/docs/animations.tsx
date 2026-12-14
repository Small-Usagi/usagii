import { createEffect, createSignal, For, Show } from 'solid-js';
import {
  Badge,
  Button,
  Collapse,
  createFlipList,
  motionAnimate,
  OrbitalIconSpinner,
  Presence,
  ShimmerText,
  SPRING_PRESETS,
  type SpringPresetName,
  StreamingText,
  Switch,
} from '../../../primitives';
import { BrainIcon, Plus, RotateCcw, Sparkles, Trash2 } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

const STREAM_CHUNKS = [
  'Analyzing ',
  'the layout ',
  'invariants ',
  'across ',
  'WorkspaceShell, ',
  'PopoverPortal, ',
  'and RightSplitHost. ',
  'Every surface ',
  'keeps a ',
  'single motion ',
  'owner so ',
  'rapid toggles ',
  'reverse cleanly ',
  'mid-flight without ',
  'layout jitter.',
];

const SPRING_NAMES: readonly SpringPresetName[] = [
  'snappy',
  'popover',
  'soft',
  'pane',
  'expand',
  'exit',
];

export const animationDocs: readonly ComponentDocEntry[] = [
  {
    id: 'text-animations',
    name: 'Text Animations',
    section: 'animations',
    status: 'canonical',
    summary:
      'Word-by-word rAF-paced <StreamingText /> with bounded 24-node sliding window. Live labels use <ShimmerText />, on its own page.',
    guidelines: {
      doUse: [
        'Use StreamingText for assistant text that arrives word by word while a turn runs.',
        'Let it settle to plain text once the stream ends, so finished replies are not animated again.',
      ],
      avoid: [
        'Animating static labels or headings with it; use ShimmerText for a live label instead.',
        'Raising the sliding window to animate long replies: it is capped at 24 nodes to stay smooth.',
      ],
    },
    importStatement: "import { StreamingText } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/StreamingText.tsx',
    keywords: ['text', 'streaming', 'shimmer', 'typing', 'thinking', 'raf'],
    props: [
      {
        name: 'text',
        type: 'string',
        description: 'Full accumulated text; newly appended words pace in smoothly when live.',
      },
      {
        name: 'live',
        type: 'boolean',
        description:
          'When false (or under reduced motion), reveals full plain text immediately with zero spans.',
      },
      { name: 'class', type: 'string', description: 'Optional typography classes.' },
    ],
    playground: () => {
      const [chunkCount, setChunkCount] = createSignal(STREAM_CHUNKS.length);
      const [live, setLive] = createSignal(true);
      const [runId, setRunId] = createSignal(0);

      createEffect(
        () => ({ id: runId(), isLive: live() }),
        ({ isLive }) => {
          if (!isLive) {
            setChunkCount(STREAM_CHUNKS.length);
            return;
          }
          setChunkCount(1);
          const timer = window.setInterval(() => {
            setChunkCount((n) => {
              if (n >= STREAM_CHUNKS.length) {
                window.clearInterval(timer);
                return n;
              }
              return n + 1;
            });
          }, 120);
          return () => window.clearInterval(timer);
        },
      );

      const streamedText = () => STREAM_CHUNKS.slice(0, chunkCount()).join('');

      return (
        <div class="flex flex-col gap-4">
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas p-4 ura-kit-anim-stage">
            <p class="m-0 text-body text-fg-primary leading-relaxed">
              <StreamingText text={streamedText()} live={live()} />
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<RotateCcw class="w-3.5 h-3.5" />}
              onClick={() => setRunId((n) => n + 1)}
            >
              Replay stream
            </Button>
            <Switch label="Live pacing" checked={live()} onChange={setLive} />
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'Thinking Label Shimmer',
        description: 'Sweeping contrast shimmer used while reasoning streams are active.',
        render: () => (
          <div class="flex items-center gap-2.5 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
            <OrbitalIconSpinner active>
              <BrainIcon class="w-3.5 h-3.5" />
            </OrbitalIconSpinner>
            <span class="text-caption font-label">
              <ShimmerText active>Reasoning through architecture…</ShimmerText>
            </span>
          </div>
        ),
      },
    ],
  },
  {
    id: 'shimmer-text',
    name: 'Shimmer Text',
    section: 'animations',
    status: 'canonical',
    summary:
      'The one "still working" text shimmer: a soft highlight sweeps left to right over muted text while a label is live. Used by thinking, tool calls, the plan dock, subagents, GenUI loading, output loading, compacting and the live turn status.',
    importStatement: "import { ShimmerText } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/ShimmerText.tsx',
    keywords: ['shimmer', 'text', 'loading', 'thinking', 'tool', 'live', 'sweep'],
    guidelines: {
      doUse: [
        'Short labels that say something is still running, like Thinking…, a running tool call or Compacting….',
        'Turn it off the moment the work ends, so the label settles to its usual colour.',
        'On markup that already has its own span, add class="ura-shimmer-text" and data-shimmer="true" instead of wrapping.',
      ],
      avoid: [
        'Body copy, or text that is already finished.',
        'A second shimmer style of your own; icons inside keep their colour and reduced motion turns it off for you.',
      ],
    },
    props: [
      {
        name: 'active',
        type: 'boolean',
        description:
          'Runs the shimmer while true. When false the text renders in its usual colour.',
      },
      { name: 'children', type: 'JSX.Element', description: 'The label to shimmer.' },
    ],
    playground: () => {
      const [active, setActive] = createSignal(true);
      const row = 'flex items-center gap-2.5 text-caption';
      return (
        <div class="flex flex-col gap-4">
          <div class="flex flex-col gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
            <div class={row}>
              <OrbitalIconSpinner active={active()}>
                <BrainIcon class="w-3.5 h-3.5" />
              </OrbitalIconSpinner>
              <span class="font-label">
                <ShimmerText active={active()}>Thinking…</ShimmerText>
              </span>
            </div>
            <div class={row}>
              <ShimmerText active={active()}>
                <span class="font-label text-fg-primary">Reading </span>
                <span class="text-fg-secondary">src/app.tsx</span>
              </ShimmerText>
            </div>
            <div class={row}>
              <ShimmerText active={active()}>Step 2 of 5 · Wire the composer dock</ShimmerText>
            </div>
            <div class={row}>
              <ShimmerText active={active()}>Generating view…</ShimmerText>
            </div>
            <div class={row}>
              <ShimmerText active={active()}>Compacting…</ShimmerText>
            </div>
          </div>
          <Switch label="Running" checked={active()} onChange={setActive} />
        </div>
      );
    },
    examples: [
      {
        title: 'Opt in on existing markup',
        description:
          'A span that already has its own class adds the shared class and the attribute.',
        render: () => (
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3 text-caption">
            <span class="ura-shimmer-text font-code" data-shimmer="true">
              live
            </span>
          </div>
        ),
      },
    ],
  },
  {
    id: 'presence-animations',
    name: 'Presence (open & close)',
    section: 'animations',
    status: 'canonical',
    summary:
      'Retained-exit <Presence /> origin bloom: scale 0.9 ↔ 1 with opacity, interruptible mid-flight, used by popovers, menus and modals.',
    guidelines: {
      doUse: [
        'Wrap anything that opens and closes in place, such as popovers, menus and modals, so its exit plays before it unmounts.',
        'Set the origin to the control that opened it, so it blooms from that spot.',
      ],
      avoid: [
        'Toggling visibility with Show alone when the element should fade out: it disappears in one frame.',
        'Hand-written keyframes for open and close; the shared bloom keeps every surface consistent.',
      ],
    },
    importStatement: "import { Presence } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/RetainedPresence.tsx',
    keywords: ['presence', 'bloom', 'open', 'close', 'exit', 'modal', 'popover'],
    props: [
      {
        name: 'when',
        type: 'boolean',
        description: 'Controls mount/unmount while retaining the node through its exit animation.',
      },
      {
        name: 'appear',
        type: 'boolean',
        defaultValue: 'false',
        description:
          'Runs the enter motion when mounted already open. Restored surfaces just appear.',
      },
      {
        name: 'origin',
        type: 'Element | BloomRect',
        description: 'Trigger the default origin bloom grows out of.',
      },
      {
        name: 'enter / exit',
        type: '(el: HTMLElement) => MotionHandle | undefined',
        description:
          'Replace the default bloom in or out. The element stays mounted until the exit handle finishes.',
      },
    ],
    playground: () => {
      const [shown, setShown] = createSignal(true);
      return (
        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setShown((v) => !v)}>
              {shown() ? 'Bloom out' : 'Bloom in'}
            </Button>
            <Badge size="xs" tone="accent" showIcon={false}>
              Origin bloom
            </Badge>
          </div>
          <div class="ura-kit-anim-presence flex items-center">
            <Presence when={shown()}>
              <div class="rounded-floating border border-solid border-border-subtle bg-bg-elevated px-4 py-2.5 text-caption text-fg-primary shadow-floating">
                Retained-exit Presence surface. Click rapidly to test mid-flight reversal.
              </div>
            </Presence>
          </div>
        </div>
      );
    },
  },
  {
    id: 'collapse-animations',
    name: 'Collapse (accordion)',
    section: 'animations',
    status: 'canonical',
    summary:
      '<Collapse /> accordion height glide: 480ms open / 360ms close via WAAPI, reversing mid-flight. CollapsibleCard is built on it.',
    guidelines: {
      doUse: [
        'Use Collapse for any section that expands and folds in place, or CollapsibleCard when you also need the header.',
        'Keep the content mounted inside it so the height glide can measure it.',
      ],
      avoid: [
        'Animating max-height or height with CSS transitions of your own.',
        'Nesting a Collapse inside a scrolling list row that already animates its height.',
      ],
    },
    importStatement: "import { Collapse } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/Collapse.tsx',
    keywords: ['collapse', 'accordion', 'height', 'expand', 'disclosure'],
    props: [
      {
        name: 'open',
        type: 'boolean',
        description:
          'Animates height + opacity via WAAPI (480ms open / 360ms close, cubic-bezier(0.16, 1, 0.3, 1)).',
      },
      {
        name: 'fade',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Pairs opacity fade with height reveal.',
      },
    ],
    playground: () => {
      const [expanded, setExpanded] = createSignal(true);
      return (
        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setExpanded((v) => !v)}>
              {expanded() ? 'Collapse accordion' : 'Expand accordion'}
            </Button>
            <Badge size="xs" tone="info" showIcon={false}>
              480ms / 360ms
            </Badge>
          </div>
          <div class="rounded-control bg-bg-subtle p-3">
            <div class="text-caption font-label text-fg-primary">WAAPI Collapse Surface</div>
            <Collapse open={expanded()}>
              <p class="m-0 pt-2 text-caption text-fg-secondary leading-relaxed">
                Measures live scrollHeight, animates height &amp; opacity smoothly on
                cubic-bezier(0.16, 1, 0.3, 1), and reverses mid-flight if toggled rapidly.
              </p>
            </Collapse>
          </div>
        </div>
      );
    },
  },
  {
    id: 'list-flip-animations',
    name: 'List & FLIP (createFlipList & Cascade)',
    section: 'animations',
    status: 'canonical',
    summary:
      'Layout-preserving FLIP list choreography (createFlipList) for smooth adds, removes, and reorders, plus staggered row cascade.',
    guidelines: {
      doUse: [
        'Use createFlipList when rows are added, removed or reordered, so the others glide into place.',
        'Use Cascade for a short staggered entrance when a list first appears.',
      ],
      avoid: [
        'Cascading long lists or every re-render: the stagger should play once.',
        'Mixing FLIP with a second transform animation on the same rows.',
      ],
    },
    importStatement: "import { createFlipList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/flip.ts',
    keywords: ['flip', 'list', 'reorder', 'stagger', 'cascade', 'add', 'remove'],
    props: [
      {
        name: 'spring',
        type: 'SpringPresetName',
        defaultValue: '"soft"',
        description: 'Spring preset driving sibling position glides.',
      },
      {
        name: 'data-flip-item',
        type: 'string (attribute)',
        description: 'Marks each keyed child element tracked by the FLIP observer.',
      },
    ],
    playground: () => {
      let nextId = 5;
      const [items, setItems] = createSignal([
        { id: 'a', label: 'WorkspaceShell', tag: 'layout' },
        { id: 'b', label: 'GlassPopover', tag: 'overlay' },
        { id: 'c', label: 'TagChipInput', tag: 'forms' },
        { id: 'd', label: 'SectionCard', tag: 'display' },
      ]);
      const flipRef = createFlipList({ spring: 'soft' });

      const addItem = () => {
        const id = `item-${nextId++}`;
        setItems((prev) => [{ id, label: `New Primitive #${nextId - 1}`, tag: 'added' }, ...prev]);
      };
      const shuffle = () => {
        setItems((prev) => [...prev].sort(() => Math.random() - 0.5));
      };
      const removeItem = (id: string) => {
        setItems((prev) => prev.filter((item) => item.id !== id));
      };

      return (
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              leadingIcon={<Plus class="w-3.5 h-3.5" />}
              onClick={addItem}
            >
              Prepend item
            </Button>
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Sparkles class="w-3.5 h-3.5" />}
              onClick={shuffle}
            >
              Shuffle order
            </Button>
          </div>
          <div ref={flipRef} class="flex flex-col gap-1.5">
            <For each={items()}>
              {(item) => (
                <div
                  data-flip-item={item.id}
                  class="flex items-center justify-between gap-2 rounded-row bg-bg-subtle px-3 py-2 text-caption text-fg-primary"
                >
                  <div class="flex items-center gap-2">
                    <span class="font-label">{item.label}</span>
                    <Badge size="xs" tone="neutral" showIcon={false}>
                      {item.tag}
                    </Badge>
                  </div>
                  <Button
                    size="xs"
                    variant="ghost"
                    iconOnly
                    ariaLabel={`Remove ${item.label}`}
                    onClick={() => removeItem(item.id)}
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </Button>
                </div>
              )}
            </For>
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'Row Cascade Stagger (.ura-cascade-row)',
        description: '28ms per-row stagger used in menus and lists on entrance.',
        render: () => {
          const [key, setKey] = createSignal(0);
          return (
            <div class="flex flex-col gap-2.5">
              <Button size="xs" variant="secondary" onClick={() => setKey((k) => k + 1)}>
                Replay cascade
              </Button>
              {/* A new key each click (never falsy, "0" included) remounts the rows, so the cascade plays again. */}
              <Show when={`replay-${key()}`} keyed>
                <div class="flex flex-col gap-1.5">
                  <For each={[0, 1, 2, 3]}>
                    {(idx) => (
                      <div
                        class="ura-cascade-row rounded-row bg-bg-subtle px-3 py-1.5 text-caption text-fg-secondary"
                        style={{ '--ura-row-i': String(idx) }}
                      >
                        Cascaded row #{idx + 1} (delay {30 + idx * 28}ms)
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        },
      },
    ],
  },
  {
    id: 'spring-physics',
    name: 'Springs & Press Physics',
    section: 'animations',
    status: 'canonical',
    summary:
      'All 6 named SPRING_PRESETS mirrored to --ura-spring-* CSS tokens so JS WAAPI and CSS transitions share one physical curve.',
    guidelines: {
      doUse: [
        'Pick one of the named SPRING_PRESETS, or its --ura-spring-* token in CSS, for any motion.',
        'Use the snappy preset for presses and toggles and the soft one for panels.',
      ],
      avoid: [
        'Inventing a new easing curve or duration in a component.',
        'Running springs when reduced motion is on; the shared helpers already turn them off.',
      ],
    },
    importStatement: "import { motionAnimate, SPRING_PRESETS } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/springs.ts',
    keywords: ['spring', 'snappy', 'popover', 'soft', 'pane', 'expand', 'exit', 'physics'],
    props: [
      {
        name: 'snappy',
        type: '220ms · bounce 0.14',
        description: 'Direct button press rebound, checkboxes, icon toggles.',
      },
      {
        name: 'popover',
        type: '300ms · bounce 0.18',
        description: 'Origin-blooming popovers and menus.',
      },
      {
        name: 'soft',
        type: '300ms · bounce 0.08',
        description: 'Sliding indicators (Tabs, Pagination, RadioRowList, ChoiceCardGrid, FLIP).',
      },
      {
        name: 'pane',
        type: '380ms · bounce 0',
        description: 'Workspace split panes and drawers (zero overshoot).',
      },
      {
        name: 'expand / exit',
        type: '340ms / 240ms · bounce 0',
        description: 'Accordions and smooth exits.',
      },
    ],
    playground: () => {
      const [flipped, setFlipped] = createSignal(false);
      const puckRefs: Partial<Record<SpringPresetName, HTMLDivElement>> = {};

      const triggerOne = (name: SpringPresetName, toEnd: boolean) => {
        const el = puckRefs[name];
        if (!el) return;
        const from = toEnd ? 'translate3d(0px, 0, 0)' : 'translate3d(180px, 0, 0)';
        const to = toEnd ? 'translate3d(180px, 0, 0)' : 'translate3d(0px, 0, 0)';
        void motionAnimate(el, { transform: [from, to] }, { spring: name, settle: 'keep' });
      };

      const triggerAll = () => {
        const next = !flipped();
        setFlipped(next);
        for (const name of SPRING_NAMES) {
          triggerOne(name, next);
        }
      };

      return (
        <div class="flex flex-col gap-3">
          <div class="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={triggerAll}>
              Run all 6 springs
            </Button>
            <span class="text-caption text-fg-muted">
              Click to compare overshoot &amp; settle speed side-by-side.
            </span>
          </div>
          <div class="flex flex-col gap-2">
            <For each={SPRING_NAMES}>
              {(name) => {
                const preset = SPRING_PRESETS[name];
                return (
                  <div class="flex items-center gap-3 rounded-row bg-bg-subtle px-3 py-2">
                    <div class="ura-kit-anim-label shrink-0">
                      <div class="text-caption font-label text-fg-primary">{name}</div>
                      <div class="font-code text-caption text-fg-muted">
                        {Math.round(preset.visualDuration * 1000)}ms · b={preset.bounce}
                      </div>
                    </div>
                    <div class="relative flex-1 h-6 rounded-pill bg-element-fill-rest flex items-center px-1 overflow-hidden">
                      <div
                        ref={(el) => {
                          puckRefs[name] = el;
                        }}
                        class="w-4 h-4 rounded-pill bg-accent-solid will-change-transform"
                      />
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      );
    },
  },
  {
    id: 'orbital-spinner',
    name: 'OrbitalIconSpinner',
    section: 'animations',
    status: 'canonical',
    summary:
      '28×28 SVG whip-spinning dash arc + counter-orbiting dot with generous inner clearance wrapping Hugeicons <BrainIcon /> for live thinking states.',
    guidelines: {
      doUse: [
        'Use it only for live thinking states, such as a running Thought block.',
        'Swap it for the static icon as soon as the work ends.',
      ],
      avoid: [
        'Using it as a general loading spinner for buttons or pages.',
        'Showing more than one at a time in the same row.',
      ],
    },
    importStatement:
      "import { OrbitalIconSpinner } from '../primitives';\nimport { BrainIcon } from '../primitives/icon';",
    sourcePath: 'packages/ui/src/primitives/motion/OrbitalIconSpinner.tsx',
    keywords: ['spinner', 'orbital', 'thinking', 'loading', 'brain'],
    props: [
      {
        name: 'active',
        type: 'boolean',
        description: 'Renders the orbiting SVG arcs and pulses the inner icon.',
      },
      {
        name: 'children',
        type: 'JSX.Element',
        description: 'Center icon (canonical thinking icon: <BrainIcon />).',
      },
    ],
    playground: () => {
      const [spinning, setSpinning] = createSignal(true);
      return (
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
          <div class="flex items-center gap-2.5">
            <OrbitalIconSpinner active={spinning()}>
              <BrainIcon class="w-3.5 h-3.5" />
            </OrbitalIconSpinner>
            <span class="text-caption font-label text-fg-primary">
              {spinning() ? 'Thinking through layout invariants…' : 'Thought completed'}
            </span>
          </div>
          <Switch
            ariaLabel="Toggle orbital spinner"
            label="Active"
            checked={spinning()}
            onChange={setSpinning}
          />
        </div>
      );
    },
  },
];
