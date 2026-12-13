import type { JSX } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { Composer } from '../../../components/chat/Composer';
import { ComposerContextRing } from '../../../components/chat/composer/ComposerContextRing';
import { ComposerSendButton } from '../../../components/chat/composer/ComposerSendButton';
import type { GenUiQuotedReference } from '../../../features/genui/GenUiQuotePopover';
import { createChatSession } from '../../../lib/chat-session';
import type { ComposerStoragePort } from '../../../lib/composer-preferences';
import { createEngineIpc } from '../../../lib/engine-ipc';
import { RangeSlider, SegmentedControl } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

/**
 * The kit has no engine: every request fails, so the composer shows its offline, idle state. Each preview
 * keeps its composer settings in memory, starting empty, so it never reads or writes the app's saved ones.
 */
function kitChatSession() {
  let saved: string | null = null;
  const composerStorage: ComposerStoragePort = {
    load: () => saved,
    save: (preferences) => {
      saved = JSON.stringify(preferences);
    },
  };
  return createChatSession(
    createEngineIpc(async () => {
      throw new Error('The component kit has no engine.');
    }),
    { composerStorage },
  );
}

/** Same circumference the composer passes to its context ring (r = 8). */
const RING_CIRCUMFERENCE = 50.27;

const caption = (text: string): JSX.Element => (
  <span class="text-caption text-fg-muted">{text}</span>
);

type SendState = 'ready' | 'empty' | 'stop' | 'steer' | 'queue';

const SEND_STATES: readonly { value: SendState; label: string }[] = [
  { value: 'ready', label: 'Send' },
  { value: 'empty', label: 'Empty' },
  { value: 'stop', label: 'Stop' },
  { value: 'steer', label: 'Steer' },
  { value: 'queue', label: 'Queue' },
];

function SendButtonDemo(props: { readonly state: SendState }): JSX.Element {
  const running = () =>
    props.state === 'stop' || props.state === 'steer' || props.state === 'queue';
  return (
    <ComposerSendButton
      activeOpenTurnId={running() ? 'turn-kit' : null}
      isAcpUnavailable={false}
      canSendCurrent={props.state === 'ready'}
      canSendMidStream={props.state === 'steer' || props.state === 'queue'}
      effectiveMidStreamMode={props.state === 'queue' ? 'queue' : 'steer'}
      midStreamSending={false}
      onSendDraft={() => undefined}
      onStopActiveTurn={() => undefined}
      onSendMidStream={() => undefined}
    />
  );
}

export const chatDocs: readonly ComponentDocEntry[] = [
  {
    id: 'composer',
    name: 'Composer',
    section: 'chat',
    status: 'canonical',
    summary:
      'The chat composer: a rich draft field with @ file references, / commands and pasted images, over one toolbar row. The left group holds Attach, the Permissions pill and the context ring; the right group holds the Agent preset pill, the model and effort capsule, dictation and the Send button. Quoted GenUI blocks sit as inline chips at the top of the draft. Below the container width the Permissions and Agent preset pills fold into one menu. Shown here with no engine, so it sits idle on the fake harness.',
    importStatement: "import { Composer } from '../components/chat/Composer';",
    sourcePath: 'packages/ui/src/components/chat/Composer.tsx',
    guidelines: {
      doUse: [
        'One composer per chat surface, docked under the timeline.',
        'Pass quotedReferences to show GenUI block quotes as inline chips in the draft.',
        'Let the session own the draft, model, effort and send queue.',
      ],
      avoid: [
        'Nesting alerts or banners inside the input. Dock an InlineAlert above the shell instead.',
        'Adding a second send path. Mid-stream Steer and Queue already go through the Send button.',
      ],
    },
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Owns the draft, harness, model, effort, permissions and the active turn.',
      },
      {
        name: 'models',
        type: 'ComposerModelSource',
        description: 'Provider registry hooks for the model picker, owned by the shell.',
      },
      {
        name: 'contextSession / workspaceSession',
        type: 'ContextSession / WorkspaceSession',
        description: 'Feed the context ring and @ file references.',
      },
      {
        name: 'activeTurnSendMode',
        type: "'steer' | 'queue'",
        defaultValue: "'steer'",
        description: 'What Send does while a turn is running.',
      },
      {
        name: 'slashCommands',
        type: 'SlashCommandRegistry',
        description: 'The / command menu. Defaults to the shared registry.',
      },
      {
        name: 'quotedReferences',
        type: 'readonly GenUiQuotedReference[]',
        description:
          'GenUI block quotes shown as inline chips; hover or focus one to read its comment.',
      },
    ],
    playground: () => <Composer session={kitChatSession()} />,
    examples: [
      {
        title: 'With quoted GenUI blocks',
        description:
          'Quotes from GenUI blocks sit as chips at the top of the draft. Hover one to read its comment; they go out with the next send.',
        render: () => {
          const [quotes, setQuotes] = createSignal<readonly GenUiQuotedReference[]>([
            {
              id: 'q-1',
              blockId: 'block-chart',
              kind: 'chart',
              title: 'Weekly token spend',
              comment: 'Why did Thursday spike?',
            },
            {
              id: 'q-2',
              blockId: 'block-table',
              kind: 'table',
              title: 'Failing tests',
              comment: 'Start with the engine ones.',
            },
          ]);
          return (
            <Composer
              session={kitChatSession()}
              quotedReferences={quotes()}
              onRemoveQuotedReference={(id) => setQuotes((prev) => prev.filter((q) => q.id !== id))}
              onClearQuotedReferences={() => setQuotes([])}
            />
          );
        },
      },
    ],
    keywords: ['chat', 'input', 'prompt', 'send', 'message box'],
  },
  {
    id: 'composer-send-button',
    name: 'ComposerSendButton',
    section: 'chat',
    status: 'canonical',
    summary:
      "The composer's one action button. Idle it is a dark Send pill that turns accent on hover, disabled while the draft is empty. While a turn runs it becomes a red Stop, or, once the draft has text, an accent Steer or Queue button.",
    importStatement:
      "import { ComposerSendButton } from '../components/chat/composer/ComposerSendButton';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerSendButton.tsx',
    props: [
      {
        name: 'activeOpenTurnId',
        type: 'string | null',
        description: 'The running turn. Null shows Send.',
      },
      {
        name: 'canSendCurrent',
        type: 'boolean',
        description: 'Enables Send when the draft can go.',
      },
      {
        name: 'canSendMidStream',
        type: 'boolean',
        description: 'While a turn runs, swaps Stop for Steer or Queue.',
      },
      {
        name: 'effectiveMidStreamMode',
        type: "'steer' | 'queue'",
        description: 'Which mid-stream action the button takes.',
      },
      {
        name: 'onSendDraft / onStopActiveTurn / onSendMidStream',
        type: 'callbacks',
        description: 'Fired by Send, Stop, and Steer or Queue.',
      },
    ],
    playground: () => {
      const [state, setState] = createSignal<SendState>('ready');
      return (
        <div class="flex items-center gap-4">
          <SegmentedControl
            ariaLabel="Send button state"
            compact
            value={state()}
            onChange={setState}
            options={SEND_STATES}
          />
          <SendButtonDemo state={state()} />
        </div>
      );
    },
    examples: [
      {
        title: 'Every state',
        render: () => (
          <div class="flex items-center gap-6">
            <For each={SEND_STATES}>
              {(s) => (
                <div class="flex flex-col items-center gap-2">
                  <SendButtonDemo state={s.value} />
                  {caption(s.label)}
                </div>
              )}
            </For>
          </div>
        ),
      },
    ],
    keywords: ['send', 'stop', 'steer', 'queue'],
  },
  {
    id: 'composer-context-ring',
    name: 'ComposerContextRing',
    section: 'chat',
    status: 'canonical',
    summary:
      "A small ring on the left of the composer toolbar, beside the Permissions pill, that fills as the conversation uses up the model's context window. Its tooltip gives the exact count.",
    importStatement:
      "import { ComposerContextRing } from '../components/chat/composer/ComposerContextRing';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerContextRing.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Tooltip and accessible name.' },
      {
        name: 'circumference',
        type: 'number',
        description: 'Ring circumference; the composer passes 50.27.',
      },
      {
        name: 'dashOffset',
        type: 'number',
        description: 'circumference × (1 − used / 100).',
      },
    ],
    playground: () => {
      const [used, setUsed] = createSignal(42);
      return (
        <div class="flex items-center gap-4">
          <ComposerContextRing
            label={`${used()}% of context used`}
            circumference={RING_CIRCUMFERENCE}
            dashOffset={RING_CIRCUMFERENCE * (1 - used() / 100)}
          />
          <RangeSlider
            ariaLabel="Context used"
            label="Context used"
            value={used()}
            min={0}
            max={100}
            step={1}
            valueText={`${used()}%`}
            onChange={setUsed}
          />
        </div>
      );
    },
    keywords: ['context', 'tokens', 'window'],
  },
];
