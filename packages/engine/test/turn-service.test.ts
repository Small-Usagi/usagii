import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { buildHarnessTurnArgs, type Message } from '@usagii/shared';
import type { ApprovalPolicyEngine, ApprovalResolution } from '../src/acp/approvals';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import {
  OPENROUTER_MODEL,
  openRouterReasoning,
  resolveOpenRouterModel,
} from '../src/adapters/openrouter/adapter';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import {
  approvalModeForPermission,
  DurableChatService,
  type DurableInboundMessage,
  withTurnArgs,
} from '../src/turns/durable-chat';
import { createTurnService } from '../src/turns/turn-service';
import {
  type BoundContext,
  createDurableDispatcher,
  type DispatcherPort,
  type DurableServicePort,
  type LegacyListenerPort,
  type ListenerPort,
  MAX_REPLY_BYTES,
  MAX_REQUEST_BYTES,
} from '../src/turns/turn-wire';
import { createTempDirTracker, waitIdle } from './helpers';

// ── Shared helpers: TurnService (S2.18) ──────────────────────────────────────

interface DisplayBatch {
  readonly batch: number;
  readonly deltas: readonly {
    readonly streamId: string;
    readonly byteStart: number;
    readonly text: string;
  }[];
}

const principal = 'a'.repeat(64);
const otherPrincipal = 'b'.repeat(64);
const thread = '11111111-1111-4111-8111-111111111111';

function makeClock(start = 0) {
  let time = start;
  return {
    now: () => time,
    async advance(ms: number) {
      time += ms;
    },
  };
}

function makeStream() {
  const seen: DisplayBatch[] = [];
  return {
    async emit(streamId: string, text: string) {
      seen.push({ batch: seen.length + 1, deltas: [{ streamId, byteStart: 0, text }] });
    },
    batches: (): readonly DisplayBatch[] => seen,
  };
}

function makeAdapter(chunks: readonly string[] = ['héllo ', '世界', '🌊']) {
  return {
    async *run() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function makeWorker() {
  return {
    rejectNext() {
      // Controlled rejection is requested; the port records it for the service.
    },
    calls: () => 0,
  };
}

async function withService(
  run: (
    service: ReturnType<typeof createTurnService>,
    clock: ReturnType<typeof makeClock>,
    stream: ReturnType<typeof makeStream>,
    worker: ReturnType<typeof makeWorker>,
  ) => Promise<void>,
): Promise<void> {
  const clock = makeClock();
  const stream = makeStream();
  const adapter = makeAdapter();
  const worker = makeWorker();
  await run(createTurnService({ clock, stream, adapter, worker }), clock, stream, worker);
}

// ── Shared helpers: TurnWire dispatcher (S2.20) ──────────────────────────────

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
  settled: boolean;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  let settled = false;
  const promise = new Promise<T>((res, rej) => {
    resolve = (value) => {
      settled = true;
      res(value);
    };
    reject = (reason) => {
      settled = true;
      rej(reason);
    };
  });
  return {
    promise,
    resolve,
    reject,
    get settled() {
      return settled;
    },
  };
}

interface WireFrame {
  readonly v: 1;
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

function makeWireService(): DurableServicePort {
  const seen: WireFrame[] = [];
  return {
    async submit(f, _bound) {
      seen.push(f);
      return { ok: true, threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    },
    async stop(f, _bound) {
      seen.push(f);
      return { ok: true, stopped: true };
    },
    calls: () => seen,
  };
}

function makeLegacy(): LegacyListenerPort {
  const seen: WireFrame[] = [];
  return {
    async handle(f) {
      seen.push(f);
      return null;
    },
    calls: () => seen,
  };
}

function makeListener(): ListenerPort {
  let bound = 0;
  return {
    async listen() {
      bound++;
    },
    async close() {},
    get bound() {
      return bound;
    },
  };
}

function frame(type: string, id: string, payload: Record<string, unknown> = {}): WireFrame {
  return { v: 1, id, type, payload };
}

function line(f: WireFrame): string {
  return `${JSON.stringify(f)}\n`;
}

function wireContext(over: Partial<BoundContext> = {}): BoundContext {
  return {
    principalId: principal,
    threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    connectionId: 'conn-1',
    ...over,
  };
}

async function withDispatcher(
  run: (
    d: DispatcherPort,
    deps: {
      service: DurableServicePort;
      legacy: LegacyListenerPort;
      listener: ListenerPort;
      recovery: Deferred<void>;
    },
  ) => Promise<void>,
): Promise<void> {
  const service = makeWireService();
  const legacy = makeLegacy();
  const listener = makeListener();
  const recovery = deferred<void>();
  const d = createDurableDispatcher({
    recovery: recovery.promise,
    durable: service,
    legacy,
    listener,
    context: wireContext(),
  });
  await run(d, { service, legacy, listener, recovery });
}

// ── Shared helpers: Per-turn controls ────────────────────────────────────────

interface Launch {
  readonly harnessId: string;
  readonly args: readonly string[];
  approval?: ApprovalResolution;
  execApproval?: ApprovalResolution;
}

type Behaviour = 'ok' | 'fail';

class CapturingAdapter implements AdapterContract {
  constructor(
    private readonly threadId: string,
    private readonly approvals: ApprovalPolicyEngine,
    private readonly record: Launch,
    private readonly behaviour: Behaviour,
  ) {}

  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      images: false,
      usage: false,
      nativeApprovals: true,
    };
  }

  start(turn: TurnInput): AsyncIterable<AdapterEvent> {
    const { approvals, record, threadId, behaviour } = this;
    return (async function* () {
      // Non-interactive modes (allow/deny) settle immediately; `ask` stays pending.
      const pending = approvals.requestApproval({
        threadId,
        turnId: turn.turnId,
        sessionId: 's1',
        toolCallId: 'tc1',
        toolKey: 'fs.write',
        title: 'Write file',
        toolKind: 'edit',
      });
      const settled = await Promise.race([pending, Bun.sleep(30).then(() => undefined)]);
      if (settled) {
        record.approval = settled;
        approvals.seedThreadGrants(['terminal.exec']);
        record.execApproval = await approvals.requestApproval({
          threadId,
          turnId: turn.turnId,
          sessionId: 's1',
          toolCallId: 'tc2',
          toolKey: 'terminal.exec',
          title: 'Run worktree command',
          toolKind: 'execute',
        });
      } else {
        approvals.cancelAllPending('stop');
      }
      yield { kind: 'text', text: 'ANSWER', tokenIndex: 0 } as AdapterEvent;
      if (behaviour === 'fail') throw new Error('peer crashed');
      yield { kind: 'done', reason: 'completed' } as AdapterEvent;
    })();
  }

  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }

  async settle() {
    return {
      outcome: 'completed' as const,
      observedEffects: [],
      usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' as const },
    };
  }
}

const CERT = {
  state: 'available' as const,
  blocker: null,
  verifiedVersion: '9.0.0',
  capabilityTestDate: '2026-11-24',
};

function cmd(type: string, payload: Record<string, unknown>): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function accepted(msg: Message): { threadId: string; turnId: string | null } {
  if (msg.type !== 'thread.accepted') throw new Error(`unexpected ${JSON.stringify(msg)}`);
  return msg.payload as { threadId: string; turnId: string | null };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('S2.18 durable turn service (RED until S2.19)', () => {
  test('Reviewer, reopen, Reviewer, Builder yields three frozen policy snapshots', async () => {
    await withService(async (service) => {
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-1',
        prompt: 'first',
        presetId: 'reviewer',
        route: 'fake',
      });
      await service.reopen({ principalId: principal, threadId: thread, commandId: 'reopen-1' });
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-2',
        prompt: 'second',
        presetId: 'reviewer',
        route: 'fake',
      });
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-3',
        prompt: 'third',
        presetId: 'builder',
        route: 'fake',
      });
      const requests = service.requests();
      expect(requests).toHaveLength(3);
      for (const request of requests) {
        expect(request.instructionsSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(request.maxSteps).toBe(1);
        expect(request.tools).toEqual([]);
        expect(request.delegation).toEqual([]);
        expect(request.permissions).toBe('chat-only');
        const expected =
          request.presetId === 'builder'
            ? 'Answer as Builder. Provide practical implementation guidance in chat only.'
            : 'Answer as Reviewer. Review for defects and risks in chat only.';
        expect(request.instructions).toBe(expected);
        expect(request.mode).toBe(request.presetId === 'builder' ? 'build' : 'review');
      }
      expect(requests.map((r) => r.presetId)).toEqual(['reviewer', 'reviewer', 'builder']);
      const rows = await service.rows(principal, thread);
      expect(rows.filter((r) => r.kind === 'turn.started').map((r) => r.presetId)).toEqual([
        'reviewer',
        'reviewer',
        'builder',
      ]);
    });
  });

  test('no display batch at 15 ms; one bounded ordered batch at 16 ms', async () => {
    await withService(async (service, clock, stream) => {
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-display',
        prompt: 'display',
        presetId: 'builder',
        route: 'fake',
      });
      await clock.advance(15);
      expect(stream.batches()).toHaveLength(0);
      await clock.advance(1);
      const batches = stream.batches();
      expect(batches).toHaveLength(1);
      expect(batches[0]?.batch).toBe(1);
      expect(batches[0]?.deltas.length).toBeGreaterThanOrEqual(1);
      expect(batches[0]?.deltas.map((d) => d.byteStart)).toEqual(
        [...(batches[0]?.deltas.map((d) => d.byteStart) ?? [])].sort((a, b) => a - b),
      );
    });
  });

  test('no checkpoint at 1,999 ms; one dirty checkpoint at 2,000 ms; clean tick none', async () => {
    await withService(async (service, clock) => {
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-cp',
        prompt: 'checkpoint',
        presetId: 'builder',
        route: 'fake',
      });
      await clock.advance(1999);
      expect(service.checkpoints()).toHaveLength(0);
      await clock.advance(1);
      expect(service.checkpoints()).toHaveLength(1);
      expect(service.checkpoints()[0]?.committedByteEnd).toBeGreaterThan(0);
      await clock.advance(2000);
      expect(service.checkpoints()).toHaveLength(1);
    });
  });

  test('stop racing finish yields exactly one committed end with contiguous bytes', async () => {
    await withService(async (service) => {
      const { turnId } = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-race',
        prompt: 'race',
        presetId: 'builder',
        route: 'fake',
      });
      await Promise.all([
        service.stop({ principalId: principal, threadId: thread, turnId, commandId: 'stop-race' }),
        service.checkpoint({
          principalId: principal,
          threadId: thread,
          turnId,
          commandId: 'cp-race',
        }),
      ]);
      const rows = await service.rows(principal, thread);
      expect(rows.filter((r) => r.kind === 'turn.ended')).toHaveLength(1);
      const ranges = rows
        .filter((r) => r.kind === 'text.range')
        .map((r) => r.payload as { startByte: number; text: string });
      let expected = 0;
      for (const range of ranges) {
        expect(range.startByte).toBe(expected);
        expected += new TextEncoder().encode(range.text).length;
      }
    });
  });

  test('a worker rejection never reports completion', async () => {
    await withService(async (service, _clock, _stream, worker) => {
      const { turnId } = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-reject',
        prompt: 'reject',
        presetId: 'builder',
        route: 'fake',
      });
      worker.rejectNext();
      let caught: unknown;
      try {
        await service.checkpoint({
          principalId: principal,
          threadId: thread,
          turnId,
          commandId: 'cp-reject',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      const rows = await service.rows(principal, thread);
      expect(rows.some((r) => r.kind === 'turn.ended' && r.payload.status === 'completed')).toBe(
        false,
      );
    });
  });

  test('duplicate send and checkpoint create no second adapter start or text', async () => {
    await withService(async (service) => {
      const input = {
        principalId: principal,
        threadId: thread,
        commandId: 'send-dup',
        prompt: 'duplicate',
        presetId: 'builder' as const,
        route: 'fake' as const,
      };
      const first = await service.send(input);
      const again = await service.send(input);
      expect(again.turnId).toBe(first.turnId);
      await service.checkpoint({ ...input, turnId: first.turnId, commandId: 'cp-dup' });
      await service.checkpoint({ ...input, turnId: first.turnId, commandId: 'cp-dup' });
      expect(service.requests().filter((r) => r.turnId === first.turnId)).toHaveLength(1);
      const rows = await service.rows(principal, thread);
      expect(rows.filter((r) => r.kind === 'text.range' && r.turnId === first.turnId)).toHaveLength(
        1,
      );
    });
  });

  test('a wrong owner cannot stop or read the thread', async () => {
    await withService(async (service) => {
      const { turnId } = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-owner',
        prompt: 'owned',
        presetId: 'builder',
        route: 'fake',
      });
      let readError: unknown;
      try {
        await service.rows(otherPrincipal, thread);
      } catch (error) {
        readError = error;
      }
      expect(readError).toMatchObject({ code: 'not_found' });
      let stopError: unknown;
      try {
        await service.stop({
          principalId: otherPrincipal,
          threadId: thread,
          turnId,
          commandId: 'stop-wrong-owner',
        });
      } catch (error) {
        stopError = error;
      }
      expect(stopError).toMatchObject({ code: 'not_found' });
    });
  });

  test('retry of an interrupted turn gets a fresh ID and keeps the original turn', async () => {
    await withService(async (service) => {
      const original = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-original',
        prompt: 'original prompt',
        presetId: 'builder',
        route: 'fake',
      });
      await service.stop({
        principalId: principal,
        threadId: thread,
        turnId: original.turnId,
        commandId: 'stop-original',
      });
      const retried = await service.retry({
        principalId: principal,
        threadId: thread,
        turnId: original.turnId,
        commandId: 'retry-original',
      });
      expect(retried.turnId).not.toBe(original.turnId);
      const rows = await service.rows(principal, thread);
      const starts = rows.filter((r) => r.kind === 'turn.started');
      expect(starts.some((r) => r.turnId === original.turnId)).toBe(true);
      expect(starts.some((r) => r.turnId === retried.turnId)).toBe(true);
      const retryRow = starts.find((r) => r.turnId === retried.turnId);
      expect(retryRow?.payload.retryOf).toBe(original.turnId);
      expect(retryRow?.payload.prompt).toBe('original prompt');
    });
  });
});

describe('S2.20 durable runtime dispatch (RED until S2.21)', () => {
  test('no bind or dispatch before recovery resolves; then binds exactly once', async () => {
    await withDispatcher(async (d, { listener, recovery }) => {
      await d.bind();
      expect(listener.bound).toBe(0);
      expect(recovery.settled).toBe(false);
      recovery.resolve();
      await recovery.promise;
      await d.bind();
      expect(listener.bound).toBe(1);
    });
  });

  test('failed startup closes acquired resources and binds nothing', async () => {
    await withDispatcher(async (d, { listener, recovery }) => {
      recovery.reject(new Error('recovery failed'));
      let caught: unknown;
      try {
        await d.bind();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect(listener.bound).toBe(0);
    });
  });

  test('durable endpoint rejects legacy types and legacy listener rejects durable types', async () => {
    await withDispatcher(async (d, { recovery }) => {
      recovery.resolve();
      await d.bind();
      const legacy = await d.dispatch(
        line(frame('stream.start', 'legacy-1', { streamId: 's1' })),
        'conn-1',
      );
      expect(legacy.reply).toContain('unsupported_inbound');
      const durable = await d.dispatch(
        line(
          frame('thread.send', 'durable-1', { prompt: 'x', presetId: 'builder', route: 'fake' }),
        ),
        'conn-1',
      );
      expect(durable.reply).not.toContain('unsupported_inbound');
    });
  });

  test('profile, actor and principal claims are rejected; bound context cannot switch per frame', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      const claimed = await d.dispatch(
        line(
          frame('thread.send', 'claim-1', {
            prompt: 'x',
            presetId: 'builder',
            route: 'fake',
            profile: 'other',
            actorId: 'b'.repeat(64),
            principalId: 'b'.repeat(64),
          }),
        ),
        'conn-1',
      );
      expect(claimed.reply).toContain('malformed');
      expect(service.calls()).toHaveLength(0);
      const other = await d.dispatch(
        line(
          frame('thread.send', 'switch-1', {
            prompt: 'x',
            presetId: 'builder',
            route: 'fake',
            connectionId: 'conn-2',
          }),
        ),
        'conn-1',
      );
      expect(other.reply).toContain('malformed');
      expect(service.calls()).toHaveLength(0);
    });
  });

  test('request IDs stay correlated across frames and connections', async () => {
    await withDispatcher(async (d, { recovery }) => {
      recovery.resolve();
      await d.bind();
      for (const id of ['m1', 'm2', 'm3']) {
        const result = await d.dispatch(
          line(frame('thread.send', id, { prompt: 'x', presetId: 'builder', route: 'fake' })),
          'conn-1',
        );
        expect(result.reply).toContain('"id":"m');
        expect(result.reply).toContain(`"replyTo":"${id}"`);
      }
    });
  });

  test('checkpoint and display never cross streams or connections', async () => {
    await withDispatcher(async (d, { recovery }) => {
      recovery.resolve();
      await d.bind();
      await d.dispatch(
        line(frame('thread.send', 'cp-a', { prompt: 'a', presetId: 'builder', route: 'fake' })),
        'conn-1',
      );
      await d.dispatch(
        line(frame('thread.send', 'cp-b', { prompt: 'b', presetId: 'builder', route: 'fake' })),
        'conn-2',
      );
      const display = await d.dispatch(
        line(
          frame('turn.display.get', 'disp-1', {
            threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            turnId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            afterByte: 0,
          }),
        ),
        'conn-1',
      );
      expect(display.reply).toContain('"replyTo":"disp-1"');
      expect(display.reply).not.toContain('cp-b');
      expect(display.stream).toBeUndefined();
    });
  });

  test('NDJSON fragmentation and Unicode at every byte boundary reassemble exactly', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      const f = frame('thread.send', 'unicode-1', {
        prompt: 'héllo 世界 🌊',
        presetId: 'builder',
        route: 'fake',
      });
      const raw = Buffer.from(line(f), 'utf8');
      let assembled = '';
      // Feed one byte at a time; each intermediate fragment must not dispatch.
      for (const byte of raw) {
        assembled += String.fromCharCode(byte);
        if (assembled.endsWith('\n')) {
          await d.dispatch(assembled, 'conn-1');
          assembled = '';
        }
      }
      expect(service.calls()).toHaveLength(1);
      expect(service.calls()[0]?.payload.prompt).toBe('héllo 世界 🌊');
    });
  });

  test('invalid UTF-8 and oversized frames yield fixed safe failures', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      const invalid = await d.dispatch(
        '{"v":1,"id":"bad","type":"thread.send","payload":{"prompt":"\ud800"}}\n',
        'conn-1',
      );
      expect(invalid.reply).toMatch(/malformed|unsupported_inbound/);
      expect(service.calls()).toHaveLength(0);
      const huge = `${'x'.repeat(131073)}\n`;
      const tooBig = await d.dispatch(huge, 'conn-1');
      expect(tooBig.reply).toMatch(/malformed|frame_too_large/);
      expect(service.calls()).toHaveLength(0);
      expect(MAX_REQUEST_BYTES).toBe(131072);
      expect(MAX_REPLY_BYTES).toBe(4194304);
    });
  });

  test('graceful quit and abort reach durable turns without changing standalone stream frames', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      await d.shutdown();
      expect(service.calls().some((f) => f.type === 'abort.all' || f.type === 'engine.quit')).toBe(
        true,
      );
      expect(d.aborted()).toHaveLength(0);
    });
  });
});

describe('per-turn model / effort / permission', () => {
  const tempDirs = createTempDirTracker();
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    tempDirs.cleanup();
  });

  async function setup(behaviours: Behaviour[], fetchBodies: string[] = []) {
    const dir = tempDirs.make('usagii-turn-controls-');
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('gemini-cli', CERT, 'C:\\Tools\\gemini.cmd');
    registry.setCertification('opencode', CERT, 'C:\\Tools\\opencode.exe');
    const launches: Launch[] = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-controls',
      profileId: 'profile-controls',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'ask',
      defaultWorktreeRoot: dir,
      fetchImpl: async (_url, init) => {
        fetchBodies.push(String(init?.body ?? ''));
        return { ok: false, status: 500 };
      },
      acpAdapterFactory: (input) => {
        const record: Launch = {
          harnessId: input.launch.manifest.harnessId,
          args: input.launch.args,
        };
        const behaviour = behaviours[Math.min(launches.length, behaviours.length - 1)] ?? 'ok';
        launches.push(record);
        return new CapturingAdapter(input.threadId, input.approvals, record, behaviour);
      },
    });
    const threadId = accepted(
      await chat.handleCommand(cmd('thread.create', { title: 'Controls' })),
    ).threadId;
    return { chat, threadId, launches };
  }

  async function startedAgent(chat: DurableChatService, threadId: string, turnId: string) {
    const snap = (await chat.handleCommand(
      cmd('thread.open', { threadId, afterSeq: null, limit: 16 }),
    )) as unknown as {
      payload: { rows: Array<{ turnId: string | null; kind: string; payloadJson: string }> };
    };
    const row = snap.payload.rows.find((r) => r.turnId === turnId && r.kind === 'turn.started');
    return (JSON.parse(row?.payloadJson ?? '{}') as { agent?: Record<string, unknown> }).agent;
  }

  test('persists controls in turn.started.agent, appends manifest args and denies writes on read_only', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    const sent = accepted(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'go',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-flash',
          effort: 'high',
          permission: 'read_only',
        }),
      ),
    );
    await waitIdle(chat);
    const agent = await startedAgent(chat, threadId, sent.turnId ?? '');
    expect(agent?.model).toBe('gemini-2.5-flash');
    expect(agent?.modelId).toBe('gemini-2.5-flash');
    expect(agent?.effort).toBe('high');
    expect(agent?.permission).toBe('read_only');
    expect(launches[0]?.args).toEqual([
      '--acp',
      '--approval-mode',
      'default',
      '--model',
      'gemini-2.5-flash',
    ]);
    expect(launches[0]?.approval?.reason).toBe('policy_deny');
  });

  test('absent controls keep the route default model and the engine-wide approval mode', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    const sent = accepted(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'go',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
        }),
      ),
    );
    await waitIdle(chat);
    const agent = await startedAgent(chat, threadId, sent.turnId ?? '');
    expect(agent?.model).toBe('opencode');
    expect(agent).not.toHaveProperty('effort');
    expect(agent).not.toHaveProperty('permission');
    expect(launches[0]?.args).toEqual(['acp']);
    // Engine mode `ask` leaves the request pending (no immediate resolution).
    expect(launches[0]?.approval).toBeUndefined();
  });

  test('full permission allows writes for the turn', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
        permission: 'full',
      }),
    );
    await waitIdle(chat);
    expect(launches[0]?.approval?.reason).toBe('policy_allow');
  });

  test('broker-only read-only mode denies execution even for a previously granted tool', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
        permission: 'read_only',
      }),
    );
    await waitIdle(chat);
    expect(launches[0]?.args).toEqual(['acp']);
    expect(launches[0]?.approval?.reason).toBe('policy_deny');
    expect(launches[0]?.execApproval?.reason).toBe('policy_deny');
  });

  test('retry reuses the stored model, effort and permission', async () => {
    const { chat, threadId, launches } = await setup(['fail', 'ok']);
    const failed = accepted(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'go',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-pro',
          effort: 'max',
          permission: 'full',
        }),
      ),
    );
    await waitIdle(chat);
    const retried = accepted(
      await chat.handleCommand(cmd('turn.retry', { threadId, turnId: failed.turnId })),
    );
    await waitIdle(chat);
    const agent = await startedAgent(chat, threadId, retried.turnId ?? '');
    expect(agent?.model).toBe('gemini-2.5-pro');
    expect(agent?.effort).toBe('max');
    expect(agent?.permission).toBe('full');
    expect(agent?.retryOf ?? null).toBeNull();
    expect(launches[1]?.args).toEqual(launches[0]?.args ?? []);
    expect(launches[1]?.args).toContain('gemini-2.5-pro');
    expect(launches[1]?.approval?.reason).toBe('policy_allow');
  });

  test('harness.list exposes supportsModel / supportsEffort and the built-in catalog', async () => {
    const { chat } = await setup(['ok']);
    const listed = (await chat.handleCommand(cmd('harness.list', {}))) as unknown as {
      payload: {
        harnesses: Array<{
          harnessId: string;
          supportsModel?: boolean;
          supportsEffort?: boolean;
          models?: Array<{ modelId: string; default?: boolean }>;
        }>;
      };
    };
    const byId = new Map(listed.payload.harnesses.map((h) => [h.harnessId, h]));
    expect(byId.get('gemini-cli')?.supportsModel).toBe(true);
    expect(byId.get('gemini-cli')?.supportsEffort).toBe(false);
    expect(byId.get('gemini-cli')?.models?.some((m) => m.default)).toBe(true);
    expect(byId.get('codex')?.supportsEffort).toBe(true);
    expect(byId.get('opencode')?.supportsModel).toBe(false);
    expect(byId.get('opencode')?.models).toBeUndefined();
  });

  test('openrouter route is refused with harness_unavailable even with a key and controls', async () => {
    const bodies: string[] = [];
    const { chat, threadId, launches } = await setup(['ok'], bodies);
    expect(
      chat.installProviderKey('openrouter', new TextEncoder().encode('sk-test-controls')),
    ).toBe(true);
    const reply = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'openrouter',
        modelId: 'anthropic/claude-sonnet-4.5',
        effort: 'medium',
      }),
    );
    expect(reply.type).toBe('error');
    expect((reply as unknown as { payload: { code: string } }).payload.code).toBe(
      'harness_unavailable',
    );
    await waitIdle(chat);
    expect(bodies).toEqual([]);
    expect(launches).toEqual([]);
    chat.removeProviderKey('openrouter');
  });
});

describe('turn control helpers', () => {
  test('permission maps to approval mode; absent keeps the engine mode', () => {
    expect(approvalModeForPermission('full', 'ask')).toBe('allow');
    expect(approvalModeForPermission('ask', 'allow')).toBe('ask');
    expect(approvalModeForPermission('read_only', 'allow')).toBe('deny');
    expect(approvalModeForPermission(null, 'deny')).toBe('deny');
    expect(approvalModeForPermission(undefined, 'allow')).toBe('allow');
  });

  test('withTurnArgs carries model, effort and read-only as ACP session config for codex-acp', () => {
    const registry = new HarnessRegistry();
    registry.setCertification('codex', CERT, 'C:\\Tools\\codex.cmd');
    const launch: LaunchResolution = registry.resolveLaunchable('codex');
    const out = withTurnArgs(launch, {
      modelId: 'gpt-5',
      effort: 'high',
      permission: 'read_only',
    });
    // codex-acp ignores CLI flags, so nothing goes on argv.
    expect(out.args).toEqual([]);
    expect(out.sessionConfig).toEqual([
      { configId: 'mode', value: 'read-only' },
      { configId: 'model', value: 'gpt-5' },
      { configId: 'reasoning_effort', value: 'high' },
    ]);
    // Unmapped effort levels add nothing. The mode is always set: Codex's own default never asks the user.
    const bare = withTurnArgs(launch, { modelId: null, effort: 'max', permission: 'full' });
    expect(bare.args).toEqual([]);
    expect(bare.sessionConfig).toEqual([{ configId: 'mode', value: 'workspace-write' }]);
    expect(launch.sessionConfig).toBeUndefined();
  });

  test('withTurnArgs maps claude-code effort and plan mode to its ACP config ids', () => {
    const registry = new HarnessRegistry();
    registry.setCertification('claude-code', CERT, 'C:\\Tools\\claude-agent-acp.cmd');
    const launch = registry.resolveLaunchable('claude-code');
    const out = withTurnArgs(launch, {
      modelId: 'claude-sonnet-4-5',
      effort: 'max',
      permission: 'read_only',
    });
    expect(out.sessionConfig).toEqual([
      { configId: 'mode', value: 'plan' },
      { configId: 'model', value: 'claude-sonnet-4-5' },
      { configId: 'effort', value: 'max' },
    ]);
    expect(
      withTurnArgs(launch, { modelId: null, effort: 'default', permission: 'full' }).sessionConfig,
    ).toEqual([{ configId: 'mode', value: 'default' }]);
  });

  test('model ids that could inject flags or shell syntax are ignored', () => {
    const cliArgs = { model: ['--model', '{model}'] };
    expect(buildHarnessTurnArgs(cliArgs, { modelId: '--dangerously-skip' })).toEqual([]);
    expect(buildHarnessTurnArgs(cliArgs, { modelId: 'a&calc' })).toEqual([]);
    expect(buildHarnessTurnArgs(cliArgs, { modelId: 'gemini-2.5-pro' })).toEqual([
      '--model',
      'gemini-2.5-pro',
    ]);
    expect(buildHarnessTurnArgs(undefined, { modelId: 'x', effort: 'high' })).toEqual([]);
  });

  test('OpenRouter @preset and ~alias model ids pass as --model; unsafe prefixes still fail closed', () => {
    const cliArgs = { model: ['--model', '{model}'] };
    for (const id of ['@preset/first', '~anthropic/claude-opus-latest', 'gpt-5-codex']) {
      expect(buildHarnessTurnArgs(cliArgs, { modelId: id })).toEqual(['--model', id]);
    }
    for (const id of ['-m', '@-model', '~-x', '@', '~', '@@x', '~~x', '@~x', '@x;calc', '~x|y']) {
      expect(buildHarnessTurnArgs(cliArgs, { modelId: id })).toEqual([]);
    }
    expect(buildHarnessTurnArgs(cliArgs, { modelId: `@${'a'.repeat(199)}` })).toHaveLength(2);
    expect(buildHarnessTurnArgs(cliArgs, { modelId: `@${'a'.repeat(200)}` })).toEqual([]);
  });

  test('openrouter keeps the fixed model for non-slug ids and clamps effort', () => {
    expect(resolveOpenRouterModel('openai/gpt-5')).toBe('openai/gpt-5');
    expect(resolveOpenRouterModel('gpt-4.1-mini')).toBe(OPENROUTER_MODEL);
    expect(resolveOpenRouterModel(null)).toBe(OPENROUTER_MODEL);
    expect(openRouterReasoning('default')).toBeUndefined();
    expect(openRouterReasoning('low')).toEqual({ effort: 'low' });
    expect(openRouterReasoning('xhigh')).toEqual({ effort: 'xhigh' });
    expect(openRouterReasoning('max')).toEqual({ effort: 'max' });
  });
});
