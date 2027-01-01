import { AcpAgentError, AcpTimeoutError } from '../../acp/transport/errors';
import type { AdapterEvent } from '../contract';

/** Sent to a client that set `opencode/child-session-updates` (`OPENCODE_ACP_DIALECT.clientMeta`). */
const CHILD_UPDATE_METHOD = 'opencode/session/child_update';

const TICK_MS = 250;
/** OpenCode hands a result to the main agent right after the subagent ends; idle before this may be too early. */
const HANDOVER_MS = 1_500;
const ASK_EVERY_MS = 1_000;
/** No word from anyone for this long, with no tool running: something hangs. */
const SILENT_LIMIT_MS = 10 * 60_000;
const TOOL_LIMIT_MS = 60 * 60_000;
/** For an agent that can't say whether it is busy: quiet for this long means it is done. */
const QUIET_MS = 20_000;
const REPORT_CHARS = 16_000;

type Json = Readonly<Record<string, unknown>>;
const asObject = (value: unknown): Json =>
  typeof value === 'object' && value !== null ? (value as Json) : {};
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

interface Child {
  open: boolean;
  /** The calls that started it or sent it more work, still shown as running. */
  readonly calls: Set<string>;
  messageId: string;
  /** Its latest message: what it reports back. */
  report: string;
  /** Which agent it is and its model, once OpenCode has said so, and whether its calls have that yet. */
  about?: { readonly agent: string; readonly model: string };
  told: boolean;
}

interface Peer {
  readonly terminalError: Error | undefined;
  request(method: string, params: unknown, options: { timeoutMs: number }): Promise<unknown>;
}

/**
 * Whether the agent works outside a prompt, without disturbing it. OpenCode's steering request answers
 * `promptRequired` when nothing runs; otherwise it gets to this image without data and refuses it. `null`: can't say.
 */
async function isBusy(peer: Peer, sessionId: string): Promise<boolean | null> {
  const prompt = [{ type: 'image', data: '', mimeType: 'image/png' }];
  try {
    const answer = await peer.request(
      '_session/steering',
      { sessionId, prompt },
      { timeoutMs: 5_000 },
    );
    return asObject(answer).outcome === 'promptRequired' ? false : null;
  } catch (error) {
    return error instanceof AcpAgentError && error.code === -32602 ? true : null;
  }
}

/** The agent and model of a subagent. Its updates don't say; resuming a session does, and leaves it at its work. */
async function lookUp(peer: Peer, sessionId: string, cwd: string): Promise<Child['about']> {
  const params = { sessionId, cwd, mcpServers: [] };
  const answer = await peer.request('session/resume', params, { timeoutMs: 10_000 });
  const { configOptions } = asObject(answer);
  const option = (id: string): string =>
    asText(
      (Array.isArray(configOptions) ? configOptions : []).map(asObject).find((o) => o.id === id)
        ?.currentValue,
    );
  const agent = option('mode');
  return agent ? { agent, model: option('model') } : undefined;
}

/**
 * @primitive BackgroundSubagents (`packages/engine/src/adapters/acp/background-subagents.ts`)
 * @invariants
 * - OpenCode's subagents work in the background: the call that starts one ends at once, and the prompt may end while
 *   they still run. OpenCode then hands the main agent each result and lets it go on, outside any prompt.
 * - `read` turns one notification into the `session/update`s the turn should see. The call that started a subagent
 *   stays `in_progress` until the subagent ends, and then holds its report. A subagent's own text never mixes with the
 *   main agent's; its tool calls come through as `ses_<child>:<call>`.
 * - The starting call also gets the subagent's `agent` and `model`, asked for once per subagent over the peer given to
 *   `attach`.
 * - `settle` keeps the turn open until every subagent has ended and the main agent has answered. It returns at once
 *   when there is nothing to wait for, and when `stopped` says so.
 * - An agent that never sends child updates is not affected.
 * @consumers `AcpAdapter`, `packages/engine/test/background-subagents.test.ts`
 */
export class BackgroundSubagents {
  private link: { readonly peer: Peer; readonly cwd: string } | undefined;
  private readonly children = new Map<string, Child>();
  private readonly tools = new Set<string>();
  private readonly launched = new Set<string>();
  /** Calls whose subagent ended before OpenCode had said who it is. */
  private unnamed: { child: Child; sessionId: unknown; toolCallId: string; status: string }[] = [];
  /** A subagent ended and the main agent has not done anything since. */
  private owed = false;
  /** The main agent's last message, and whether a subagent ended since. */
  private said = '';
  private resumed = false;
  private endedAt = 0;
  private lastAt = 0;
  /** How many notifications came in. */
  private heard = 0;

  attach(peer: Peer, cwd: string): void {
    this.link = { peer, cwd };
  }

  reset(): void {
    this.children.clear();
    this.tools.clear();
    this.launched.clear();
    this.unnamed = [];
    this.owed = false;
    this.said = '';
    this.resumed = false;
  }

  read(method: string, params: unknown): readonly unknown[] {
    return [...this.nameEnded(), ...this.updates(method, params)];
  }

  /** Who a subagent was, for the calls that ended before that was known. */
  private nameEnded(): readonly unknown[] {
    const known = this.unnamed.filter(({ child }) => child.about);
    if (known.length === 0) return [];
    this.unnamed = this.unnamed.filter(({ child }) => !child.about);
    return known.map(({ child, sessionId, toolCallId, status }) => ({
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status,
        rawInput: child.about,
      },
    }));
  }

  private updates(method: string, params: unknown): readonly unknown[] {
    this.heard += 1;
    if (method === 'session/update') {
      // Asking about a subagent makes OpenCode list its commands too.
      if (this.children.has(asText(asObject(params).sessionId))) return [];
      this.lastAt = Date.now();
      const update = asObject(asObject(params).update);
      if (/^(?:agent_|tool_call)/.test(asText(update.sessionUpdate))) this.owed = false;
      if (update.sessionUpdate === 'agent_message_chunk') return [this.apart(params, update)];
      this.trackTool(update);
      return [this.keepOpen(params)];
    }
    if (method !== CHILD_UPDATE_METHOD) return [];
    this.lastAt = Date.now();
    const { rootSessionId: sessionId, childSessionId, type, status, update } = asObject(params);
    if (typeof childSessionId !== 'string') return [];
    const child = this.child(childSessionId);
    if (type === 'update') {
      return [
        ...this.introduce(child, sessionId),
        ...this.childUpdate(child, sessionId, asObject(update)),
      ];
    }
    if (type !== 'status') return [];
    if (status === 'created' || status === 'running') {
      child.open = true;
      return [];
    }
    child.open = false;
    // What it was still running ended with it.
    for (const id of this.tools) if (id.startsWith(`${childSessionId}:`)) this.tools.delete(id);
    this.owed = true;
    this.resumed = true;
    this.endedAt = Date.now();
    const error = asText(asObject(asObject(params).error).message);
    const output = error || child.report.trim();
    const calls = [...child.calls];
    child.calls.clear();
    const ended = status === 'completed' ? 'completed' : 'failed';
    return calls.map((toolCallId) => {
      this.launched.delete(toolCallId);
      if (!child.about) this.unnamed.push({ child, sessionId, toolCallId, status: ended });
      return {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: ended,
          ...(child.about ? { rawInput: child.about } : {}),
          ...(output ? { rawOutput: { output } } : {}),
        },
      };
    });
  }

  /** The event as the harness meant it: starting a subagent is over at once, so it must not hold back a steer. */
  asSent(ev: AdapterEvent): AdapterEvent {
    return ev.kind === 'tool_call_update' && this.launched.has(ev.toolCallId)
      ? { ...ev, status: 'completed' }
      : ev;
  }

  async settle(peer: Peer, sessionId: string, turn: { stopped(): boolean; asking(): boolean }) {
    if (!this.owed && !this.anyOpen()) return;
    let askedAt = 0;
    while (!turn.stopped()) {
      if (peer.terminalError) throw peer.terminalError;
      const now = Date.now();
      if (this.anyOpen() || turn.asking()) {
        if (!turn.asking()) this.checkSilence();
      } else if (now - this.endedAt >= HANDOVER_MS && now - askedAt >= ASK_EVERY_MS) {
        askedAt = now;
        const heard = this.heard;
        const busy = await isBusy(peer, sessionId);
        if (turn.stopped()) return;
        if (peer.terminalError) throw peer.terminalError;
        // Something happened while it answered, so the answer may be old: ask again.
        if (heard === this.heard) {
          if (busy === false) return;
          if (busy === null && this.tools.size === 0 && now - this.lastAt > QUIET_MS) return;
          this.checkSilence();
        }
      }
      await new Promise((resolve) => setTimeout(resolve, TICK_MS));
    }
  }

  private checkSilence(): void {
    const limit = this.tools.size > 0 ? TOOL_LIMIT_MS : SILENT_LIMIT_MS;
    if (Date.now() - this.lastAt > limit) throw new AcpTimeoutError('subagent', limit);
  }

  /** Remembers which tools run, of the main agent and of its subagents. */
  private trackTool(update: Json): void {
    const { sessionUpdate: kind, status } = update;
    const id = asText(update.toolCallId);
    if (status === 'completed' || status === 'failed') this.tools.delete(id);
    else if (kind === 'tool_call' || (kind === 'tool_call_update' && status)) this.tools.add(id);
  }

  /** What the main agent writes after a result is a new paragraph: nothing else may stand between the two. */
  private apart(params: unknown, update: Json): unknown {
    const messageId = asText(update.messageId);
    const fresh = this.resumed && this.said !== '' && messageId !== this.said;
    if (messageId !== this.said) this.resumed = false;
    this.said = messageId;
    if (!fresh) return params;
    const content = asObject(update.content);
    const text = `\n\n${asText(content.text)}`;
    return { ...asObject(params), update: { ...update, content: { ...content, text } } };
  }

  private anyOpen(): boolean {
    for (const child of this.children.values()) if (child.open) return true;
    return false;
  }

  private child(id: string): Child {
    const known = this.children.get(id);
    if (known) return known;
    const child: Child = {
      open: true,
      calls: new Set(),
      messageId: '',
      report: '',
      told: false,
    };
    this.children.set(id, child);
    if (this.link) {
      lookUp(this.link.peer, id, this.link.cwd).then(
        (about) => {
          child.about = about;
        },
        // Then the chat shows it without them.
        () => undefined,
      );
    }
    return child;
  }

  /** Tells the calls that started a subagent who it is, with the first update after that is known. */
  private introduce(child: Child, sessionId: unknown): readonly unknown[] {
    if (!child.about || child.told || child.calls.size === 0) return [];
    child.told = true;
    return [...child.calls].map((toolCallId) => ({
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'in_progress',
        rawInput: child.about,
      },
    }));
  }

  private childUpdate(child: Child, sessionId: unknown, update: Json): readonly unknown[] {
    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk') {
      const messageId = asText(update.messageId);
      if (messageId !== child.messageId) child.report = '';
      child.messageId = messageId;
      child.report = (child.report + asText(asObject(update.content).text)).slice(0, REPORT_CHARS);
      return [];
    }
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return [];
    this.trackTool(update);
    return [this.keepOpen({ sessionId, update })];
  }

  /** The call that started a subagent is done when the subagent is. */
  private keepOpen(params: unknown): unknown {
    const update = asObject(asObject(params).update);
    if (update.sessionUpdate !== 'tool_call_update' || update.status !== 'completed') return params;
    const { sessionID, status } = asObject(asObject(update.rawOutput).metadata);
    const child = typeof sessionID === 'string' ? this.children.get(sessionID) : undefined;
    const id = asText(update.toolCallId);
    if (status !== 'running' || !child?.open || !id) return params;
    child.calls.add(id);
    child.told = false;
    this.launched.add(id);
    const { rawOutput: _started, content: _note, ...rest } = update;
    return { ...asObject(params), update: { ...rest, status: 'in_progress' } };
  }
}
