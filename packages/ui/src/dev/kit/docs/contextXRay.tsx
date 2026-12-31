import { createSignal, onCleanup } from 'solid-js';
import { ComposerContextRing } from '../../../components/chat/composer/ComposerContextRing';
import {
  CONTEXT_RING_CIRCUMFERENCE,
  type ContextReplayMode,
  type ContextXRayCounts,
  ContextXRayPanel,
  ContextXRayPopover,
  xrayPercent,
  xrayTotals,
} from '../../../components/chat/composer/ContextXRay';
import { IconButton } from '../../../primitives';
import { RotateCcw } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

const WINDOW = 200_000;
const START: ContextXRayCounts = {
  system: 6_200,
  tools: 14_800,
  files: 38_500,
  messages: 9_000,
};

/** The breakdown, live: the ring opens it, Compact shrinks Messages, the toggle flips Summary and Full history. */
function ContextXRayDemo() {
  const [counts, setCounts] = createSignal<ContextXRayCounts>(START);
  const [mode, setMode] = createSignal<ContextReplayMode>('lean');
  const [compacting, setCompacting] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  let ring: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const compact = (): void => {
    setCompacting(true);
    timer = setTimeout(() => {
      setCounts((now) => ({ ...now, messages: 3_400 }));
      setCompacting(false);
    }, 1600);
  };
  const pct = () => xrayPercent(xrayTotals(counts(), WINDOW).used, WINDOW);
  const shared = () => ({
    counts: counts(),
    contextWindow: WINDOW,
    replayMode: mode(),
    onReplayModeChange: setMode,
    onCompact: compact,
    canCompact: counts().messages > 4_000,
    compacting: compacting(),
    onOpenInspector: () => undefined,
    estimated: true,
  });
  const panel =
    'ura-xray-card rounded-floating border border-border-subtle bg-bg-elevated p-3 shadow-floating';
  return (
    <div class="flex flex-wrap items-end gap-8">
      <div class="flex flex-col gap-2">
        <span class="text-caption text-fg-muted">From the composer's ring</span>
        <div class="flex items-center gap-3">
          <ComposerContextRing
            ref={(el) => (ring = el)}
            label={`${pct()}% of context used`}
            circumference={CONTEXT_RING_CIRCUMFERENCE}
            dashOffset={CONTEXT_RING_CIRCUMFERENCE * (1 - pct() / 100)}
            expanded={open()}
            onClick={() => setOpen((now) => !now)}
          />
          <IconButton
            size="sm"
            ariaLabel="Reset the demo"
            dataTooltip="Reset the demo"
            icon={<RotateCcw class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => setCounts(START)}
          />
        </div>
        <ContextXRayPopover
          {...shared()}
          open={open()}
          onClose={() => setOpen(false)}
          anchor={() => ring}
        />
      </div>
      <div class="flex flex-col gap-2">
        <span class="text-caption text-fg-muted">The card on its own</span>
        <div class={panel}>
          <ContextXRayPanel {...shared()} />
        </div>
      </div>
      <div class="flex flex-col gap-2">
        <span class="text-caption text-fg-muted">Over the window</span>
        <div class={panel}>
          <ContextXRayPanel
            counts={{
              system: 6_200,
              tools: 14_800,
              files: 96_000,
              messages: 128_000,
            }}
            contextWindow={WINDOW}
            replayMode="full"
            onReplayModeChange={() => undefined}
            onCompact={() => undefined}
          />
        </div>
      </div>
    </div>
  );
}

/** Kit page for the context breakdown popover. */
export const contextXRayDocs: readonly ComponentDocEntry[] = [
  {
    id: 'context-xray',
    name: 'ContextXRayPopover',
    section: 'chat',
    status: 'canonical',
    summary:
      "Pressing the composer's context ring opens this card. It shows the tokens used out of the model's window, one bar split by category, a row for each category and the free space. At the bottom, Compact runs /compact and the toggle flips the Summary or Full history replay setting, the same one as in Context & cache settings.",
    guidelines: {
      doUse: [
        "Feed it the engine's own counts from building the prompt: system prompt, tools, files and messages.",
        "Mark it Estimated until the provider reports usage for the turn; the composer reads both from the engine's context_usage rows.",
        'Bind the toggle to the replay setting, so it matches Context & cache settings.',
      ],
      avoid: [
        "Splitting the provider's single input total into categories by guesswork.",
        'Adding categories the engine cannot count.',
      ],
    },
    importStatement:
      "import { ContextXRayPopover } from '../components/chat/composer/ContextXRay';",
    sourcePath: 'packages/ui/src/components/chat/composer/ContextXRay.tsx',
    props: [
      {
        name: 'counts',
        type: 'ContextXRayCounts',
        description: 'Tokens for system, tools, files and messages.',
      },
      { name: 'contextWindow', type: 'number', description: "The model's context window." },
      {
        name: 'replayMode',
        type: "'lean' | 'full'",
        description: 'The Summary or Full history replay setting; onReplayModeChange flips it.',
      },
      {
        name: 'onCompact',
        type: '() => void',
        description: 'Optional. The same compaction as /compact; with canCompact and compacting.',
      },
      {
        name: 'onOpenInspector',
        type: '() => void',
        description: 'Optional. View Items, which opens the Context Items pane.',
      },
      {
        name: 'ComposerContextRing onClick / bare',
        type: '() => void / boolean',
        description: 'The ring is the button that opens the card; bare draws it inside the card.',
      },
      {
        name: 'estimated',
        type: 'boolean',
        description: 'Optional. Says Estimated beside the percentage while counts are local.',
      },
    ],
    playground: () => <ContextXRayDemo />,
    keywords: ['context', 'tokens', 'window', 'x-ray', 'breakdown', 'compact', 'summary', 'replay'],
  },
];
