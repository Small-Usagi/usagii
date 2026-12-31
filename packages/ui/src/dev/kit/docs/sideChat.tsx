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
      <div class="ura-kit-side-pane ura-kit-side-pane-edge shrink-0 flex flex-col min-h-0 h-full overflow-hidden bg-bg-surface">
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

function SideChatPaneDemo(props: {
  readonly seed: KitSideChatSeed;
  readonly quoted: boolean;
}): JSX.Element {
  const session = kitChatSession();
  const [key, setKey] = createSignal(0);
  const [anchor, setAnchor] = createSignal<PassageAnchor | null>(props.quoted ? KIT_ANCHOR : null);
  // Clear chat opens an empty conversation, not the sample answer again.
  const store = useKitStore(() => (key() === 0 ? props.seed : 'empty'));
  return (
    <SidePaneFrame>
      <Show when={store()} keyed>
        {(s) => (
          <SideChatPane
            store={s}
            anchor={anchor()}
            session={session}
            onPromote={() => toast.info('Promoted to a session')}
            onClear={() => {
              setAnchor(null);
              setKey((n) => n + 1);
            }}
            onRemoveQuote={() => setAnchor(null)}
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
      />
    </SidePaneFrame>
  );
}

function ComposerDemo(props: { readonly running: boolean }): JSX.Element {
  const session = kitChatSession();
  const selection = createSideModelSelection({ route: 'acp', effort: 'medium' });
  const [value, setValue] = createSignal('');
  const placeholder = 'Ask a side question…';
  return (
    <div class="ura-kit-side-pane flex flex-col gap-2 rounded-panel border border-solid border-border-subtle bg-bg-surface p-3">
      <SideChatComposer
        value={value()}
        placeholder={placeholder}
        label={placeholder}
        canSend={value().trim().length > 0}
        busy={props.running}
        showStop={props.running}
        note="Side answers stay in this thread"
        capsule={<SideChatModelCapsule session={session} selection={selection} />}
        attachLabel="Attach"
        onAttachFile={(file) => toast.info(`Attached ${file.name}`)}
        onInput={setValue}
        onSubmit={() => {
          toast.info(`Sent: ${value()}`);
          setValue('');
        }}
        onStop={() => toast.warning('Stop clicked')}
      />
    </div>
  );
}

const SIDE_CHAT_SOURCE = 'packages/ui/src/components/chat/SideChatPane.tsx';

export const sideChatDocs: readonly ComponentDocEntry[] = [
  {
    id: 'side-chat-pane',
    name: 'SideChatPane',
    section: 'side-chat',
    status: 'canonical',
    summary:
      'The Side chat beside the main chat. It runs on its own engine thread, so the main chat keeps going, and you can open more than one. It always has the full composer: attach, permissions, context and its own model and effort capsule. Opened from "By the way…" on a passage in the main chat, it pins that passage in a card on top, with Remove quote; the first send carries it. The header reads "Side chat" either way, with Promote to session and Clear chat. In this kit a send streams a short canned reply.',
    guidelines: {
      doUse: [
        'Give each Side chat tab its own SideThreadStore and its own quote; they never share a thread.',
        'Pass the passage as anchor when "By the way…" opens it, so the first send carries it.',
        'Keep its answers here; Promote to session is how they reach the main list.',
      ],
      avoid: [
        'Sending the quote again on later turns; only the first send carries it.',
        'A second pane or variant for quoted questions; the quote is an optional extra on this one.',
      ],
    },
    importStatement: "import { SideChatPane } from '../components/chat/SideChatPane';",
    sourcePath: SIDE_CHAT_SOURCE,
    props: [
      {
        name: 'store',
        type: 'SideThreadStore',
        description: 'This tab’s own side thread: turns, streaming, stop, retry.',
      },
      {
        name: 'anchor',
        type: 'PassageAnchor | null',
        description: 'Optional passage quoted from the main chat, pinned on top.',
      },
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Read-only catalog: harnesses, the capsule and the starting model.',
      },
      {
        name: 'onPromote',
        type: '() => void',
        description: 'Turns the side thread into a session in the list.',
      },
      {
        name: 'onClear',
        type: '() => void',
        description: 'Clear chat: starts over on a fresh thread and drops the quote.',
      },
      {
        name: 'onRemoveQuote',
        type: '() => void',
        description: 'Remove quote: unpins the passage and keeps the thread.',
      },
    ],
    playground: () => {
      const [seed, setSeed] = createSignal<KitSideChatSeed>('answered');
      const [quoted, setQuoted] = createSignal(true);
      return (
        <div class="flex w-full flex-col items-center gap-4">
          <div class="flex flex-wrap justify-center gap-3">
            <SegmentedControl
              ariaLabel="Quote"
              compact
              value={quoted() ? 'quote' : 'none'}
              onChange={(value) => setQuoted(value === 'quote')}
              options={[
                { value: 'quote', label: 'With a quote' },
                { value: 'none', label: 'No quote' },
              ]}
            />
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
          </div>
          <Show when={`${seed()}:${quoted()}`} keyed>
            {(k) => (
              <SideChatPaneDemo
                seed={k.split(':')[0] as KitSideChatSeed}
                quoted={k.endsWith(':true')}
              />
            )}
          </Show>
        </div>
      );
    },
    keywords: [
      'side chat',
      'by the way',
      'quote',
      'passage',
      'remove quote',
      'promote',
      'clear',
      'side thread',
      'second chat',
      'capsule',
      'attachments',
    ],
  },
  {
    id: 'subagent-side-chat-pane',
    name: 'SubagentSideChatPane',
    section: 'side-chat',
    status: 'canonical',
    summary:
      'A subagent run in the side pane, in the same conversation layout as the other side chats. The worker header and step bar stay at the top, the live step shimmers, the steps fold into a "Used N tools" card, and the result reads as markdown, oldest at the top and newest at the bottom. It has no composer: a subagent works from its own brief and hands back one short result, so where the composer would be, a bar says it can’t be messaged and holds Stop or Retry on the right. A permission waits just above that bar.',
    guidelines: {
      doUse: [
        'Open it from the subagent card in the Session Overview or the chat.',
        'Let the step card open while the run works and fold once it settles.',
      ],
      avoid: [
        'Answering a permission for the subagent anywhere but its own gate.',
        'Adding a composer or follow-up box; a subagent run takes no messages.',
      ],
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
    keywords: ['subagent', 'side chat', 'worker', 'view only', 'steps', 'used tools', 'approval'],
  },
  {
    id: 'side-chat-composer',
    name: 'SideChatComposer',
    section: 'side-chat',
    status: 'canonical',
    summary:
      'The composer every side chat uses, in the main composer’s shell and always in full: a two-row box, the attach pill, the model capsule, a 32px send and a note that side answers stay in the thread. While a turn runs, send becomes the Stop pill.',
    guidelines: {
      doUse: ['Pass showStop while the side thread has an open turn.'],
      avoid: [
        'Building a new composer for a side pane; use this one.',
        'A compact variant for quoted questions; a quote sits above the chat, not in the composer.',
      ],
    },
    importStatement: "import { SideChatComposer } from '../components/chat/SideChatComposer';",
    sourcePath: 'packages/ui/src/components/chat/SideChatComposer.tsx',
    props: [
      { name: 'value / onInput', type: 'string / (value) => void', description: 'The draft.' },
      { name: 'canSend', type: 'boolean', description: 'Enables send.' },
      {
        name: 'showStop / onStop',
        type: 'boolean / () => void',
        description: 'Swaps send for Stop while a turn runs.',
      },
      { name: 'note / hint', type: 'string', description: 'Line under the box, or the key hint.' },
      { name: 'capsule', type: 'JSX.Element', description: 'The model and effort capsule.' },
      {
        name: 'onAttachFile',
        type: '(file: File) => void',
        description: 'Shows the attach pill when given an attachLabel.',
      },
    ],
    playground: () => {
      const [running, setRunning] = createSignal(false);
      return (
        <div class="flex w-full flex-col items-center gap-4">
          <div class="flex flex-wrap justify-center gap-3">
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
          <Show when={String(running())} keyed>
            {(k) => <ComposerDemo running={k === 'true'} />}
          </Show>
        </div>
      );
    },
    keywords: ['side chat', 'composer', 'send', 'stop', 'quote', 'parallel'],
  },
  {
    id: 'side-chat-model-capsule',
    name: 'SideChatModelCapsule',
    section: 'side-chat',
    status: 'canonical',
    summary:
      'The model and effort capsule of a Side chat. It is the main composer’s capsule with the same picker and effort menu, but it reads and changes only its own pane’s selection, so a side thread can run on another model without touching the main chat.',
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
