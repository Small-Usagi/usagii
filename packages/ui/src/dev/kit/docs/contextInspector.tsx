import type { ContextItem } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { ContextInspectorPane } from '../../../features/context-inspector';
import type { ContextItemsIpc, PayloadOf } from '../../../lib/engine-ipc';
import type { ComponentDocEntry } from '../types';

const THREAD = 'demo';
const RESEED_TOKENS = 12_000;
/** Tokens of the line that stands in for a pruned item. */
const STUB = 20;
type Part = Pick<ContextItem, 'kind' | 'label' | 'tokens'> & Partial<ContextItem>;
const item = (turn: number, part: Part): ContextItem => ({
  eventId: part.label,
  partKey: '',
  turnId: `turn-${turn}`,
  pinned: false,
  rootGoal: false,
  compacted: false,
  exclusion: null,
  ...part,
});
export const ITEMS: readonly ContextItem[] = [
  item(1, { kind: 'prompt', label: 'Fix the sign-in redirect loop', tokens: 120, rootGoal: true }),
  item(1, { kind: 'attachment', label: 'src/auth/session.ts', tokens: 3_900, partKey: 'ref:0' }),
  item(1, {
    kind: 'attachment',
    label: 'Screenshot of the error',
    tokens: 1_600,
    partKey: 'image:0',
  }),
  item(1, { kind: 'plan', label: 'Find the loop, then add a test', tokens: 640, pinned: true }),
  item(1, { kind: 'tool', label: 'bun test auth', tokens: 18_400 }),
  item(1, { kind: 'reply', label: 'The cookie is set after the redirect, so', tokens: 900 }),
  item(2, { kind: 'prompt', label: 'Look at the logs too', tokens: 60 }),
  item(2, { kind: 'tool', label: 'cat logs/server.log', tokens: 31_200 }),
  item(2, { kind: 'thinking', label: 'Two redirects for each request', tokens: 2_100 }),
  item(2, { kind: 'reply', label: 'The log shows two redirects per request', tokens: 1_150 }),
  item(3, { kind: 'prompt', label: 'Good, write the fix', tokens: 45 }),
  item(3, { kind: 'tool', label: 'Edit src/auth/redirect.ts', tokens: 2_300 }),
  item(3, { kind: 'reply', label: 'Done. The session is saved first now', tokens: 700 }),
];
const usage = {
  system: 6_200,
  tools: 14_800,
  files: 3_900,
  messages: 59_215,
  contextWindow: 200_000,
  estimated: false,
};

/** An engine for one chat: big items go at once, small ones wait for a cold start. */
export function demoEngine(start: readonly ContextItem[] = ITEMS): ContextItemsIpc {
  let items = start;
  let stale = false;
  const put = (eventId: string, exclusion: ContextItem['exclusion']): void => {
    const before = items.find((i) => i.eventId === eventId)?.exclusion;
    if (isActive(before) !== isActive(exclusion)) stale = true;
    items = items.map((i) => (i.eventId === eventId ? { ...i, exclusion } : i));
  };
  const isActive = (exclusion: ContextItem['exclusion'] | undefined): boolean =>
    exclusion?.state === 'active';
  const list = (): PayloadOf<'context.items.list.result'> => {
    const saved = items.reduce((n, i) => n + (isActive(i.exclusion) ? i.tokens - STUB : 0), 0);
    return {
      threadId: THREAD,
      items: [...items],
      truncated: false,
      totalTokens: items.reduce((n, i) => n + i.tokens, 0),
      fileTokens: items.reduce(
        (n, i) => n + (i.kind === 'attachment' && !isActive(i.exclusion) ? i.tokens : 0),
        0,
      ),
      prunedTokens: saved,
      stagedTokens: 0,
      appliedMode: stale ? 'pending_reseed' : 'next_turn',
      reseedTokens: RESEED_TOKENS,
    };
  };
  return {
    listItems: () => Promise.resolve(list()),
    previewItem: ({ threadId, eventId, partKey }) => {
      const text = partKey.startsWith('image:') ? '' : `${eventId}\n\n`.repeat(12).trim();
      return Promise.resolve({
        threadId,
        eventId,
        partKey,
        text: text.slice(0, 600),
        length: text.length,
      });
    },
    excludeItem: ({ threadId, eventId, partKey, applyNow, recallPolicy }) => {
      const { tokens = 0, exclusion = null } = items.find((i) => i.eventId === eventId) ?? {};
      const net = tokens - STUB - 1.15 * RESEED_TOKENS;
      const state = applyNow || net > 0 ? 'active' : (exclusion?.state ?? 'staged');
      const tokensSaved = Math.max(0, tokens - STUB);
      put(eventId, { id: eventId, state, recallPolicy, tokensSaved });
      return Promise.resolve({
        threadId,
        eventId,
        partKey,
        outcome: 'excluded',
        state,
        tokensSaved,
        impact: {
          recommendation: net > 0 ? 'prune_now' : 'stage_for_cold',
          netDeltaTokens: Math.round(net),
          cacheBustSuffixTokens: RESEED_TOKENS,
        },
      });
    },
    restoreItem: ({ threadId, eventId, partKey }) => {
      put(eventId, null);
      return Promise.resolve({ threadId, eventId, partKey, outcome: 'restored' });
    },
    reseed: (threadId) => {
      stale = false;
      return Promise.resolve({ threadId, reseeded: true, activated: 0 });
    },
  };
}

function ContextInspectorDemo() {
  const engine = demoEngine();
  const [turns] = createSignal(
    ['turn-1', 'turn-2', 'turn-3'].map((turnId) => ({
      turnId,
      status: 'completed' as const,
      contextUsage: usage,
    })),
  );
  return (
    <div class="ura-prune-card max-w-md overflow-hidden rounded-panel border border-border-subtle">
      <ContextInspectorPane
        chat={{ activeThreadId: () => THREAD, activeThread: () => ({ turns: turns() }) }}
        contextSession={{ items: engine, lastCompaction: () => null }}
        onGoToMessage={() => {}}
      />
    </div>
  );
}

/** Kit page for the pane that lists and prunes single context items. */
export const contextInspectorDocs: readonly ComponentDocEntry[] = [
  {
    id: 'context-inspector',
    name: 'ContextInspectorPane',
    section: 'chat',
    status: 'canonical',
    summary:
      "The side pane behind View Items in the context card. It lists what the agent is sent, grouped by type with the largest first, or by prompt. Each group shows 5 rows and then Show More. A row opens to the start of its text and a button to its message. [×] takes an item out and turns into Undo in the same place. Hide It keeps the agent from searching the chat for a removed item. The chat itself doesn't change. Only the rows in view exist, so a chat with thousands of items scrolls like a short one.",
    guidelines: {
      doUse: [
        'Show the state the engine reports: removed, leaving later, or still remembered by a running agent.',
        'Ask in the row before a pinned item or the first message goes.',
        'Say what Apply costs before it is pressed: the agent keeps only a short replay of the chat.',
      ],
      avoid: [
        'Starting a new agent session without the button.',
        'Calling an item gone while the running agent still has it.',
      ],
    },
    importStatement: "import { ContextInspectorPane } from '@/features/context-inspector';",
    sourcePath: 'packages/ui/src/features/context-inspector/ContextInspectorPane.tsx',
    props: [
      {
        name: 'chat',
        type: '{ activeThreadId, activeThread }',
        description: 'The open chat: its id and its turns, read for state and the last usage.',
      },
      {
        name: 'contextSession',
        type: "Pick<ContextSession, 'items' | 'lastCompaction'>",
        description: 'The engine calls to list, remove, undo and apply.',
      },
      {
        name: 'modelWindow',
        type: 'number',
        description: "The picked model's window, used until a turn reports one.",
      },
      {
        name: 'onGoToMessage',
        type: '(turnId: string) => void',
        description: 'Scrolls the chat to a message; without it the rows do not offer that.',
      },
      {
        name: 'hidden',
        type: 'boolean',
        description: 'The pane is behind another tab: it reads nothing until it is shown.',
      },
    ],
    playground: () => <ContextInspectorDemo />,
    keywords: ['context', 'prune', 'tokens', 'inspector', 'staged', 're-seed', 'undo'],
  },
];
