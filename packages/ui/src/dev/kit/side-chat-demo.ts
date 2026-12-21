import type { CommittedRow } from '@usagii/shared';
import type { ChatSessionIpc } from '../../lib/engine-ipc';
import { createNoopChatIpc } from '../../lib/noop-ipc';
import { createSideThreadStore, type SideThreadStore } from '../../lib/side-thread';

/**
 * A side thread for the component kit: no engine, but it answers. A send streams a canned reply in
 * small pieces, then commits it, so the pane shows its live state and then its settled one.
 */
export type KitSideChatSeed = 'empty' | 'answered';

const ENCODER = new TextEncoder();
let kitThreadSeq = 0;

const SEEDED_PROMPT = 'Why does the context ring turn amber before the limit?';
const SEEDED_THOUGHT =
  'The ring reads the context meter. Amber starts at the warning band, which sits below the hard limit so there is room to compact.';
const SEEDED_REPLY = `It turns amber at **80%** of the window, not at the limit.

- Amber leaves room to compact before a turn is refused.
- Red is the hard limit, where the next send would overflow.

The thresholds live in \`context-meter.ts\`.`;

const LIVE_REPLY = `Good question. Here is the short version:

1. The side thread runs on its **own engine thread**, so the main chat keeps going.
2. Its answers stay here unless you promote the thread to a session.

Nothing you ask here changes the main chat's context.`;

const uuid = (n: number, tag: string): string =>
  `${tag.repeat(8).slice(0, 8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Splits a reply into a few chunks per word group, like a streamed answer. */
function chunks(text: string): string[] {
  const words = text.split(/(\s+)/);
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 6) out.push(words.slice(i, i + 6).join(''));
  return out;
}

export function createKitSideChatIpc(seed: KitSideChatSeed): ChatSessionIpc {
  kitThreadSeq += 1;
  const threadId = uuid(kitThreadSeq, 'a');
  let rows: CommittedRow[] = [];
  let seq = 0;
  let turnSeq = 0;
  let pending: { turnId: string; parts: string[]; sentBytes: number; text: string } | null = null;
  const push = (turnId: string, kind: string, payload: Record<string, unknown>) => {
    seq += 1;
    rows = [
      ...rows,
      {
        seq: String(seq),
        turnId,
        kind,
        presetId: 'builder',
        presetVersion: 1,
        createdAt: Date.now(),
        payloadJson: JSON.stringify(payload),
      } as CommittedRow,
    ];
  };
  const startTurn = (prompt: string): string => {
    turnSeq += 1;
    const turnId = uuid(kitThreadSeq * 100 + turnSeq, 'c');
    push(turnId, 'turn.started', {
      prompt,
      model: 'claude-sonnet-4-5',
      agent: { route: 'acp', harnessId: 'claude-code' },
    });
    return turnId;
  };
  if (seed === 'answered') {
    const turnId = startTurn(SEEDED_PROMPT);
    push(turnId, 'thought.range', { startByte: 0, text: SEEDED_THOUGHT });
    push(turnId, 'tool.call', {
      toolCallId: 'kit-read-1',
      title: 'Read context-meter.ts',
      toolKind: 'read',
      status: 'completed',
    });
    push(turnId, 'tool.call', {
      toolCallId: 'kit-search-1',
      title: 'Search "warningRatio"',
      toolKind: 'search',
      status: 'completed',
    });
    push(turnId, 'text.range', { startByte: 0, text: SEEDED_REPLY });
    push(turnId, 'turn.ended', { status: 'completed' });
  }
  const base = createNoopChatIpc();
  return {
    ...base,
    async createThread() {
      return { threadId, turnId: null, firstSeq: '0', lastSeq: '0' };
    },
    async openThread(id) {
      return { threadId: id, title: '', archived: false, pinned: false, rows, nextAfterSeq: null };
    },
    async sendTurn(input) {
      const turnId = startTurn(input.prompt);
      pending = { turnId, parts: chunks(LIVE_REPLY), sentBytes: 0, text: LIVE_REPLY };
      return { threadId: input.threadId, turnId, firstSeq: String(seq), lastSeq: String(seq) };
    },
    async getTurnDisplay(id, turnId) {
      const live = pending && pending.turnId === turnId ? pending : null;
      const next = live?.parts.shift();
      if (live && next !== undefined) {
        const startByte = live.sentBytes;
        live.sentBytes += ENCODER.encode(next).length;
        if (live.parts.length === 0) {
          push(turnId, 'text.range', { startByte: 0, text: live.text });
          push(turnId, 'turn.ended', { status: 'completed' });
          pending = null;
        }
        return {
          threadId: id,
          turnId,
          batch: 1,
          committedSeq: null,
          delivery: { kind: 'delta' as const, startByte, text: next },
        };
      }
      return {
        threadId: id,
        turnId,
        batch: 0,
        committedSeq: null,
        delivery: { kind: 'unchanged' as const },
      };
    },
    async stopTurn(id, turnId) {
      if (pending?.turnId === turnId) pending = null;
      push(turnId, 'turn.ended', { status: 'stopped' });
      return { threadId: id, turnId, firstSeq: String(seq), lastSeq: String(seq) };
    },
    async listApprovals() {
      return [];
    },
  };
}

/** A side thread store over the kit's answering IPC. */
export function createKitSideThreadStore(seed: KitSideChatSeed): SideThreadStore {
  return createSideThreadStore(createKitSideChatIpc(seed), {
    pollIntervalMs: 120,
    completionRecheckMs: 240,
  });
}
