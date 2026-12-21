import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { SideChatComposer } from '../../../components/chat/SideChatComposer';
import { SideChatModelCapsule } from '../../../components/chat/SideChatModelCapsule';
import { SideChatPane } from '../../../components/chat/SideChatPane';
import { SubagentSideChatPane } from '../../../features/subagents/SubagentSideChatPane';
import type { PassageAnchor } from '../../../lib/passage-anchor';
import { createSideModelSelection } from '../../../lib/side-thread';
import { SegmentedControl, toast } from '../../../primitives';
import { createKitSideThreadStore, type KitSideChatSeed } from '../side-chat-demo';
import type { ComponentDocEntry } from '../types';
import {
  KIT_PROFILES,
  type KitSubagentState,
  kitApprovals,
  kitChatSession,
  kitRuns,
} from './inspector';

/** A passage quoted from the main chat, as the quote pane receives it. */
const KIT_ANCHOR: PassageAnchor = {
  messageId: 'kit-message-1',
  revision: 1,
  partOrdinal: 0,
  utf16Start: 0,
  utf16End: 74,
  text: 'The context ring turns amber at 80% so there is room to compact before a refusal.',
  prefix: '',
  suffix: '',
};

/**
 * The right pane as the app lays it out: a 400px column beside a stand-in main chat, so a pane reads
 * at the size it has in a real window. The pane fills the column's height like a split pane does.
 */
function SidePaneFrame(props: { readonly children: JSX.Element }): JSX.Element {
  return (
    <div class="ura-kit-frame-h-560 flex w-full min-w-0 overflow-hidden rounded-panel border border-solid border-border-subtle bg-bg-canvas">
      <div aria-hidden="true" class="flex-1 min-w-0 flex flex-col justify-end gap-3 p-4">
        <div class="self-end ura-kit-stub-short h-10 rounded-panel bg-bg-elevated" />
        <div class="flex flex-col gap-2">
          <div class="w-full h-2.5 rounded-control bg-bg-subtle" />
          <div class="ura-kit-stub-long h-2.5 rounded-control bg-bg-subtle" />
          <div class="ura-kit-stub-short h-2.5 rounded-control bg-bg-subtle" />
        </div>
        <div class="w-full h-composer-min rounded-panel border border-solid border-border-subtle bg-bg-elevated" />
      </div>
      <div class="ura-kit-side-pane shrink-0 flex flex-col min-h-0 h-full overflow-hidden border-l border-solid border-border-subtle bg-bg-surface">
        {props.children}
      </div>
    </div>
  );
}

/** A side thread for one preview; a new one each time the seed changes, disposed on unmount. */
function useKitStore(seed: () => KitSideChatSeed) {
  const store = createMemo(() => createKitSideThreadStore(seed()));
  let last: ReturnType<typeof store> | undefined;
  const current = () => {
    const next = store();
    if (last && last !== next) last.dispose();
    last = next;
    return next;
  };
  onCleanup(() => last?.dispose());
  return current;
}

function QuotePaneDemo(): JSX.Element {
  const session = kitChatSession();
  const [key, setKey] = createSignal(0);
  const store = useKitStore(() => {
    key();
    return 'empty';
  });
  return (
    <SidePaneFrame>
      <Show when={store()} keyed>
        {(s) => (
          <SideChatPane
            store={s}
            variant="quote"
            anchor={KIT_ANCHOR}
            session={session}
            onPromote={() => toast.info('Promoted to a session')}
            onDiscard={() => {
              toast.info('Discarded the side thread');
              setKey((n) => n + 1);
            }}
            onClear={() => setKey((n) => n + 1)}
          />
        )}
      </Show>
    </SidePaneFrame>
  );
}

function ParallelPaneDemo(props: { readonly seed: KitSideChatSeed }): JSX.Element {
  const session = kitChatSession();
  const [key, setKey] = createSignal(0);
  const store = useKitStore(() => {
    key();
    return props.seed;
  });
  return (
    <SidePaneFrame>
      <Show when={store()} keyed>
        {(s) => (
          <SideChatPane
            store={s}
            variant="parallel"
            session={session}
            onPromote={() => toast.info('Promoted to a session')}
            onClear={() => setKey((n) => n + 1)}
            onNewThread={() => setKey((n) => n + 1)}
          />
        )}
      </Show>
    </SidePaneFrame>
  );
}

function SubagentPaneDemo(props: { readonly state: KitSubagentState }): JSX.Element {
  const baseMs = Date.now();
  const runs = () => kitRuns(props.state, baseMs);
  const [active, setActive] = createSignal<string | null>(null);
  return (
    <SidePaneFrame>
      <SubagentSideChatPane
        runs={runs()}
        activeRunId={active()}
        profiles={KIT_PROFILES}
        pendingApprovals={kitApprovals(props.state)}
        onSelectRun={setActive}
        onRespondApproval={(_id, decision) =>
          toast.info(decision === 'allow_once' ? 'Allowed once' : 'Declined')
        }
        onAbort={() => toast.warning('Stop clicked')}
        onRetry={() => toast.info('Retry clicked')}
        onSendFollowUp={(_run, message) => toast.info(`Steered: ${message}`)}
      />
    </SidePaneFrame>
  );
}

type ComposerVariant = 'quote' | 'parallel' | 'worker';

function ComposerDemo(props: {
  readonly variant: ComposerVariant;
  readonly running: boolean;
}): JSX.Element {
  const session = kitChatSession();
  const selection = createSideModelSelection({ route: 'acp', effort: 'medium' });
  const [value, setValue] = createSignal('');
  const placeholder = () =>
    props.variant === 'quote'
      ? 'Ask about this passage'
      : props.variant === 'worker'
        ? 'Steer the subagent'
        : 'Ask in a side thread';
  return (
    <div class="ura-kit-side-pane flex flex-col gap-2 rounded-panel border border-solid border-border-subtle bg-bg-surface p-3">
      <SideChatComposer
        variant={props.variant}
        value={value()}
        placeholder={placeholder()}
        label={placeholder()}
        canSend={value().trim().length > 0}
        busy={props.running}
        showStop={props.running}
        hint={props.variant === 'worker' ? 'Esc to stop' : undefined}
        note={props.variant === 'quote' ? 'Side answers stay in this thread' : undefined}
        capsule={
          props.variant === 'parallel' ? (
            <SideChatModelCapsule session={session} selection={selection} />
          ) : undefined
        }
        attachLabel={props.variant === 'parallel' ? 'Attach' : undefined}
        onAttachFile={(file) => toast.info(`Attached ${file.name}`)}
        onInput={setValue}
        onSubmit={() => {
          toast.info(`Sent: ${value()}`);
          setValue('');
        }}
        onStop={() => toast.warning('Stop clicked')}
        onEscape={() => toast.info('Escape pressed')}
      />
    </div>
  );
}

const SIDE_CHAT_SOURCE = 'packages/ui/src/components/chat/SideChatPane.tsx';

export const sideChatDocs: readonly ComponentDocEntry[] = [
  {
    id: 'side-chat-quote-pane',
    name: 'SideChatPane (quote)',
    section: 'chat',
    status: 'canonical',
    summary:
      'The side chat you open from a passage quoted in the main chat. It runs on its own engine thread, so the main chat keeps going. The header reads "Quick question" with a From Main chip, the quoted passage sits in a card above the answers, and Promote to session or Discard decide what happens to it. In this kit a send gets a short canned reply.',
    guidelines: {
      doUse: [
        'Open it from a passage quote, with the passage as anchor, so the first send carries it.',
        'Keep its answers here; Promote to session is how they reach the main list.',
      ],
      avoid: [
        'Sending the quote again on later turns; only the first send carries it.',
        'Opening it without an anchor; that is the parallel pane.',
      ],
    },
    importStatement: "import { SideChatPane } from '../components/chat/SideChatPane';",
    sourcePath: SIDE_CHAT_SOURCE,
    props: [
      {
        name: 'store',
        type: 'SideThreadStore',
        description: 'The side thread: turns, streaming, stop, retry.',
      },
      { name: 'variant', type: "'quote' | 'parallel'", description: '"quote" for this pane.' },
      {
        name: 'anchor',
        type: 'PassageAnchor | null',
        description: 'The passage quoted from the main chat.',
      },
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Read-only: harness names and the model the side thread starts from.',
      },
      {
        name: 'onPromote',
        type: '() => void',
        description: 'Turns the side thread into a session in the list.',
      },
      { name: 'onDiscard', type: '() => void', description: 'Drops the side thread.' },
      {
        name: 'onClear',
        type: '() => void',
        description: 'Starts the pane over on a fresh thread.',
      },
    ],
    playground: () => <QuotePaneDemo />,
    keywords: [
      'side chat',
      'quote',
      'quick question',
      'passage',
      'promote',
      'discard',
      'side thread',
    ],
  },
  {
    id: 'side-chat-parallel-pane',
    name: 'SideChatPane (parallel)',
    section: 'chat',
    status: 'canonical',
    summary:
      'A side thread you open from the + menu, beside the main chat. It has the thread title and a Side thread chip, its own model and effort capsule, attachments, and the same thinking and tool rows as the main chat. You can open more than one. In this kit a send streams a short canned reply.',
    guidelines: {
      doUse: [
        'Give each parallel pane its own SideThreadStore; they never share a thread.',
        'Let its capsule change only this pane; the main composer keeps its own model.',
      ],
      avoid: ['Using it for a question about one passage; the quote pane carries the quote.'],
    },
    importStatement: "import { SideChatPane } from '../components/chat/SideChatPane';",
    sourcePath: SIDE_CHAT_SOURCE,
    props: [
      { name: 'store', type: 'SideThreadStore', description: 'This pane’s own side thread.' },
      { name: 'variant', type: "'quote' | 'parallel'", description: '"parallel" for this pane.' },
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Catalog for the capsule and the starting model.',
      },
      { name: 'onNewThread', type: '() => void', description: 'New side thread.' },
      {
        name: 'onPromote',
        type: '() => void',
        description: 'Turns the side thread into a session.',
      },
      { name: 'onClear', type: '() => void', description: 'Starts the pane over.' },
    ],
    playground: () => {
      const [seed, setSeed] = createSignal<KitSideChatSeed>('answered');
      return (
        <div class="flex w-full flex-col items-center gap-4">
          <SegmentedControl
            ariaLabel="Thread"
            compact
            value={seed()}
            onChange={(value) => setSeed(value as KitSideChatSeed)}
            options={[
              { value: 'answered', label: 'With an answer' },
              { value: 'empty', label: 'New thread' },
            ]}
          />
          <Show when={seed()} keyed>
            {(s) => <ParallelPaneDemo seed={s} />}
          </Show>
        </div>
      );
    },
    keywords: ['side chat', 'parallel', 'side thread', 'second chat', 'capsule', 'attachments'],
  },
  {
    id: 'subagent-side-chat-pane',
    name: 'SubagentSideChatPane',
    section: 'chat',
    status: 'canonical',
    summary:
      'A subagent run in the side pane, in the same conversation layout as the other side chats. The worker header and step bar stay at the top, the live step shimmers, the steps fold into a "Used N tools" card, the result reads as markdown, a permission waits in place, and the composer steers the run.',
    guidelines: {
      doUse: [
        'Open it from the subagent card in the Inspector or the chat.',
        'Let the step card open while the run works and fold once it settles.',
      ],
      avoid: ['Answering a permission for the subagent anywhere but its own gate.'],
    },
    importStatement:
      "import { SubagentSideChatPane } from '../features/subagents/SubagentSideChatPane';",
    sourcePath: 'packages/ui/src/features/subagents/SubagentSideChatPane.tsx',
    props: [
      {
        name: 'runs',
        type: 'readonly SubagentRunState[]',
        description: 'The thread’s subagent runs.',
      },
      {
        name: 'activeRunId',
        type: 'string | null',
        description: 'The run to show; the newest when null.',
      },
      {
        name: 'profiles',
        type: 'readonly SubagentProfile[]',
        description: 'Names and roles for the header.',
      },
      {
        name: 'pendingApprovals',
        type: 'readonly PendingApprovalItem[]',
        description: 'Permissions a run waits on.',
      },
      { name: 'onSendFollowUp', type: '(run, message) => void', description: 'Steers the run.' },
      { name: 'onAbort / onRetry', type: '(run) => void', description: 'Stop or retry the run.' },
    ],
    playground: () => {
      const [state, setState] = createSignal<KitSubagentState>('busy');
      return (
        <div class="flex w-full flex-col items-center gap-4">
          <SegmentedControl
            ariaLabel="Subagents"
            compact
            value={state()}
            onChange={(value) => setState(value as KitSubagentState)}
            options={[
              { value: 'busy', label: 'Running, one needs you' },
              { value: 'done', label: 'All finished' },
              { value: 'none', label: 'None yet' },
            ]}
          />
          <Show when={state()} keyed>
            {(s) => <SubagentPaneDemo state={s} />}
          </Show>
        </div>
      );
    },
    keywords: ['subagent', 'side chat', 'worker', 'steer', 'steps', 'used tools', 'approval'],
  },
  {
    id: 'side-chat-composer',
    name: 'SideChatComposer',
    section: 'chat',
    status: 'canonical',
    summary:
      'The composer every side chat uses, in the main composer’s shell. Quote is compact with a 28px send and a note that side answers stay in the thread. Parallel adds the attach pill and the model capsule with a 32px send. Worker steers a subagent and shows "Esc to stop". While a turn runs, send becomes the Stop pill.',
    guidelines: {
      doUse: [
        'Pick the variant from the pane it sits in.',
        'Pass showStop while the side thread has an open turn.',
      ],
      avoid: ['Building a new composer for a side pane; use this one.'],
    },
    importStatement: "import { SideChatComposer } from '../components/chat/SideChatComposer';",
    sourcePath: 'packages/ui/src/components/chat/SideChatComposer.tsx',
    props: [
      {
        name: 'variant',
        type: "'quote' | 'parallel' | 'worker'",
        description: 'Which pane it is in.',
      },
      { name: 'value / onInput', type: 'string / (value) => void', description: 'The draft.' },
      { name: 'canSend', type: 'boolean', description: 'Enables send.' },
      {
        name: 'showStop / onStop',
        type: 'boolean / () => void',
        description: 'Swaps send for Stop while a turn runs.',
      },
      { name: 'note / hint', type: 'string', description: 'Line under the box, or the key hint.' },
      { name: 'capsule', type: 'JSX.Element', description: 'The model capsule (parallel).' },
      {
        name: 'onAttachFile',
        type: '(file: File) => void',
        description: 'Shows the attach pill when given an attachLabel.',
      },
    ],
    playground: () => {
      const [variant, setVariant] = createSignal<ComposerVariant>('parallel');
      const [running, setRunning] = createSignal(false);
      return (
        <div class="flex w-full flex-col items-center gap-4">
          <div class="flex flex-wrap justify-center gap-3">
            <SegmentedControl
              ariaLabel="Variant"
              compact
              value={variant()}
              onChange={(value) => setVariant(value as ComposerVariant)}
              options={[
                { value: 'quote', label: 'Quote' },
                { value: 'parallel', label: 'Parallel' },
                { value: 'worker', label: 'Subagent' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Turn"
              compact
              value={running() ? 'running' : 'idle'}
              onChange={(value) => setRunning(value === 'running')}
              options={[
                { value: 'idle', label: 'Idle' },
                { value: 'running', label: 'Running' },
              ]}
            />
          </div>
          <Show when={`${variant()}:${running()}`} keyed>
            {(k) => (
              <ComposerDemo
                variant={k.split(':')[0] as ComposerVariant}
                running={k.endsWith(':true')}
              />
            )}
          </Show>
        </div>
      );
    },
    keywords: ['side chat', 'composer', 'send', 'stop', 'steer', 'quote', 'parallel'],
  },
  {
    id: 'side-chat-model-capsule',
    name: 'SideChatModelCapsule',
    section: 'chat',
    status: 'canonical',
    summary:
      'The model and effort capsule of a parallel side chat. It is the main composer’s capsule with the same picker and effort menu, but it reads and changes only its own pane’s selection, so a side thread can run on another model without touching the main chat.',
    guidelines: {
      doUse: ['Give each side pane its own SideModelSelection, seeded once from the main chat.'],
      avoid: ['Passing the main composer’s selection; changes would leak into the main chat.'],
    },
    importStatement:
      "import { SideChatModelCapsule } from '../components/chat/SideChatModelCapsule';",
    sourcePath: 'packages/ui/src/components/chat/SideChatModelCapsule.tsx',
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Read-only catalog: harnesses, favorites.',
      },
      {
        name: 'selection',
        type: 'SideModelSelection',
        description: 'This pane’s own model and effort.',
      },
      { name: 'models', type: 'ComposerModelSource', description: 'Optional model list source.' },
    ],
    playground: () => {
      const session = kitChatSession();
      const selection = createSideModelSelection({ route: 'acp', effort: 'medium' });
      return (
        <div class="flex items-center justify-center p-4">
          <SideChatModelCapsule session={session} selection={selection} />
        </div>
      );
    },
    keywords: ['side chat', 'model', 'effort', 'capsule', 'picker'],
  },
];
