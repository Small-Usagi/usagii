import { createSignal, onCleanup } from 'solid-js';
import { ComposerContextRing } from '../../../components/chat/composer/ComposerContextRing';
import {
  type ContextXRayCounts,
  type ContextXRayMode,
  ContextXRayPanel,
  ContextXRayPopover,
  xrayPercent,
  xraySlices,
} from '../../../components/chat/composer/ContextXRay';
import { Button } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

const RING_CIRCUMFERENCE = 50.27;
const WINDOW = 200_000;
const START: ContextXRayCounts = {
  system: 6_200,
  tools: 14_800,
  files: 38_500,
  messages: { lean: 9_000, full: 61_400 },
};

/** The breakdown, live: the ring opens it, Compact shrinks Messages, the toggle swaps lean and full. */
function ContextXRayDemo() {
  const [counts, setCounts] = createSignal<ContextXRayCounts>(START);
  const [mode, setMode] = createSignal<ContextXRayMode>('lean');
  const [compacting, setCompacting] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  let ring: HTMLButtonElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const compact = (): void => {
    setCompacting(true);
    timer = setTimeout(() => {
      setCounts((now) => ({ ...now, messages: { lean: 3_400, full: 7_900 } }));
      setCompacting(false);
    }, 1600);
  };
  const pct = () => xrayPercent(xraySlices(counts(), mode(), WINDOW).used, WINDOW);
  const shared = () => ({
    counts: counts(),
    contextWindow: WINDOW,
    mode: mode(),
    onModeChange: setMode,
    onCompact: compact,
    canCompact: counts().messages.full > 8_000,
    compacting: compacting(),
    estimated: true,
  });
  const panel =
    'ura-xray-card rounded-floating border border-border-subtle bg-bg-elevated p-3 shadow-floating';
  return (
    <div class="flex flex-wrap items-end gap-8">
      <div class="flex flex-col gap-2">
        <span class="text-caption text-fg-muted">From the composer's ring</span>
        <div class="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            ref={(el) => (ring = el)}
            ariaExpanded={open()}
            onClick={() => setOpen((now) => !now)}
            leadingIcon={
              <ComposerContextRing
                label={`${pct()}% of context used`}
                circumference={RING_CIRCUMFERENCE}
                dashOffset={RING_CIRCUMFERENCE * (1 - pct() / 100)}
              />
            }
          >
            {`${pct()}%`}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setCounts(START)}>
            Reset demo
          </Button>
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
              messages: { lean: 40_000, full: 128_000 },
            }}
            contextWindow={WINDOW}
            mode="full"
            onModeChange={() => undefined}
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
      "Pressing the composer's context ring opens this card. It shows the tokens used out of the model's window, one bar split by category, a row for each category and the free space. At the bottom, Compact runs /compact and the toggle switches Messages between the lean history a new model would get and the full history.",
    guidelines: {
      doUse: [
        "Feed it the engine's own counts from building the prompt: system prompt, tools, files and messages.",
        'Mark it Estimated until the provider reports usage for the turn.',
        'Keep the toggle in step with the lean or full replay setting.',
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
        description: 'system, tools and files tokens, and messages as { lean, full }.',
      },
      { name: 'contextWindow', type: 'number', description: "The model's context window." },
      {
        name: 'mode',
        type: "'lean' | 'full'",
        description: 'Which Messages count is shown; onModeChange switches it.',
      },
      {
        name: 'onCompact',
        type: '() => void',
        description: 'Optional. The same compaction as /compact; with canCompact and compacting.',
      },
      {
        name: 'estimated',
        type: 'boolean',
        description: 'Optional. Shows the Estimated tag while counts are local.',
      },
    ],
    playground: () => <ContextXRayDemo />,
    keywords: ['context', 'tokens', 'window', 'x-ray', 'breakdown', 'compact', 'lean', 'full'],
  },
];
