import type { RouteEndpointIdentity } from '../context/handoff-compiler';
import { buildHarnessKey } from '../context/harness-pool';

type AgentIdentity = Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'>;

const MAX_SESSIONS = 128;

function rememberLast(map: Map<string, string>, key: string, value: string): void {
  map.delete(key);
  if (map.size >= MAX_SESSIONS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/** What a session is started for; another value of any field needs another session. */
export interface AgentSessionSlot {
  readonly threadId: string;
  readonly harnessId: string;
  readonly root: string;
  readonly providerId: string | null;
  readonly checkpointId: string | null;
}

const slotKey = (slot: AgentSessionSlot): string =>
  JSON.stringify([slot.threadId, slot.harnessId, slot.root, slot.providerId, slot.checkpointId]);

/**
 * @primitive AgentSessions
 * @invariants
 * - Only sessions of this process: after a restart every chat starts a new agent session.
 * - An external agent keeps its own copy of the conversation. After something was pruned from or put
 *   back into a chat, its sessions are out of date (`markOutOfDate`): the current one keeps running
 *   until the user asks for a new one, but no session is picked up again on a harness switch.
 * - `restart` forgets every session of the thread and asks the next turn to replay the conversation
 *   as it is shown; that request ends only with `replayed`.
 * @consumers `DurableChatService`, `packages/engine/test/agent-sessions.test.ts`
 */
export class AgentSessions {
  private readonly bySlot = new Map<string, string>();
  /** The last real session per thread and harness, for switching back to a warm one. */
  private readonly byHarness = new Map<string, string>();
  /** The session the thread's next message would go to. */
  private readonly current = new Map<string, string>();
  private readonly outOfDate = new Set<string>();
  private readonly restarting = new Set<string>();

  private harnessKey(threadId: string, identity: AgentIdentity): string {
    return `${threadId}\u0000${buildHarnessKey(identity)}`;
  }

  /** The session to resume for `slot`, if there is one. */
  resumable(slot: AgentSessionSlot): string | undefined {
    return this.bySlot.get(slotKey(slot));
  }

  remember(slot: AgentSessionSlot, sessionId: string): void {
    rememberLast(this.bySlot, slotKey(slot), sessionId);
    const previous = this.current.get(slot.threadId);
    if (previous !== undefined && previous !== sessionId) this.outOfDate.delete(previous);
    rememberLast(this.current, slot.threadId, sessionId);
  }

  last(threadId: string, identity: AgentIdentity): string | undefined {
    return this.byHarness.get(this.harnessKey(threadId, identity));
  }

  rememberHarness(threadId: string, identity: AgentIdentity, sessionId: string): void {
    rememberLast(this.byHarness, this.harnessKey(threadId, identity), sessionId);
  }

  /** True when `sessionId` is the harness's real last session and still holds the conversation. */
  isResumable(threadId: string, identity: AgentIdentity, sessionId: string | undefined): boolean {
    if (!sessionId || sessionId.startsWith('warm-')) return false;
    return this.last(threadId, identity) === sessionId && !this.outOfDate.has(sessionId);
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
    this.current.delete(threadId);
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
    const prefix = `[${JSON.stringify(threadId)},`;
    for (const [key, id] of [...this.bySlot]) {
      if (!key.startsWith(prefix)) continue;
      this.bySlot.delete(key);
      this.outOfDate.delete(id);
    }
    for (const [key, id] of [...this.byHarness]) {
      if (!key.startsWith(`${threadId}\u0000`)) continue;
      this.byHarness.delete(key);
      this.outOfDate.delete(id);
    }
    this.current.delete(threadId);
    this.restarting.delete(threadId);
  }
}
