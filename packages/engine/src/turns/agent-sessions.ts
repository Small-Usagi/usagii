import type { RouteEndpointIdentity } from '../context/handoff-compiler';
import { buildHarnessKey } from '../context/harness-pool';

type AgentIdentity = Pick<
  RouteEndpointIdentity,
  'route' | 'harnessId' | 'providerId' | 'worktreePath' | 'distro'
>;

const MAX_SESSIONS = 128;

function rememberLast(map: Map<string, string>, key: string, value: string): readonly string[] {
  const removed: string[] = [];
  const previous = map.get(key);
  if (previous !== undefined && previous !== value) removed.push(previous);
  map.delete(key);
  if (map.size >= MAX_SESSIONS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      const evicted = map.get(oldest);
      if (evicted !== undefined) removed.push(evicted);
      map.delete(oldest);
    }
  }
  map.set(key, value);
  return removed;
}

/** What a session is started for; another value of any field needs another session. */
export interface AgentSessionSlot {
  readonly threadId: string;
  readonly harnessId: string;
  readonly root: string;
  readonly providerId: string | null;
  readonly checkpointId: string | null;
  readonly instructionsKey?: string | null;
}

const slotKey = (slot: AgentSessionSlot): string =>
  JSON.stringify([
    slot.threadId,
    slot.harnessId,
    slot.root,
    slot.providerId,
    slot.checkpointId,
    slot.instructionsKey ?? null,
  ]);

/**
 * @primitive AgentSessions
 * @invariants
 * - Only sessions of this process: after a restart every chat starts a new agent session.
 * - An external agent keeps its own copy of the conversation. After something was pruned from or put
 *   back into a chat, its sessions are out of date (`markOutOfDate`): the current one keeps running
 *   until the user asks for a new one, but no session is picked up again on a harness switch.
 * - Sessions remember their `instructionsKey`; a changed agent or instruction prefix starts a fresh
 *   session with replay rather than silently reusing a stale `systemPrompt`.
 * - Instruction metadata is removed whenever a session loses its last reference across `bySlot`,
 *   `byHarness`, and `current` (including overwrites, LRU evictions, `endCurrent`, and `forget`).
 * - `restart` forgets every session of the thread and asks the next turn to replay the conversation
 *   as it is shown; that request ends only with `replayed` (also when nothing is left to replay).
 * @consumers `DurableChatService`, `packages/engine/test/agent-sessions.test.ts`
 */
export class AgentSessions {
  private readonly bySlot = new Map<string, string>();
  /** The last real session per thread and harness, for switching back to a warm one. */
  private readonly byHarness = new Map<string, string>();
  /** The session the thread's next message would go to. */
  private readonly current = new Map<string, string>();
  /** Instruction-prefix key recorded when each session was opened or last updated on `session/new`. */
  private readonly bySessionInstructions = new Map<string, string | null>();
  private readonly outOfDate = new Set<string>();
  private readonly restarting = new Set<string>();

  private harnessKey(threadId: string, identity: AgentIdentity): string {
    return `${threadId}\u0000${buildHarnessKey(identity)}`;
  }

  private hasSessionReference(sessionId: string): boolean {
    for (const id of this.bySlot.values()) if (id === sessionId) return true;
    for (const id of this.byHarness.values()) if (id === sessionId) return true;
    for (const id of this.current.values()) if (id === sessionId) return true;
    return false;
  }

  private pruneUnreferencedInstructions(candidates: readonly string[]): void {
    for (const id of candidates) {
      if (this.bySessionInstructions.has(id) && !this.hasSessionReference(id)) {
        this.bySessionInstructions.delete(id);
      }
    }
  }

  /** The session to resume for `slot`, if there is one. */
  resumable(slot: AgentSessionSlot): string | undefined {
    return this.bySlot.get(slotKey(slot));
  }

  remember(slot: AgentSessionSlot, sessionId: string): void {
    const removed = [
      ...rememberLast(this.bySlot, slotKey(slot), sessionId),
      ...rememberLast(this.current, slot.threadId, sessionId),
    ];
    if (slot.instructionsKey !== undefined) {
      this.bySessionInstructions.set(sessionId, slot.instructionsKey);
    }
    this.pruneUnreferencedInstructions(removed);
  }

  last(threadId: string, identity: AgentIdentity): string | undefined {
    return this.byHarness.get(this.harnessKey(threadId, identity));
  }

  rememberHarness(
    threadId: string,
    identity: AgentIdentity,
    sessionId: string,
    instructionsKey?: string | null,
  ): void {
    const removed = rememberLast(this.byHarness, this.harnessKey(threadId, identity), sessionId);
    if (instructionsKey !== undefined) {
      this.bySessionInstructions.set(sessionId, instructionsKey);
    }
    this.pruneUnreferencedInstructions(removed);
  }

  /** Records both the slot session and harness warm-session identity from one slot. */
  rememberSession(slot: AgentSessionSlot, distro: string | null, sessionId: string): void {
    this.rememberHarness(
      slot.threadId,
      {
        route: 'acp',
        harnessId: slot.harnessId,
        providerId: slot.providerId,
        worktreePath: slot.root,
        distro,
      },
      sessionId,
      slot.instructionsKey,
    );
    this.remember(slot, sessionId);
  }

  /** True when `sessionId` is the harness's real last session, holds the conversation, and matches `instructionsKey`. */
  isResumable(
    threadId: string,
    identity: AgentIdentity,
    sessionId: string | undefined,
    instructionsKey?: string | null,
  ): boolean {
    if (!sessionId || sessionId.startsWith('warm-')) return false;
    if (this.last(threadId, identity) !== sessionId || this.outOfDate.has(sessionId)) return false;
    if (instructionsKey !== undefined) {
      return this.bySessionInstructions.get(sessionId) === instructionsKey;
    }
    return true;
  }

  /** True when the thread's live session was opened with a different agent/instruction prefix. */
  hasInstructionsMismatch(threadId: string, instructionsKey: string | null): boolean {
    const id = this.current.get(threadId);
    if (!id || !this.bySessionInstructions.has(id)) return false;
    return this.bySessionInstructions.get(id) !== instructionsKey;
  }

  /** True while the thread has a running agent session its next message goes to. */
  isLive(threadId: string): boolean {
    return this.current.has(threadId);
  }

  /** The conversation differs from what the thread's sessions remember. */
  markOutOfDate(threadId: string): void {
    const prefix = `[${JSON.stringify(threadId)},`;
    for (const [key, id] of this.bySlot) if (key.startsWith(prefix)) this.outOfDate.add(id);
    for (const [key, id] of this.byHarness) {
      if (key.startsWith(`${threadId}\u0000`)) this.outOfDate.add(id);
    }
  }

  isOutOfDate(threadId: string): boolean {
    const id = this.current.get(threadId);
    return id !== undefined && this.outOfDate.has(id);
  }

  /** The next message starts a new session anyway (the conversation was summarized). */
  endCurrent(threadId: string): void {
    const prev = this.current.get(threadId);
    this.current.delete(threadId);
    if (prev !== undefined) this.pruneUnreferencedInstructions([prev]);
  }

  /** Forgets the thread's sessions; the next turn starts one from the conversation as shown. */
  restart(threadId: string): void {
    this.forget(threadId);
    this.restarting.add(threadId);
  }

  needsReplay(threadId: string): boolean {
    return this.restarting.has(threadId);
  }

  replayed(threadId: string): void {
    this.restarting.delete(threadId);
  }

  forget(threadId: string): void {
    const removed: string[] = [];
    const prefix = `[${JSON.stringify(threadId)},`;
    for (const [key, id] of [...this.bySlot]) {
      if (!key.startsWith(prefix)) continue;
      this.bySlot.delete(key);
      this.outOfDate.delete(id);
      removed.push(id);
    }
    for (const [key, id] of [...this.byHarness]) {
      if (!key.startsWith(`${threadId}\u0000`)) continue;
      this.byHarness.delete(key);
      this.outOfDate.delete(id);
      removed.push(id);
    }
    const prevCurrent = this.current.get(threadId);
    if (prevCurrent !== undefined) removed.push(prevCurrent);
    this.current.delete(threadId);
    this.restarting.delete(threadId);
    this.pruneUnreferencedInstructions(removed);
  }
}
