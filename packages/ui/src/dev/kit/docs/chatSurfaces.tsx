import { createSignal, For, flush } from 'solid-js';
import { EffortDial } from '../../../components/chat/composer/EffortDial';
import { EffortPanel } from '../../../components/chat/composer/EffortPopover';
import { Button, ChatBubble, motionAnimate } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

/** Kit pages for the chat surface polish: the message bubble, the composer's line growth and the effort dial. */
export const chatSurfaceDocs: readonly ComponentDocEntry[] = [
  {
    id: 'chat-bubble',
    name: 'ChatBubble',
    section: 'display',
    status: 'canonical',
    summary:
      "The bubble around the person's own messages: subtle fill, hairline border and 16px corners, with the bottom right corner tightened to 4px so it reads as a speech bubble. Claude's replies have no bubble.",
    guidelines: {
      doUse: [
        "Use ChatBubble for the person's own messages: their prompts, queued steers and side chat prompts.",
        'Leave layout to the caller: alignment, max width and the meta row sit outside the bubble.',
      ],
      avoid: [
        "Putting Claude's replies in a bubble: they stay plain transcript text.",
        'Styling a div as a bubble by hand.',
        'The tail on a bubble drawn with DashedOutline, which needs one radius on every corner: pass tail={false}.',
      ],
    },
    importStatement: "import { ChatBubble } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/ChatBubble.tsx',
    keywords: ['chat', 'bubble', 'message', 'speech', 'prompt', 'tail'],
    props: [
      {
        name: 'tail',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Tightens the bottom end corner to --ura-chat-tail-corner (4px).',
      },
    ],
    playground: () => (
      <div class="flex flex-col gap-3">
        <div class="self-end max-w-4/5">
          <ChatBubble>Can you make the composer shorter so it grows as I type?</ChatBubble>
        </div>
        <p class="m-0 self-start max-w-4/5 text-body text-fg-primary">
          Claude's reply sits on the canvas as plain text, with no bubble.
        </p>
        <div class="self-end max-w-4/5">
          <ChatBubble tail={false}>
            A bubble without the tail, for a dashed queued steer.
          </ChatBubble>
        </div>
      </div>
    ),
  },
  {
    id: 'composer-grow',
    name: 'Composer line growth',
    section: 'animations',
    status: 'canonical',
    summary:
      'The message box starts one line tall (42px) and eases to its new height over 180ms each time a line is added or removed, up to 160px, then scrolls.',
    guidelines: {
      doUse: [
        'Let the box size itself to its text; the frame around it eases from the old height to the new one and clips the line coming in or out.',
        'Keep the motion short (180ms, expo-out) so typing never waits on it; reduced motion jumps straight to the new height.',
      ],
      avoid: [
        'Fixed composer heights or min-heights taller than one line.',
        'CSS height transitions on the editor itself: its height is auto, so they never run.',
      ],
    },
    importStatement:
      "import { ComposerInlineEditor } from '../components/chat/composer/ComposerInlineEditor';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerInlineEditor.tsx',
    keywords: ['composer', 'grow', 'height', 'autogrow', 'textarea', 'line'],
    playground: () => {
      const [lines, setLines] = createSignal(1);
      let frame: HTMLDivElement | undefined;
      let box: HTMLDivElement | undefined;
      const change = (next: number): void => {
        if (!frame || !box) return;
        const from = box.offsetHeight;
        setLines(next);
        // Solid queues the DOM update; flush it so the second read sees the new height.
        flush();
        const to = box.offsetHeight;
        if (from !== to) {
          motionAnimate(
            frame,
            { height: [`${from}px`, `${to}px`] },
            { duration: 0.18, interruptFromCurrent: true },
          );
        }
      };
      return (
        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => change(Math.min(6, lines() + 1))}>
              Add a line
            </Button>
            <Button size="sm" variant="ghost" onClick={() => change(Math.max(1, lines() - 1))}>
              Remove a line
            </Button>
          </div>
          <div
            ref={frame}
            class="overflow-clip rounded-panel border border-solid border-border-subtle bg-bg-elevated"
          >
            <div ref={box} class="px-4 py-3 text-body text-fg-primary leading-normal">
              <For each={Array.from({ length: lines() }, (_, i) => i)}>
                {(i) => <div>{i === 0 ? 'Ask anything' : `Line ${i + 1} of the message`}</div>}
              </For>
            </div>
          </div>
        </div>
      );
    },
  },
  {
    id: 'effort-dial',
    name: 'Effort dial',
    section: 'animations',
    status: 'canonical',
    summary:
      "The narrow composer's effort mark: five arc segments on an open 240° sweep. Each level lights one more segment in its tone, one after another; Default lights none and shows a centre dot.",
    guidelines: {
      doUse: [
        'Show it in place of the effort label when the composer is narrow; the trigger keeps the level in its accessible name.',
      ],
      avoid: ["A full ring: that is the context meter's shape, and the two would read alike."],
    },
    importStatement: "import { EffortDial } from '../components/chat/composer/EffortDial';",
    sourcePath: 'packages/ui/src/components/chat/composer/EffortDial.tsx',
    keywords: ['effort', 'reasoning', 'dial', 'gauge', 'level', 'composer'],
    props: [
      {
        name: 'level',
        type: 'number',
        description: 'Effort index, 0 (Default) to 5 (Max).',
      },
    ],
    playground: () => {
      const tones = [
        'ura-cmp-tone-muted',
        'ura-cmp-tone-sky',
        'ura-cmp-tone-emerald',
        'ura-cmp-tone-emerald',
        'ura-cmp-tone-cyan',
        'ura-cmp-tone-sky',
      ];
      const names = ['Default', 'Low', 'Medium', 'High', 'XHigh', 'Max'];
      return (
        <div class="flex flex-wrap items-center gap-4">
          <For each={names}>
            {(name, i) => (
              <div class={`flex flex-col items-center gap-1.5 ${tones[i()]}`}>
                <EffortDial level={i()} />
                <span class="text-caption text-fg-muted">{name}</span>
              </div>
            )}
          </For>
        </div>
      );
    },
  },
  {
    id: 'effort-slider',
    name: 'Effort slider',
    section: 'animations',
    status: 'canonical',
    summary:
      "The effort popover's slider takes the model's own levels (Low to Max, or fewer). With a known default the thumb rests on it and its stop says def. With no known default the bar shows only its stops and the Default button in the header is on until a level is picked; pressing it clears the pick.",
    guidelines: {
      doUse: [
        'Pass defaultValue only when the model or profile names a real default level.',
        "Pass the model's own levels, so a model with three levels shows three stops.",
      ],
      avoid: [
        'Guessing a default (such as Medium) when the backend names none.',
        'Giving Default a stop. It is not a level, and at the left end it would stand where None belongs.',
      ],
    },
    importStatement: "import { EffortPanel } from '../components/chat/composer/EffortPopover';",
    sourcePath: 'packages/ui/src/components/chat/composer/EffortPopover.tsx',
    keywords: ['effort', 'reasoning', 'slider', 'default'],
    playground: () => {
      const levels = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
      const [known, setKnown] = createSignal<string | undefined>(undefined);
      const [unknown, setUnknown] = createSignal<string | undefined>(undefined);
      const [few, setFew] = createSignal<string | undefined>(undefined);
      const panel =
        'flex flex-col gap-2 rounded-panel border border-border-subtle bg-bg-elevated p-3';
      return (
        <div class="grid max-w-md gap-4">
          <div class="flex flex-col gap-1">
            <span class="text-caption text-fg-muted">Known default (Medium)</span>
            <div class={panel}>
              <EffortPanel
                levels={levels}
                defaultValue="medium"
                value={known()}
                onChange={setKnown}
              />
            </div>
          </div>
          <div class="flex flex-col gap-1">
            <span class="text-caption text-fg-muted">No known default</span>
            <div class={panel}>
              <EffortPanel levels={levels} value={unknown()} onChange={setUnknown} />
            </div>
          </div>
          <div class="flex flex-col gap-1">
            <span class="text-caption text-fg-muted">A model with three levels</span>
            <div class={panel}>
              <EffortPanel levels={['low', 'medium', 'high']} value={few()} onChange={setFew} />
            </div>
          </div>
        </div>
      );
    },
  },
];
