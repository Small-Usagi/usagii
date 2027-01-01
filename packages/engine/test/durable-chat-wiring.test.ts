import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Message, serializeUserTurnEnvelope } from '@usagii/shared';
import type { AcpAdapterOptions } from '../src/acp/adapter';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ExtensionHost } from '../src/extensions/extension-host';
import type { TurnQueue } from '../src/orchestrator/turn-queue';
import {
  DurableChatError,
  DurableChatService,
  type DurableInboundMessage,
} from '../src/turns/durable-chat';
import { cleanupTempDirs, createTempDirTracker } from './helpers/temp-dir';
import { waitFor as waitForCondition } from './helpers/timing';

/** End-to-end wiring of extension hooks, rewind capture and durable queued follow-ups. */

interface Captured {
  prompt: string;
  turnId: string;
  interceptToolCall?: AcpAdapterOptions['interceptToolCall'];
  onBeforeWrite?: AcpAdapterOptions['onBeforeWrite'];
  images?: TurnInput['images'];
  /** What reached it during the turn. */
  steered: string[];
}

class GatedAdapter implements AdapterContract {
  constructor(
    private readonly record: Captured,
    private readonly gate: Promise<void>,
    private readonly behaviour: 'ok' | 'fail',
    private readonly duringTurn?: (record: Captured) => Promise<void> | void,
    steers = false,
  ) {
    if (!steers) return;
    this.steer = (take) => {
      const text = take();
      if (text) record.steered.push(text);
      return true;
    };
  }

  readonly steer?: AdapterContract['steer'];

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
    const { record, gate, behaviour, duringTurn } = this;
    record.prompt = turn.prompt;
    record.turnId = turn.turnId;
    record.images = turn.images;
    return (async function* () {
      yield { kind: 'text', text: 'ok', tokenIndex: 0 } as AdapterEvent;
      await duringTurn?.(record);
      await gate;
      yield {
        kind: 'tool_call_update',
        sessionId: 's',
        toolCallId: 'tool',
        ordinal: 1,
        status: 'completed',
      } as AdapterEvent;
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

const waitFor = (cond: () => boolean, label: string): Promise<void> =>
  waitForCondition(cond, { label });

function idle(chat: DurableChatService): boolean {
  return (chat as unknown as { activeTurns: Map<string, unknown> }).activeTurns.size === 0;
}

describe('DurableChatService wiring: hooks, rewind capture, durable queue', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    cleanupTempDirs(dirs);
  });

  async function setup(
    plan: Array<{
      behaviour?: 'ok' | 'fail';
      gate?: Promise<void>;
      duringTurn?: (r: Captured) => Promise<void> | void;
      steers?: boolean;
    }>,
    existing?: { dir: string; worker: SqliteWorkerClient },
  ) {
    const dir = existing?.dir ?? mkdtempSync(join(tmpdir(), 'usagii-wiring-'));
    if (!existing) dirs.push(dir);
    let worker = existing?.worker;
    if (!worker) {
      worker = new SqliteWorkerClient();
      await worker.open(join(dir, 'profile.sqlite'));
      workers.push(worker);
    }
    const registry = new HarnessRegistry();
    registry.setCertification('gemini-cli', CERT, 'C:\\Tools\\gemini.cmd');
    const captured: Captured[] = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-wiring',
      profileId: 'profile-wiring',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'allow',
      defaultWorktreeRoot: dir,
      acpAdapterFactory: (input) => {
        const step = plan[Math.min(captured.length, plan.length - 1)] ?? {};
        const record: Captured = {
          prompt: '',
          turnId: '',
          steered: [],
          interceptToolCall: input.interceptToolCall,
          onBeforeWrite: input.onBeforeWrite,
        };
        captured.push(record);
        return new GatedAdapter(
          record,
          step.gate ?? Promise.resolve(),
          step.behaviour ?? 'ok',
          step.duringTurn,
          step.steers,
        );
      },
    });
    const send = (threadId: string, prompt: string, extra: Record<string, unknown> = {}) =>
      chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          ...extra,
        }),
      );
    return { chat, worker, dir, captured, send };
  }

  async function newThread(chat: DurableChatService): Promise<string> {
    return accepted(await chat.handleCommand(cmd('thread.create', { title: 'Wiring' }))).threadId;
  }

  test('a chip preview reads what a send would, with secrets hidden, in a chat and before one exists', async () => {
    const { chat, dir, captured, send } = await setup([{}]);
    const secret = `sk-proj-${'Q7w9ZxT3bLm5'.repeat(4)}`;
    writeFileSync(join(dir, 'notes.txt'), `Portfolio\nOPENAI_API_KEY=${secret}\n`);
    const file = { ref: '!file:notes.txt', kind: 'file' };
    const threadId = await newThread(chat);
    for (const place of [{ threadId }, { project: dir }]) {
      const read = await chat.previewContext(place, file);
      expect(read).toMatchObject({ secrets: 1 });
      expect(read?.tokens).toBeGreaterThan(0);
      expect(read?.text).toContain('Portfolio');
      expect(read?.text).not.toContain(secret);
    }
    // No project, no file; and text the window holds is masked the same way.
    expect(await chat.previewContext({}, file)).toBeNull();
    const terminal = { ref: '!terminal', kind: 'terminal', content: `OPENAI_API_KEY=${secret}` };
    expect((await chat.previewContext({}, terminal))?.text).not.toContain(secret);

    const shown = (await chat.previewContext({ threadId }, file))?.text ?? '';
    await send(
      threadId,
      serializeUserTurnEnvelope({
        prompt: 'Read it',
        pills: [{ prefix: '!', kind: 'file', ref: file.ref }],
      }),
    );
    await waitFor(() => captured.length === 1 && captured[0]?.prompt !== '', 'the turn');
    expect(captured[0]?.prompt).toContain(shown.trim());
    await waitFor(() => idle(chat), 'idle');
  });

  test('input.receive hooks rewrite the prompt, append context, and block with prompt_blocked', async () => {
    const { chat, captured, send } = await setup([{}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'policy',
      point: 'input.receive',
      handler: (p) =>
        p.text.includes('forbidden')
          ? { decision: 'block', reason: 'nope' }
          : {
              decision: 'replace',
              payload: {
                text: p.text.toUpperCase(),
                context: [{ label: 'Rule', text: 'be nice' }],
              },
            },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);

    accepted(await send(threadId, 'hello'));
    await waitFor(() => idle(chat), 'turn idle');
    expect(captured[0]?.prompt).toBe('HELLO\n\n[Extension context: Rule (policy)]\nbe nice');

    let code: unknown;
    try {
      await send(threadId, 'forbidden thing');
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    // handleCommand may surface errors as an error frame instead of throwing.
    if (code === undefined) {
      const reply = (await send(threadId, 'forbidden thing')) as unknown as {
        type: string;
        payload: { code?: string };
      };
      code = reply.payload?.code;
    }
    expect(code).toBe('prompt_blocked');
    expect(captured).toHaveLength(1);
  });

  test('ACP turns receive a tool.call gate wired to extension hooks', async () => {
    const { chat, captured, send } = await setup([{}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'dlp',
      point: 'tool.call',
      handler: (p) =>
        p.name.includes('secret') ? { decision: 'block', reason: 'dlp' } : { decision: 'continue' },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'go'));
    await waitFor(() => idle(chat), 'turn idle');
    const gate = captured[0]?.interceptToolCall;
    expect(gate).toBeDefined();
    expect((await gate?.({ callId: 'c', name: 'read:secret', arguments: {} }))?.blocked).toBe(true);
    expect((await gate?.({ callId: 'c', name: 'read:ok', arguments: {} }))?.blocked).toBe(false);
  });

  test('brokered writes capture pre-edit checkpoints that rewindThreadFromTurn restores', async () => {
    const { chat, captured, send, dir } = await setup([
      {
        duringTurn: async (r) => {
          const file = join(dir, 'note.txt');
          await r.onBeforeWrite?.(file, r.turnId);
          writeFileSync(file, 'agent edit', 'utf8');
        },
      },
    ]);
    writeFileSync(join(dir, 'note.txt'), 'original', 'utf8');
    const threadId = await newThread(chat);
    const sent = accepted(await send(threadId, 'edit it'));
    await waitFor(() => idle(chat), 'turn idle');
    expect(captured[0]?.onBeforeWrite).toBeDefined();
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('agent edit');
    expect(chat.hasTurnCheckpoint(threadId, sent.turnId ?? '')).toBe(true);

    const result = await chat.rewindThreadFromTurn({ threadId, turnId: sent.turnId ?? '' });
    expect(result.rewound).toBe(true);
    expect(result.restoredFiles).toEqual(['note.txt']);
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('original');
  });

  test('a failed turn still dispatches queued follow-ups; leftover steer notes become follow-ups', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send } = await setup([{ gate, behaviour: 'fail' }, {}, {}]);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'first'));
    await waitFor(() => captured.length === 1, 'first turn started');
    await send(threadId, 'steer me', { queueMode: 'steer' });
    await send(threadId, 'then this', { queueMode: 'queue' });
    release();
    await waitFor(() => captured.length === 3 && idle(chat), 'follow-ups dispatched');
    // This harness can't be steered, so the note runs first, then the queued follow-up.
    expect(captured.map((c) => c.prompt)).toEqual(['first', 'steer me', 'then this']);
  });

  test('a steer reaches the running harness; one with an attachment waits for its own turn', async () => {
    for (const attached of [false, true]) {
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const { chat, captured, send, dir } = await setup([{ gate, steers: true }, {}]);
      const threadId = await newThread(chat);
      accepted(await send(threadId, 'first'));
      await waitFor(() => captured.length === 1, 'first turn started');
      const image = { mediaType: 'image/png', width: 1, height: 1 } as const;
      const contentBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const { digest } = new DiskBlobStore(join(dir, 'blobs')).put({ ...image, contentBase64 });
      const parts = [
        { kind: 'text', text: 'steer me' },
        { kind: 'image', digest, ...image, label: 'a.png' },
      ];
      accepted(
        await send(threadId, 'steer me', { queueMode: 'steer', ...(attached ? { parts } : {}) }),
      );
      release();
      const turns = attached ? 2 : 1;
      await waitFor(() => captured.length === turns && idle(chat), 'idle');
      expect(captured[0]?.steered).toEqual(attached ? [] : ['[Mid-stream steer 1]: steer me']);
      const open = cmd('thread.open', { threadId, afterSeq: null, limit: 64 });
      const { rows } = (await chat.handleCommand(open)).payload as {
        rows: { kind: string; payloadJson?: string }[];
      };
      const steers = rows.filter((row) => row.kind === 'turn.steer');
      expect(steers.map((row) => JSON.parse(row.payloadJson ?? '{}').prompt)).toEqual(
        attached ? [] : ['steer me'],
      );
      expect(rows.some((row) => row.kind === 'thought.range')).toBe(false);
      if (!attached) continue;
      expect(captured[1]?.prompt).toContain('steer me');
      expect(captured[1]?.images?.map((sent) => sent.dataBase64)).toEqual([contentBase64]);
    }
  });

  test('a queued message made a steer goes through the prompt hooks first', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send } = await setup([{ gate, steers: true }, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'rule',
      point: 'input.receive',
      handler: (p) =>
        p.text === 'forbidden'
          ? { decision: 'block', reason: 'no' }
          : { decision: 'replace', payload: { text: p.text.toUpperCase(), context: [] } },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'first'));
    await waitFor(() => captured.length === 1, 'first turn started');
    for (const prompt of ['fine', 'forbidden']) {
      chat.enqueueMidStreamTurn({ id: `q-${prompt}`, threadId, prompt, mode: 'queue' });
    }
    const promote = (itemId: string) =>
      chat.handleCommand(cmd('queue.promote', { threadId, itemId }));
    expect((await promote('q-fine')).payload).toMatchObject({ changed: true });
    expect((await promote('q-forbidden')).payload).toMatchObject({ code: 'prompt_blocked' });
    chat.cancelQueuedTurn(threadId, 'q-forbidden');
    release();
    await waitFor(() => idle(chat), 'idle');
    expect(captured[0]?.steered).toEqual(['[Mid-stream steer 1]: FINE']);
  });

  test('a queued message made a steer stays queued when its turn ends during the hooks', async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const { chat, captured, send } = await setup([
      { gate: gates[0]?.promise, steers: true },
      { gate: gates[1]?.promise, steers: true },
      {},
    ]);
    const hook = Promise.withResolvers<void>();
    let slow = true;
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'later' && slow) await hook.promise;
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'first'));
    await waitFor(() => captured.length === 1, 'first turn started');
    await send(threadId, 'second', { queueMode: 'queue' });
    await send(threadId, 'later', { queueMode: 'queue' });
    const itemId = chat.listQueuedTurns(threadId).queue[1]?.id;
    const promoted = chat.handleCommand(cmd('queue.promote', { threadId, itemId }));
    gates[0]?.resolve();
    await waitFor(() => captured[1]?.prompt === 'second', 'second turn started');
    slow = false;
    hook.resolve();
    expect((await promoted).payload).toMatchObject({ changed: false });
    gates[1]?.resolve();
    await waitFor(() => captured.length === 3 && idle(chat), 'all done');
    expect(captured[1]?.steered).toEqual([]);
    expect(captured[2]?.prompt).toBe('later');
  });

  test('queued follow-ups survive an engine restart and resume when the idle thread is opened', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const first = await setup([{ gate }]);
    const threadId = await newThread(first.chat);
    accepted(await first.send(threadId, 'long running'));
    await waitFor(() => first.captured.length === 1, 'turn started');
    await first.send(threadId, 'after restart', { queueMode: 'queue' });
    // Simulate a crash: the in-memory service is dropped without finishing the turn.
    const rows = await first.worker.threadOp<unknown[]>('listQueuedFollowups', {});
    expect(rows).toHaveLength(1);

    const second = await setup([{}], { dir: first.dir, worker: first.worker });
    await second.chat.recover();
    expect(second.chat.listQueuedTurns(threadId).queue.map((q) => q.prompt)).toEqual([
      'after restart',
    ]);
    await second.chat.handleCommand(cmd('thread.open', { threadId, afterSeq: null, limit: 16 }));
    await waitFor(() => second.captured.length === 1 && idle(second.chat), 'resumed');
    expect(second.captured[0]?.prompt).toBe('after restart');
    expect(await first.worker.threadOp<unknown[]>('listQueuedFollowups', {})).toHaveLength(0);
    release();
  });

  test('handleCommand dispatches turn.rewind, queue.list/promote/cancel and emits queue.updated pushes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send, dir } = await setup([
      {
        duringTurn: async (r) => {
          const file = join(dir, 'rewound.ts');
          await r.onBeforeWrite?.(file, r.turnId);
          writeFileSync(file, 'mutated', 'utf8');
        },
      },
      { gate },
      {},
      {},
    ]);
    writeFileSync(join(dir, 'rewound.ts'), 'initial', 'utf8');

    const pushes: Array<{
      type: string;
      items: Array<{ id: string; mode: string; status: string }>;
    }> = [];
    const unsub = chat.subscribeGenUi((frame) => {
      if (frame.type === 'queue.updated') {
        pushes.push({
          type: frame.type,
          items: frame.payload.items.map((i) => ({ id: i.id, mode: i.mode, status: i.status })),
        });
      }
    });

    const threadId = await newThread(chat);
    const firstTurn = accepted(await send(threadId, 'turn 1'));
    await waitFor(() => idle(chat), 'turn 1 idle');

    // checkpoint.list reports only turns that captured a pre-edit file.
    const ckpt = await chat.handleCommand(cmd('checkpoint.list', { threadId }));
    expect(ckpt.type).toBe('checkpoint.list.result');
    if (ckpt.type === 'checkpoint.list.result') {
      expect(ckpt.payload.turnIds).toEqual([firstTurn.turnId ?? '']);
    }

    // Rewind via handleCommand
    const rewindReply = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId: firstTurn.turnId ?? '' }),
    );
    expect(rewindReply.type).toBe('turn.rewind.result');
    if (rewindReply.type === 'turn.rewind.result') {
      expect(rewindReply.payload.rewound).toBe(true);
      expect(rewindReply.payload.restoredFiles).toEqual(['rewound.ts']);
      expect(rewindReply.payload.skippedFiles).toEqual([]);
      expect(rewindReply.payload.restoredCount).toBe(1);
      expect(rewindReply.payload.removedCount).toBe(0);
      expect(rewindReply.payload.truncated).toBe(false);
      // Only code is restored, whatever scope was requested.
      expect(rewindReply.payload.scope).toBe('code');
      expect(rewindReply.payload.turnsIncluded).toBe(1);
    }
    expect(readFileSync(join(dir, 'rewound.ts'), 'utf8')).toBe('initial');

    // Start active turn, test queue.list / queue.promote / queue.cancel + queue.updated pushes
    accepted(await send(threadId, 'turn 2'));
    await waitFor(() => captured.length === 2, 'turn 2 active');

    // While active, turn.rewind rejects with thread_busy
    const busyReply = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId: firstTurn.turnId ?? '' }),
    );
    expect(busyReply.type).toBe('error');
    if (busyReply.type === 'error') {
      expect(busyReply.payload.code).toBe('thread_busy');
    }

    await send(threadId, 'queued one', { queueMode: 'queue' });
    await send(threadId, 'queued two', { queueMode: 'queue' });

    const listed = await chat.handleCommand(cmd('queue.list', { threadId }));
    expect(listed.type).toBe('queue.items');
    if (listed.type === 'queue.items') {
      expect(listed.payload.items).toHaveLength(2);
      expect(listed.payload.items.map((i) => i.status)).toEqual(['queued', 'queued']);

      const firstId = listed.payload.items[0]?.id ?? '';
      const secondId = listed.payload.items[1]?.id ?? '';

      const promoted = await chat.handleCommand(
        cmd('queue.promote', { threadId, itemId: firstId }),
      );
      expect(promoted.type).toBe('queue.items');
      if (promoted.type === 'queue.items') {
        expect(promoted.payload.changed).toBe(true);
        expect(promoted.payload.items.find((i) => i.id === firstId)?.status).toBe('steer_queued');
      }

      const cancelled = await chat.handleCommand(
        cmd('queue.cancel', { threadId, itemId: secondId }),
      );
      expect(cancelled.type).toBe('queue.items');
      if (cancelled.type === 'queue.items') {
        expect(cancelled.payload.changed).toBe(true);
        expect(cancelled.payload.items.map((i) => i.id)).toEqual([firstId]);
      }

      // A second cancel of the same item is a reported no-op, not a silent success.
      const again = await chat.handleCommand(cmd('queue.cancel', { threadId, itemId: secondId }));
      if (again.type === 'queue.items') expect(again.payload.changed).toBe(false);

      // Pushes mirror each change in order: enqueue, enqueue, promote, cancel.
      expect(pushes.slice(0, 4).map((p) => p.items.map((i) => `${i.id}:${i.status}`))).toEqual([
        [`${firstId}:queued`],
        [`${firstId}:queued`, `${secondId}:queued`],
        [`${firstId}:steer_queued`, `${secondId}:queued`],
        [`${firstId}:steer_queued`],
      ]);
    }
    release();
    // The promoted follow-up runs next; ending the test earlier would delete its files while it works.
    await waitFor(() => captured.length === 3 && idle(chat), 'follow-up finished');
    unsub();
  });

  test('turn.rewind reply caps lists, drops non-relative paths and keeps true counts', async () => {
    const { chat } = await setup([{}]);
    const threadId = await newThread(chat);
    const many = Array.from({ length: 600 }, (_, i) => `src/f${i}.ts`);
    (chat as unknown as { rewindThreadFromTurn: unknown }).rewindThreadFromTurn = async () => ({
      rewound: true,
      restoredFiles: [...many, 'C:\\abs\\leak.ts'],
      removedFiles: ['/etc/passwd'],
      skippedFiles: [],
      scope: 'both',
      turnsIncluded: 3,
    });
    const reply = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId: '11111111-1111-4111-8111-111111111111' }),
    );
    expect(reply.type).toBe('turn.rewind.result');
    if (reply.type === 'turn.rewind.result') {
      expect(reply.payload.restoredFiles).toHaveLength(512);
      expect(reply.payload.restoredFiles.some((p) => p.includes('leak'))).toBe(false);
      expect(reply.payload.restoredCount).toBe(601);
      expect(reply.payload.removedFiles).toEqual([]);
      expect(reply.payload.removedCount).toBe(1);
      expect(reply.payload.truncated).toBe(true);
      expect(reply.payload.scope).toBe('both');
    }
  });

  test('queue.promote is refused on an idle thread and the wire prompt is the user original', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send } = await setup([{ gate }, {}, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'ctx',
      point: 'input.receive',
      handler: (p) => ({
        decision: 'replace',
        payload: { text: p.text, context: [{ label: 'Ctx', text: 'EXTENSION CONTEXT' }] },
      }),
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1, 'turn 1 active');
    await send(threadId, 'my steer', { queueMode: 'steer' });
    const listed = await chat.handleCommand(cmd('queue.list', { threadId }));
    if (listed.type === 'queue.items') {
      expect(listed.payload.items.map((i) => i.prompt)).toEqual(['my steer']);
    }
    release();
    await waitFor(() => idle(chat), 'idle');

    // Idle thread: seed a queued item directly, then try to promote it.
    chat.enqueueMidStreamTurn({ id: 'q-idle', threadId, prompt: 'later', mode: 'queue' });
    const promoted = await chat.handleCommand(cmd('queue.promote', { threadId, itemId: 'q-idle' }));
    if (promoted.type === 'queue.items') {
      expect(promoted.payload.changed).toBe(false);
      expect(promoted.payload.items.find((i) => i.id === 'q-idle')?.status).toBe('queued');
    }
  });

  test('a steer whose turn ends while hooks run starts a fresh turn instead of stranding', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((r) => {
      releaseHook = r;
    });
    const { chat, captured, send } = await setup([{ gate }, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'late steer') await hookGate;
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1, 'turn 1 active');

    const pending = send(threadId, 'late steer', { queueMode: 'steer' });
    // The turn finishes while the steer's hook is still running.
    release();
    await waitFor(() => idle(chat), 'turn 1 idle');
    releaseHook();
    await pending;

    await waitFor(() => captured.length === 2 && idle(chat), 'fresh turn ran');
    expect(captured[1]?.prompt).toContain('late steer');
    expect(chat.listQueuedTurns(threadId).steer).toHaveLength(0);
  });

  test('a send stopped while it resolves is refused, not reported as buffered (PR 9)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((r) => {
      releaseHook = r;
    });
    const { chat, captured, send } = await setup([{ gate }, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'stopped steer') await hookGate;
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1, 'turn 1 active');

    const pending = send(threadId, 'stopped steer', { queueMode: 'steer' });
    expect(chat.requestAbortThread(threadId)).toBe(true);
    releaseHook();
    const reply = await pending;
    expect(reply.type).toBe('error');
    expect((reply.payload as { code?: string }).code).toBe('send_stopped');
    release();
    await waitFor(() => idle(chat), 'idle');
    expect(captured).toHaveLength(1);
    expect(chat.listQueuedTurns(threadId).steer).toHaveLength(0);
    expect(chat.listQueuedTurns(threadId).queue).toHaveLength(0);
  });

  test('a steer whose turn ended and was followed by another waits as a follow-up (PR 9)', async () => {
    let release1!: () => void;
    const gate1 = new Promise<void>((r) => {
      release1 = r;
    });
    let release2!: () => void;
    const gate2 = new Promise<void>((r) => {
      release2 = r;
    });
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((r) => {
      releaseHook = r;
    });
    const { chat, captured, send } = await setup([{ gate: gate1 }, { gate: gate2 }, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'late steer') await hookGate;
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1, 'turn 1 active');

    const pending = send(threadId, 'late steer', { queueMode: 'steer' });
    release1();
    await waitFor(() => idle(chat), 'turn 1 idle');
    accepted(await send(threadId, 'turn 2'));
    await waitFor(() => captured.length === 2, 'turn 2 active');
    releaseHook();
    accepted(await pending);

    // Not injected into turn 2: it waits behind it and runs as its own turn.
    expect(chat.listQueuedTurns(threadId).steer).toHaveLength(0);
    expect(chat.listQueuedTurns(threadId).queue.map((q) => q.prompt)).toEqual(['late steer']);
    release2();
    await waitFor(() => captured.length === 3 && idle(chat), 'follow-up ran');
    expect(captured[2]?.prompt).toContain('late steer');
  });

  test('retained prompts are evicted once their turn is superseded or replays closed (PR #49 R16)', async () => {
    const { chat, captured } = await setup([{}, {}]);
    const internals = chat as unknown as {
      retainedQueuedTurns: Map<string, unknown>;
      persistInitialTurnState: (input: unknown) => Promise<void>;
    };
    const realPersist = internals.persistInitialTurnState.bind(chat);
    let failSetup = true;
    internals.persistInitialTurnState = async (input) => {
      if (failSetup) throw new Error('setup failed');
      return realPersist(input);
    };
    const threadId = await newThread(chat);
    const sendAs = (id: string, prompt: string) =>
      chat.handleCommand({
        v: 1,
        id,
        type: 'thread.send',
        payload: { threadId, prompt, presetId: 'builder', route: 'acp', harnessId: 'gemini-cli' },
      } as unknown as DurableInboundMessage);
    const failedId = randomUUID();
    expect((await sendAs(failedId, 'first')).type).toBe('error');
    expect(internals.retainedQueuedTurns.has(failedId)).toBe(true);
    // A later send starts a new turn, which closes the earlier open one: its prompt is released.
    failSetup = false;
    accepted(await sendAs(randomUUID(), 'second'));
    expect(internals.retainedQueuedTurns.has(failedId)).toBe(false);
    await waitFor(() => captured.length === 1 && idle(chat), 'second turn done');

    // A replay that finds its turn closed releases the retained prompt too.
    failSetup = true;
    const otherId = randomUUID();
    expect((await sendAs(otherId, 'third')).type).toBe('error');
    expect(internals.retainedQueuedTurns.has(otherId)).toBe(true);
    const turnId = (internals.retainedQueuedTurns.get(otherId) as { turnId: string }).turnId;
    await (chat as unknown as { worker: SqliteWorkerClient }).worker.turn('finishTurn', {
      principalId: 'principal-wiring',
      threadId,
      turnId,
      commandId: `${otherId}:test-close`.slice(0, 64),
      status: 'stopped',
      needsReview: false,
      reason: 'interrupted',
      usage: null,
    });
    failSetup = false;
    accepted(await sendAs(otherId, 'third'));
    expect(internals.retainedQueuedTurns.has(otherId)).toBe(false);
    expect(captured).toHaveLength(1);
  });

  test('a queued-turn retirement stays pending and retried until finishTurn commits (PR #49 R15)', async () => {
    const { chat, captured, worker } = await setup([{}, {}]);
    const internals = chat as unknown as {
      retainedQueuedTurns: Map<string, { turnId: string }>;
      retiringQueuedTurns: Map<string, unknown>;
      retireRetryDelaysMs: number[];
      persistInitialTurnState: (input: unknown) => Promise<void>;
      retireRetainedQueuedTurn: (cmdId: string, threadId: string) => void;
    };
    internals.retireRetryDelaysMs = [30];
    const realPersist = internals.persistInitialTurnState.bind(chat);
    let failSetup = true;
    internals.persistInitialTurnState = async (input) => {
      if (failSetup) throw new Error('setup failed');
      return realPersist(input);
    };
    const threadId = await newThread(chat);
    const id = randomUUID();
    const sendAs = () =>
      chat.handleCommand({
        v: 1,
        id,
        type: 'thread.send',
        payload: {
          threadId,
          prompt: 'p',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
        },
      } as unknown as DurableInboundMessage);
    expect((await sendAs()).type).toBe('error');
    failSetup = false;
    const realTurn = worker.turn.bind(worker);
    let failFinish = 1;
    let finishAttempts = 0;
    // The retry's finishTurn waits on this gate, so the assertions below never race the retry
    // timer (on a slow runner the in-between send can outlast the retry delay).
    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((r) => {
      releaseRetry = r;
    });
    (worker as unknown as { turn: typeof worker.turn }).turn = (async (
      method: string,
      input: unknown,
    ) => {
      if (method === 'finishTurn') {
        finishAttempts += 1;
        if (failFinish > 0) {
          failFinish -= 1;
          throw new Error('SQLITE_BUSY');
        }
        await retryGate;
      }
      return realTurn(method as never, input as never);
    }) as typeof worker.turn;
    internals.retireRetainedQueuedTurn(id, threadId);
    // The first finishTurn failed and the retry is parked on the gate: still retiring, and the
    // abandoned send can never launch.
    await waitFor(() => finishAttempts >= 2, 'retirement retried');
    expect(internals.retiringQueuedTurns.has(id)).toBe(true);
    expect((await sendAs()).type).toBe('error');
    expect(captured).toHaveLength(0);
    releaseRetry();
    await waitFor(() => !internals.retiringQueuedTurns.has(id), 'retirement committed');
    // Closed now: a resend only repeats the acceptance.
    accepted(await sendAs());
    await Bun.sleep(50);
    expect(captured).toHaveLength(0);
  });

  test('abortAll cancels a self-heal send still awaiting its prompt hooks (PR #49 R14)', async () => {
    const { chat, captured, send } = await setup([{}, {}]);
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((r) => {
      releaseHook = r;
    });
    let hookEntered = false;
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'HEAL') {
          hookEntered = true;
          await hookGate;
        }
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1 && idle(chat), 'turn 1 done');
    const origin = captured[0]?.turnId ?? '';
    const suppressed: string[] = [];
    const internals = chat as unknown as {
      suppressSelfHeal: (threadId: string, origin: { turnId: string }) => Promise<void>;
      dispatchSelfHealTurn: (
        threadId: string,
        origin: { turnId: string; presetId: string; worktreeRootKey: string | null },
        context: { attempt: number; sendPayload: Record<string, unknown> },
        prompt: string,
      ) => void;
    };
    internals.suppressSelfHeal = async (_t, o) => {
      suppressed.push(o.turnId);
    };
    internals.dispatchSelfHealTurn(
      threadId,
      { turnId: origin, presetId: 'builder', worktreeRootKey: null },
      {
        attempt: 1,
        sendPayload: {
          threadId,
          prompt: 'turn 1',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
        },
      },
      'HEAL',
    );
    await waitFor(() => hookEntered, 'self-heal hook running');
    await chat.abortAll();
    releaseHook();
    await waitFor(() => suppressed.length === 1, 'self-heal suppressed');
    await Bun.sleep(50);
    // No turn was admitted after shutdown began.
    expect(captured).toHaveLength(1);
    expect(suppressed).toEqual([origin]);
  });

  test('turn.rewind reads the attempt-level reason, never a skipped file named `_` (PR #49 R17)', async () => {
    const { chat } = await setup([{}]);
    const threadId = await newThread(chat);
    let next: Record<string, unknown> = {};
    (chat as unknown as { rewindThreadFromTurn: unknown }).rewindThreadFromTurn = async () => next;
    const rewind = async () => {
      const reply = await chat.handleCommand(
        cmd('turn.rewind', { threadId, turnId: '11111111-1111-4111-8111-111111111111' }),
      );
      if (reply.type !== 'turn.rewind.result') throw new Error(reply.type);
      return reply.payload;
    };
    // A retry that wrote nothing new and still skips a file literally named `_`.
    next = {
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: ['_'],
      skippedReasons: { _: 'now_a_directory' },
      scope: 'code',
      turnsIncluded: 1,
    };
    const partial = await rewind();
    expect(partial.outcome).toBe('partial');
    expect(partial.refusalReason).toBeUndefined();
    expect(partial.skippedFiles).toEqual(['_']);
    // A genuine pre-write refusal is still reported as one.
    next = {
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: [],
      skippedReasons: { _: 'no_checkpoint' },
      attemptReason: 'no_checkpoint',
      scope: 'code',
      turnsIncluded: 0,
    };
    const refused = await rewind();
    expect(refused.outcome).toBe('refused');
    expect(refused.refusalReason).toBe('no_checkpoint');
  });

  test('turn.rewind restores code by default and refuses the conversation on its own', async () => {
    const { chat } = await setup([{}]);
    const threadId = await newThread(chat);
    const turnId = '11111111-1111-4111-8111-111111111111';
    // Hiding messages while the files stay as they are is not offered: a refusal, never a success
    // claim for something that did not happen.
    const refused = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId, scope: 'conversation' }),
    );
    expect(refused).toMatchObject({
      type: 'turn.rewind.result',
      payload: { rewound: false, outcome: 'refused', refusalReason: 'scope_not_supported' },
    });

    const scopes: unknown[] = [];
    (chat as unknown as { rewindThreadFromTurn: unknown }).rewindThreadFromTurn = async (input: {
      scope?: string;
    }) => {
      scopes.push(input.scope);
      return {
        rewound: true,
        restoredFiles: ['src/a.ts'],
        removedFiles: [],
        skippedFiles: [],
        scope: input.scope,
        turnsIncluded: 1,
      };
    };
    await chat.handleCommand(cmd('turn.rewind', { threadId, turnId }));
    await chat.handleCommand(cmd('turn.rewind', { threadId, turnId, scope: 'both' }));
    expect(scopes).toEqual(['code', 'both']);
  });
});

describe('DurableChatService replay, queue dispatch & admission regressions', () => {
  const temps = createTempDirTracker({ realpath: true });
  const tempDir = temps.make;
  afterEach(() => {
    temps.cleanup();
  });

  const THREAD = '11111111-1111-4111-8111-111111111111';
  const THREAD_B = '11111111-1111-4111-8111-111111111112';
  const T1 = '22222222-2222-4222-8222-222222222221';
  const RECEIPT = { firstSeq: '1', lastSeq: '2', revision: 1 };

  interface StubPriv {
    turnQueue: TurnQueue;
    rewindingThreads: Set<string>;
    rewindingRoots: Set<string>;
    deferredQueueThreads: Set<string>;
    abortingAllCount: number;
    admitTurnLaunch(threadId: string, root: string): () => void;
    endRewind(threadId: string, keys: string[]): void;
    launchTurnExecution(input: { turnId: string }): void;
    restoreQueuedFollowups(): Promise<void>;
    dispatchNextQueuedTurn(threadId: string): void;
  }

  interface StubWorkerOpts {
    threadOps?: Array<[string, unknown]>;
    turn?: (method: string, input: unknown) => Promise<unknown>;
    queued?: Array<Record<string, unknown>>;
  }

  function stubWorker(opts: StubWorkerOpts = {}): SqliteWorkerClient {
    return {
      acpOp: async () => null,
      threadOp: async (method: string, input: unknown) => {
        opts.threadOps?.push([method, input]);
        if (method === 'listQueuedFollowups') return opts.queued ?? [];
        return null;
      },
      contextOp: async () => null,
      providerOp: async () => [],
      turn: async (method: string, input: unknown) => {
        if (method === 'openThread') return { rows: [], nextAfterSeq: null };
        return opts.turn ? opts.turn(method, input) : null;
      },
    } as unknown as SqliteWorkerClient;
  }

  function makeStubChat(root: string, w: SqliteWorkerClient = stubWorker()) {
    const chat = new DurableChatService({
      worker: w,
      blobStore: new DiskBlobStore(join(root, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: root,
    });
    const priv = chat as unknown as StubPriv;
    const launched: string[] = [];
    priv.launchTurnExecution = (input) => {
      launched.push(input.turnId);
    };
    return { chat, priv, launched };
  }

  const sendStub = (chat: DurableChatService, id: string) =>
    chat.handleCommand({
      v: 1,
      id,
      type: 'thread.send',
      payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);

  test('a launch that fails in startTurn resumes follow-ups deferred meanwhile', async () => {
    const root = tempDir('usagii-r4-resume-');
    const turnCalls: string[] = [];
    const worker = stubWorker({
      turn: async (method) => {
        turnCalls.push(method);
        if (method === 'startTurn') throw new Error('worker down');
        return null;
      },
    });
    const { chat, priv } = makeStubChat(root, worker);
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'follow-up' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'follow-up',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    priv.deferredQueueThreads.add(THREAD);
    const reply = await sendStub(chat, 'cmd-1');
    expect(reply.type).toBe('error');
    await waitFor(() => turnCalls.length >= 2, 'the deferred follow-up');
    expect(turnCalls).toEqual(['startTurn', 'startTurn']);
    expect(priv.deferredQueueThreads.has(THREAD)).toBe(false);
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('a queued send refused while a since-released hold blocked it is re-dispatched', async () => {
    const root = tempDir('usagii-r6-stall-');
    const { chat, priv } = makeStubChat(root);
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'follow-up' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'follow-up',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    const replies = ['thread_busy', 'ok'];
    const sends: number[] = [];
    (chat as unknown as { handleCommand: (m: unknown) => Promise<unknown> }).handleCommand =
      async () => {
        sends.push(sends.length);
        const next = replies.shift();
        return next === 'thread_busy'
          ? { type: 'error', payload: { code: 'thread_busy' } }
          : { type: 'thread.accepted', payload: {} };
      };
    priv.dispatchNextQueuedTurn(THREAD);
    await waitFor(() => sends.length >= 2, 'the re-dispatched send');
    expect(sends).toHaveLength(2);
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('a follow-up is not taken while a rewind holds the thread, and a thread_busy send is put back at the front and re-dispatched', async () => {
    const root = tempDir('usagii-queue-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, priv } = makeStubChat(root, stubWorker({ threadOps }));
    const payload = (prompt: string) => ({
      threadId: THREAD,
      presetId: 'builder',
      route: 'fake',
      prompt,
    });
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'first',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload: payload('first') },
    });
    priv.turnQueue.enqueue({
      id: 'q2',
      threadId: THREAD,
      prompt: 'second',
      mode: 'queue',
      createdAt: 2,
      metadata: { payload: payload('second') },
    });

    // The thread itself is rewinding: nothing is taken from the queue.
    priv.rewindingThreads.add(THREAD);
    priv.dispatchNextQueuedTurn(THREAD);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(priv.deferredQueueThreads.has(THREAD)).toBe(true);
    priv.rewindingThreads.delete(THREAD);

    // Another thread's rewind holds the root: the send answers thread_busy -> restored in front.
    const sent: string[] = [];
    let busy = true;
    (
      chat as unknown as { handleCommand: (m: { payload: { prompt: string } }) => unknown }
    ).handleCommand = async (m) => {
      sent.push(m.payload.prompt);
      return busy
        ? { v: 1, id: 'x', type: 'error', payload: { code: 'thread_busy', message: 'busy' } }
        : { v: 1, id: 'x', type: 'thread.accepted', payload: {} };
    };
    priv.deferredQueueThreads.clear();
    priv.rewindingRoots.add('c:/elsewhere');
    priv.dispatchNextQueuedTurn(THREAD);
    await Bun.sleep(5);
    expect(sent).toEqual(['first']);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1', 'q2']);
    // q1's durable mirror is kept while its send waits for admission (a restart then re-seeds it);
    // a thread_busy refusal leaves the row as is.
    const q1Ops = () =>
      threadOps
        .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
        .map(([m]) => m);
    expect(q1Ops()).toEqual(['putQueuedFollowup']);

    // Releasing the rewind re-dispatches the deferred follow-up, in order.
    busy = false;
    priv.rewindingRoots.clear();
    priv.endRewind(THREAD_B, []);
    await Bun.sleep(5);
    expect(sent).toEqual(['first', 'first']);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q2']);
    // Admitted: only now is the durable row removed.
    expect(q1Ops()).toEqual(['putQueuedFollowup', 'deleteQueuedFollowup']);
  });

  test('a follow-up whose send is waiting for admission survives a restart; its re-dispatch reuses the command id', async () => {
    const root = tempDir('usagii-queue-restart-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, priv } = makeStubChat(root, stubWorker({ threadOps }));
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'first',
      mode: 'queue',
      createdAt: 1,
      metadata: {
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'first' },
      },
    });
    const ids: string[] = [];
    let admit: (() => void) | undefined;
    (chat as unknown as { handleCommand: (m: { id: string }) => unknown }).handleCommand = (m) => {
      ids.push(m.id);
      return new Promise((resolve) => {
        admit = () => resolve({ v: 1, id: m.id, type: 'thread.accepted', payload: {} });
      });
    };
    priv.dispatchNextQueuedTurn(THREAD);
    await Bun.sleep(5);
    // "Engine stops" here: the send is waiting for admission and the durable row still exists.
    const ops = threadOps
      .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
      .map(([m]) => m);
    expect(ops).toEqual(['putQueuedFollowup']);

    // A restarted engine re-seeds the row and dispatches it with the same command id, so an
    // admission that had already committed replays instead of starting a second turn.
    const second = makeStubChat(root, stubWorker({ threadOps: [] }));
    second.priv.turnQueue.restore([
      {
        id: 'q1',
        threadId: THREAD,
        prompt: 'first',
        mode: 'queue',
        createdAt: 1,
        metadata: {
          payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'first' },
        },
      },
    ]);
    (second.chat as unknown as { handleCommand: (m: { id: string }) => unknown }).handleCommand =
      async (m) => {
        ids.push(m.id);
        return { v: 1, id: m.id, type: 'thread.accepted', payload: {} };
      };
    second.priv.dispatchNextQueuedTurn(THREAD);
    await Bun.sleep(5);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    admit?.();
  });

  test('a replay of an ended turn is a no-op acceptance', async () => {
    const root = tempDir('usagii-r11-replay-ended-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, launched } = makeStubChat(
      root,
      stubWorker({
        threadOps,
        turn: async (m) =>
          m === 'startTurn' ? { turnId: T1, receipt: RECEIPT, replayed: true, open: false } : null,
      }),
    );
    const reply = await sendStub(chat, 'cmd-1');
    expect(reply).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(launched).toEqual([]);
    expect(threadOps.map(([m]) => m)).not.toContain('upsertSearchDoc');
  });

  test('a replay of an open turn this process never launched finishes setup and launches it', async () => {
    const root = tempDir('usagii-r11-replay-open-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, launched } = makeStubChat(
      root,
      stubWorker({
        threadOps,
        turn: async (m) =>
          m === 'startTurn' ? { turnId: T1, receipt: RECEIPT, replayed: true, open: true } : null,
      }),
    );
    const reply = await sendStub(chat, 'cmd-1');
    expect(reply).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(threadOps.map(([m]) => m)).toContain('upsertSearchDoc');
    expect(launched).toEqual([T1]);
  });

  test('a failed setup is finished by the retry; a later replay never launches again', async () => {
    const root = tempDir('usagii-r11-replay-retry-');
    let calls = 0;
    let failSetup = true;
    const threadOps: Array<[string, unknown]> = [];
    const w = stubWorker({
      threadOps,
      turn: async (m) => {
        if (m !== 'startTurn') return null;
        calls += 1;
        return { turnId: T1, receipt: RECEIPT, replayed: calls > 1, open: true };
      },
    });
    (w as unknown as { threadOp: (m: string, i: unknown) => Promise<unknown> }).threadOp = async (
      m,
      i,
    ) => {
      threadOps.push([m, i]);
      if (m === 'upsertSearchDoc' && failSetup) throw new Error('disk full');
      return null;
    };
    const { chat, launched } = makeStubChat(root, w);
    const first = await sendStub(chat, 'cmd-1');
    expect(first.type).toBe('error');
    expect(launched).toEqual([]);

    failSetup = false;
    const retry = await sendStub(chat, 'cmd-1');
    expect(retry).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(launched).toEqual([T1]);

    const again = await sendStub(chat, 'cmd-1');
    expect(again).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(launched).toEqual([T1]);
  });

  test('a recovered row is re-dispatched with the same command id; an admitted one never launches again', async () => {
    const root = tempDir('usagii-r11-queue-');
    const threadOps: Array<[string, unknown]> = [];
    const commandIds: string[] = [];
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'first' };
    const row = {
      itemId: 'q1',
      threadId: THREAD,
      prompt: 'first',
      payloadJson: JSON.stringify(payload),
      createdAt: 1,
    };

    // Process 1: the send for q1 commits its turn, then the engine stops before the row is removed.
    const first = makeStubChat(
      root,
      stubWorker({
        threadOps,
        turn: async (m, input) => {
          if (m !== 'startTurn') return null;
          commandIds.push((input as { commandId: string }).commandId);
          return { turnId: T1, receipt: RECEIPT };
        },
      }),
    );
    first.priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'first',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    // Admission blocks forever (the "stop"): capture and await the real command promise without
    // releasing the wrapper's reply, so the durable row must still be there.
    first.priv.turnQueue.setOnChange(undefined);
    const firstChat = first.chat as unknown as {
      handleCommand: (m: { id: string; payload: unknown }) => Promise<unknown>;
    };
    const original = firstChat.handleCommand.bind(first.chat);
    let firstCommandDone: Promise<unknown> | null = null;
    firstChat.handleCommand = (m) => {
      firstCommandDone = original(m);
      return new Promise(() => undefined);
    };
    first.priv.dispatchNextQueuedTurn(THREAD);
    if (!firstCommandDone) throw new Error('expected handleCommand to be invoked');
    await firstCommandDone;
    expect(first.launched).toEqual([T1]);
    const q1Ops = threadOps
      .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
      .map(([m]) => m);
    expect(q1Ops).toEqual(['putQueuedFollowup']);

    // Process 2: recovery loads the saved row through the worker and re-dispatches it. The store
    // reports the command as already started and its turn ended (recovery closed it).
    const recoveredOps: Array<[string, unknown]> = [];
    let markRowDeleted: (() => void) | undefined;
    const rowDeleted = new Promise<void>((res) => {
      markRowDeleted = res;
    });
    const baseSecondWorker = stubWorker({
      threadOps: recoveredOps,
      queued: [row],
      turn: async (m, input) => {
        if (m !== 'startTurn') return null;
        commandIds.push((input as { commandId: string }).commandId);
        return { turnId: T1, receipt: RECEIPT, replayed: true, open: false };
      },
    });
    const baseThreadOp = baseSecondWorker.threadOp.bind(baseSecondWorker);
    (
      baseSecondWorker as unknown as { threadOp: (m: string, i: unknown) => Promise<unknown> }
    ).threadOp = async (m, i) => {
      const res = await baseThreadOp(m, i);
      if (m === 'deleteQueuedFollowup' && (i as { itemId?: string } | null)?.itemId === 'q1') {
        markRowDeleted?.();
      }
      return res;
    };
    const second = makeStubChat(root, baseSecondWorker);
    await second.priv.restoreQueuedFollowups();
    expect(second.priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1']);
    second.priv.dispatchNextQueuedTurn(THREAD);
    await rowDeleted;
    expect(commandIds).toHaveLength(2);
    expect(commandIds[1]).toBe(commandIds[0]);
    expect(second.launched).toEqual([]);
    // Settled as admitted: only now is the durable row removed.
    expect(
      recoveredOps
        .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
        .map(([m]) => m),
    ).toEqual(['deleteQueuedFollowup']);
    expect(second.priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('startTurn receives the raw input next to the hook-rewritten prompt', async () => {
    const root = tempDir('usagii-pr53-raw-input-');
    const starts: Array<{ prompt: string; rawPrompt?: string }> = [];
    const { chat } = makeStubChat(
      root,
      stubWorker({
        turn: async (m, input) => {
          if (m !== 'startTurn') return null;
          starts.push(input as { prompt: string; rawPrompt?: string });
          return { turnId: T1, receipt: RECEIPT, replayed: starts.length > 1, open: false };
        },
      }),
    );
    let runs = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        runs += 1;
        return { persisted: `${prompt} @${runs}`, effective: `${prompt} @${runs}` };
      };
    await sendStub(chat, 'cmd-1');
    const again = await sendStub(chat, 'cmd-1');
    expect(again).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(starts.map((s) => [s.prompt, s.rawPrompt])).toEqual([
      ['hi @1', 'hi'],
      ['hi @2', 'hi'],
    ]);
  });

  test('a retry after a failed setup launches the prompt its turn.started journaled', async () => {
    const root = tempDir('usagii-pr53-setup-retry-');
    const startPrompts: string[] = [];
    let failPersist = true;
    const w = stubWorker({
      turn: async (m, input) => {
        if (m !== 'startTurn') return null;
        startPrompts.push((input as { prompt: string }).prompt);
        return startPrompts.length === 1
          ? { turnId: T1, receipt: RECEIPT }
          : { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
      },
    });
    const threadOp = w.threadOp.bind(w);
    w.threadOp = async (method: string, input: unknown) => {
      if (method === 'upsertSearchDoc' && failPersist) {
        failPersist = false;
        throw new Error('disk full');
      }
      return threadOp(method, input);
    };
    const { chat, launched } = makeStubChat(root, w);
    // A prompt hook whose rewrite differs on every run (e.g. it stamps the time).
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        return { persisted: `${prompt} #${hookRuns}`, effective: `${prompt} #${hookRuns}` };
      };
    // The setup after admission fails: the open turn is kept for a same-command retry.
    expect(await sendStub(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    const reply = await sendStub(chat, 'cmd-1');
    expect(reply).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    // The retry reuses the admitted hook result: the journaled prompt is launched, not `hi #2`.
    expect(startPrompts).toEqual(['hi #1', 'hi #1']);
    expect(launched).toEqual([T1]);
    // The hooks still ran again for their current decision (authorization is re-checked).
    expect(hookRuns).toBe(2);
  });

  test('a retry launches the journaled text with the current hook context, not the stale one', async () => {
    const root = tempDir('usagii-pr53-setup-context-');
    let starts = 0;
    let failPersist = true;
    const w = stubWorker({
      turn: async (m) => {
        if (m !== 'startTurn') return null;
        starts += 1;
        return starts === 1
          ? { turnId: T1, receipt: RECEIPT }
          : { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
      },
    });
    const threadOp = w.threadOp.bind(w);
    w.threadOp = async (method: string, input: unknown) => {
      if (method === 'upsertSearchDoc' && failPersist) {
        failPersist = false;
        throw new Error('disk full');
      }
      return threadOp(method, input);
    };
    const { chat, priv } = makeStubChat(root, w);
    const prompts: string[] = [];
    priv.launchTurnExecution = (input) => {
      prompts.push((input as unknown as { prompt: string }).prompt);
    };
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        const text = `${prompt} #${hookRuns}`;
        return { persisted: text, effective: `${text}\n\n[ctx ${hookRuns}]` };
      };
    expect(await sendStub(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    expect(await sendStub(chat, 'cmd-1')).toMatchObject({ type: 'thread.accepted' });
    expect(prompts).toEqual(['hi #1\n\n[ctx 2]']);
  });

  test('a retry re-checks the hooks: one that now blocks never launches the cached prompt', async () => {
    const root = tempDir('usagii-pr53-setup-reauth-');
    const startPrompts: string[] = [];
    let failPersist = true;
    const w = stubWorker({
      turn: async (m, input) => {
        if (m !== 'startTurn') return null;
        startPrompts.push((input as { prompt: string }).prompt);
        return startPrompts.length === 1
          ? { turnId: T1, receipt: RECEIPT }
          : { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
      },
    });
    const threadOp = w.threadOp.bind(w);
    w.threadOp = async (method: string, input: unknown) => {
      if (method === 'upsertSearchDoc' && failPersist) {
        failPersist = false;
        throw new Error('disk full');
      }
      return threadOp(method, input);
    };
    const { chat, launched } = makeStubChat(root, w);
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        if (hookRuns > 1) throw new DurableChatError('prompt_blocked');
        return { persisted: `${prompt} #${hookRuns}`, effective: `${prompt} #${hookRuns}` };
      };
    expect(await sendStub(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    expect(await sendStub(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    expect(launched).toEqual([]);
  });

  test('the retry reuses the first attempt’s hooked prompt, so a drifting hook never conflicts', async () => {
    const root = tempDir('usagii-pr53-queue-retry-');
    const startPrompts: string[] = [];
    let commandId: string | null = null;
    const { chat, priv, launched } = makeStubChat(
      root,
      stubWorker({
        turn: async (m, input) => {
          if (m !== 'startTurn') return null;
          const i = input as { commandId: string; prompt: string };
          startPrompts.push(i.prompt);
          if (commandId === null) {
            commandId = i.commandId;
            return { turnId: T1, receipt: RECEIPT };
          }
          // The journal replays the same command only with the same `turn.started` payload.
          if (i.commandId !== commandId || i.prompt !== startPrompts[0]) {
            throw Object.assign(new Error('journal conflict'), { code: 'journal_conflict' });
          }
          return { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
        },
      }),
    );
    // A prompt hook whose rewrite differs on every run (e.g. it stamps the time).
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        return { persisted: `${prompt} #${hookRuns}`, effective: `${prompt} #${hookRuns}` };
      };
    // The first launch finds the thread busy; the queue retries the same command.
    let busy = true;
    priv.launchTurnExecution = (input) => {
      if (busy) {
        busy = false;
        throw new DurableChatError('thread_busy');
      }
      launched.push(input.turnId);
    };
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'next' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    priv.dispatchNextQueuedTurn(THREAD);
    await waitFor(() => launched.length > 0, 'the retried launch');
    expect(startPrompts).toEqual(['next #1', 'next #1']);
    expect(launched).toEqual([T1]);
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('a retry that fails for good retires the retained open turn instead of stranding it', async () => {
    const root = tempDir('usagii-pr53-queue-retire-');
    const finished: Array<Record<string, unknown>> = [];
    let starts = 0;
    const { priv, launched } = makeStubChat(
      root,
      stubWorker({
        turn: async (m, input) => {
          if (m === 'finishTurn') {
            finished.push(input as Record<string, unknown>);
            return null;
          }
          if (m !== 'startTurn') return null;
          starts += 1;
          if (starts === 1) return { turnId: T1, receipt: RECEIPT };
          throw Object.assign(new Error('worker down'), { code: 'worker_failed' });
        },
      }),
    );
    priv.launchTurnExecution = () => {
      throw new DurableChatError('thread_busy');
    };
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'next' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    priv.dispatchNextQueuedTurn(THREAD);
    await waitFor(() => finished.length > 0, 'the retired turn');
    expect(starts).toBe(2);
    expect(launched).toEqual([]);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ turnId: T1, status: 'stopped', reason: 'interrupted' });
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('launch admission is refused while abortAll() is in progress', () => {
    const root = tempDir('usagii-f16-admit-');
    const { priv } = makeStubChat(root);
    priv.abortingAllCount = 1;
    expect(() => priv.admitTurnLaunch(THREAD, root)).toThrow();
    priv.abortingAllCount = 0;
    const release = priv.admitTurnLaunch(THREAD, root);
    release();
  });
});
