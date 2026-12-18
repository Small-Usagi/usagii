import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

/** Auto-open preview trigger: write-kind gating, mock-enabled turns, retained paths, server lifetime. */

const CERT = {
  state: 'available' as const,
  blocker: null,
  verifiedVersion: '9.0.0',
  capabilityTestDate: '2026-11-24',
};

class ScriptedAdapter implements AdapterContract {
  constructor(private readonly events: readonly AdapterEvent[]) {}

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

  start(_turn: TurnInput): AsyncIterable<AdapterEvent> {
    const events = this.events;
    return (async function* () {
      for (const ev of events) yield ev;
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

function cmd(type: string, payload: Record<string, unknown>): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function accepted(msg: Message): { threadId: string; turnId: string | null } {
  if (msg.type !== 'thread.accepted') throw new Error(`unexpected ${JSON.stringify(msg)}`);
  return msg.payload as { threadId: string; turnId: string | null };
}

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > 5_000) throw new Error(`timed out: ${label}`);
    await Bun.sleep(10);
  }
}

function idle(chat: DurableChatService): boolean {
  return (chat as unknown as { activeTurns: Map<string, unknown> }).activeTurns.size === 0;
}

function toolCall(
  overrides: Partial<Extract<AdapterEvent, { kind: 'tool_call' }>> = {},
): Extract<AdapterEvent, { kind: 'tool_call' }> {
  return {
    kind: 'tool_call',
    sessionId: 'sess-1',
    toolCallId: 'tc-1',
    ordinal: 0,
    title: 'Write mock',
    toolKind: 'edit',
    status: 'in_progress',
    ...overrides,
  };
}

function toolUpdate(
  overrides: Partial<Extract<AdapterEvent, { kind: 'tool_call_update' }>> = {},
): Extract<AdapterEvent, { kind: 'tool_call_update' }> {
  return {
    kind: 'tool_call_update',
    sessionId: 'sess-1',
    toolCallId: 'tc-1',
    ordinal: 1,
    status: 'completed',
    ...overrides,
  };
}

describe('mock preview auto-open trigger', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];
  const chats: DurableChatService[] = [];

  afterEach(async () => {
    while (chats.length > 0) await chats.pop()?.disposeMockPreviewServer();
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(events: readonly AdapterEvent[]) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-mock-trigger-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('gemini-cli', CERT, 'C:\\Tools\\gemini.cmd');
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-mock-trigger',
      profileId: 'profile-mock-trigger',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'allow',
      defaultWorktreeRoot: dir,
      acpAdapterFactory: () => new ScriptedAdapter(events),
    });
    chats.push(chat);
    const frames: Message[] = [];
    chat.subscribeGenUi((frame) => {
      if (frame.type === 'open_mock_preview') frames.push(frame);
    });
    const send = (threadId: string, prompt: string) =>
      chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
        }),
      );
    const runTurn = async (prompt: string) => {
      const threadId = accepted(
        await chat.handleCommand(cmd('thread.create', { title: 'Mock' })),
      ).threadId;
      accepted(await send(threadId, prompt));
      await waitFor(() => idle(chat), 'turn idle');
    };
    return { chat, dir, frames, runTurn };
  }

  test('retains paths from the pending tool_call when the completion omits them', async () => {
    const { frames, runTurn } = await setup([
      toolCall({ paths: ['.usagii/mocks/landing.html'] }),
      toolUpdate(),
      { kind: 'done', reason: 'completed' },
    ]);
    await runTurn('/mock build a landing page');
    expect(frames).toHaveLength(1);
    const payload = frames[0]?.payload as { filePath?: string; url?: string };
    expect(payload.filePath).toBe('.usagii/mocks/landing.html');
    expect(payload.url).toContain('landing.html');
  });

  test('prefers the completion paths and clears the retained entry on completion', async () => {
    const { frames, runTurn } = await setup([
      toolCall({ paths: ['.usagii/mocks/first.html'] }),
      toolUpdate({ paths: ['.usagii/mocks/second.html'] }),
      // A duplicate completion for the same toolCallId must not reuse the cleared entry.
      toolUpdate({ ordinal: 2 }),
      { kind: 'done', reason: 'completed' },
    ]);
    await runTurn('/mock build a landing page');
    expect(frames).toHaveLength(1);
    const payload = frames[0]?.payload as { filePath?: string } | undefined;
    expect(payload?.filePath).toBe('.usagii/mocks/second.html');
  });

  test('a late non-completed update after completion does not re-insert a retained entry', async () => {
    const { dir, frames, runTurn } = await setup([
      toolCall({ paths: ['.usagii/mocks/first.html'] }),
      toolUpdate(),
      // Late in_progress update after tc-1 already completed: must not re-populate the map.
      toolUpdate({ status: 'in_progress', ordinal: 2, paths: ['.usagii/mocks/stale.html'] }),
      // Duplicate completion with no paths must not pick up the late update's stale paths.
      toolUpdate({ ordinal: 3 }),
      { kind: 'done', reason: 'completed' },
    ]);
    await runTurn('/mock build a landing page');
    expect(frames).toHaveLength(1);
    expect((frames[0]?.payload as { filePath?: string } | undefined)?.filePath).toBe(
      '.usagii/mocks/first.html',
    );
    const db = new Database(join(dir, 'profile.sqlite'), { readonly: true });
    try {
      const rows = db
        .query<{ payload_json: string }, []>(
          "SELECT payload_json FROM event_log WHERE kind = 'tool.update' ORDER BY seq ASC",
        )
        .all();
      const payloads = rows.map((row) => JSON.parse(row.payload_json) as { paths?: string[] });
      expect(payloads).toHaveLength(3);
      expect(payloads[2]?.paths).toBeUndefined();
    } finally {
      db.close();
    }
  });

  test('a read-kind tool event does not open the preview', async () => {
    const { frames, runTurn } = await setup([
      toolCall({ toolKind: 'read', paths: ['.usagii/mocks/landing.html'] }),
      toolUpdate(),
      { kind: 'done', reason: 'completed' },
    ]);
    await runTurn('/mock build a landing page');
    expect(frames).toHaveLength(0);
  });

  test('a write-kind tool event on a non-mock turn does not open the preview', async () => {
    const { frames, runTurn } = await setup([
      toolCall({ paths: ['.usagii/mocks/landing.html'] }),
      toolUpdate(),
      { kind: 'done', reason: 'completed' },
    ]);
    await runTurn('just say hello');
    expect(frames).toHaveLength(0);
  });

  test('abortAll keeps the preview server alive; disposeMockPreviewServer closes it', async () => {
    const { chat, dir } = await setup([]);
    const url = chat.ensureMockPreviewServer(dir);
    expect(chat.getMockPreviewBaseUrl()).toBe(url);
    await chat.abortAll();
    expect(chat.getMockPreviewBaseUrl()).toBe(url);
    await chat.disposeMockPreviewServer();
    expect(chat.getMockPreviewBaseUrl()).toBeNull();
  });
});
