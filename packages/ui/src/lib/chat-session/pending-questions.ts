import { createSyncedSignal } from '../sync-signal';

const NO_GATES: ReadonlySet<string> = new Set();

/**
 * @primitive createPendingQuestions
 * @invariants
 * - Which questions (gate ids) hold up the agent, per thread. Approvals are not in here.
 * - Two sources: gate events, and a list asked from the engine. What an event said after the list was asked for wins
 *   over that list, whichever arrives last.
 * @consumers `createChatState`, `subscribeAhp`, `createThreadHydration`, `createGenUiLive`
 */
export function createPendingQuestions() {
  const [byThread, setByThread] = createSyncedSignal<ReadonlyMap<string, ReadonlySet<string>>>(
    new Map(),
  );
  /** What events said, numbered in the order they came; `endedAt` is when the turn last ended. */
  interface Heard {
    readonly endedAt: number;
    readonly gates: Map<string, { readonly at: number; readonly pending: boolean }>;
  }
  const heard = new Map<string, Heard>();
  let clock = 0;

  const write = (threadId: string, gates: ReadonlySet<string>): void => {
    setByThread((prev) => {
      const old = prev.get(threadId) ?? NO_GATES;
      if (old.size === gates.size && [...gates].every((id) => old.has(id))) return prev;
      const next = new Map(prev);
      if (gates.size > 0) next.set(threadId, gates);
      else next.delete(threadId);
      return next;
    });
  };

  return {
    isWaiting: (threadId: string | null): boolean => threadId !== null && byThread().has(threadId),
    threadIds: (): readonly string[] => [...byThread().keys()],
    /** An event: a question opened or was settled. */
    change(threadId: string, gateId: string, pending: boolean): void {
      clock += 1;
      const known = heard.get(threadId) ?? { endedAt: 0, gates: new Map() };
      known.gates.set(gateId, { at: clock, pending });
      heard.set(threadId, known);
      const gates = new Set(byThread().get(threadId));
      if (pending) gates.add(gateId);
      else gates.delete(gateId);
      write(threadId, gates);
    },
    /** An event: the turn is over, and its questions with it. */
    endTurn(threadId: string): void {
      clock += 1;
      heard.set(threadId, { endedAt: clock, gates: new Map() });
      write(threadId, NO_GATES);
    },
    /** The history that was read has no open turn. */
    forget: (threadId: string): void => write(threadId, NO_GATES),
    /** Call it before asking the engine for the list, and what it returns with the answer. */
    startRead(threadId: string): (gateIds: readonly string[]) => void {
      const asked = clock;
      return (gateIds) => {
        const since = heard.get(threadId);
        const gates = new Set(since && since.endedAt > asked ? [] : gateIds);
        for (const [gateId, { at, pending }] of since?.gates ?? []) {
          if (at <= asked) continue;
          if (pending) gates.add(gateId);
          else gates.delete(gateId);
        }
        write(threadId, gates);
      };
    },
  };
}
