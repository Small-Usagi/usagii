import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type InlineShellRun, type Message, parseUserTurnEnvelope } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import type { InlineShellPromptSource } from '../src/shell/prompt-injection';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

/** `thread.send` attaches "In next prompt" inline shell runs; finished runs persist per thread. */

class RecordingAdapter implements AdapterContract {
  constructor(private readonly prompts: string[]) {}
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
    this.prompts.push(turn.prompt);
    return (async function* () {
      yield { kind: 'text', text: 'ok', tokenIndex: 0 } as AdapterEvent;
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

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > 5_000) throw new Error(`timed out: ${label}`);
    await Bun.sleep(10);
  }
}

function run(threadId: string, overrides: Partial<InlineShellRun> = {}): InlineShellRun {
  return {
    runId: 'cb:turn-0:0:n1',
    threadId,
    command: 'git status --short',
    cwd: '/workspace/app',
    target: 'bash',
    status: 'completed',
    exitCode: 0,
    output: ' M src/index.ts',
    outputTruncated: false,
    tokenCount: 12,
    maskedSecretCount: 0,
    spilledArtifactId: null,
    includeInNextPrompt: true,
    attachedToTurnId: null,
    startedAt: 1,
    completedAt: 2,
    durationMs: 1,
    ...overrides,
  } as InlineShellRun;
}

/** In-memory stand-in for the runner's pending-prompt surface. */
function fakeSource(runs: InlineShellRun[]): InlineShellPromptSource & {
  attached: Array<{ runIds: readonly string[]; turnId: string }>;
} {
  const attached: Array<{ runIds: readonly string[]; turnId: string }> = [];
  return {
    attached,
    getPendingPromptRuns: (threadId) =>
      runs.filter(
        (r) => r.threadId === threadId && r.includeInNextPrompt && r.attachedToTurnId === null,
      ),
    markRunsAttached: (threadId, runIds, turnId) => {
      attached.push({ runIds, turnId });
      for (const [i, r] of runs.entries()) {
        if (r.threadId === threadId && runIds.includes(r.runId)) {
          runs[i] = { ...r, attachedToTurnId: turnId };
        }
      }
    },
  };
}

describe('DurableChatService inline shell wiring', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-inline-shell-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('gemini-cli', CERT, 'C:\\Tools\\gemini.cmd');
    const prompts: string[] = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-shell',
      profileId: 'profile-shell',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'allow',
      defaultWorktreeRoot: dir,
      acpAdapterFactory: () => new RecordingAdapter(prompts),
    });
    const threadId = accepted(
      await chat.handleCommand(cmd('thread.create', { title: 'Shell' })),
    ).threadId;
    const idle = () =>
      (chat as unknown as { activeTurns: Map<string, unknown> }).activeTurns.size === 0;
    const send = async (prompt: string) => {
      const res = accepted(
        await chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt,
            presetId: 'builder',
            route: 'acp',
            harnessId: 'gemini-cli',
          }),
        ),
      );
      await waitFor(idle, 'turn idle');
      return res;
    };
    return { chat, dir, threadId, prompts, send };
  }

  test('pending runs join the next user turn once and are attached to that turn', async () => {
    const { chat, threadId, prompts, send } = await setup();
    const source = fakeSource([
      run(threadId),
      run(threadId, { runId: 'excluded', command: 'ls', includeInNextPrompt: false }),
    ]);
    chat.attachInlineShellPrompts(source);

    const first = await send('why is index.ts modified?');
    const parsed = parseUserTurnEnvelope(prompts[0] ?? '');
    expect(parsed.prompt).toBe('why is index.ts modified?');
    expect(parsed.terminalRuns?.map((r) => r.command)).toEqual(['git status --short']);
    expect(source.attached).toEqual([{ runIds: ['cb:turn-0:0:n1'], turnId: first.turnId ?? '' }]);

    await send('thanks');
    expect(prompts[1]).toBe('thanks');
    expect(source.attached).toHaveLength(1);
  });

  test('resolves the run context and persists finished runs into the thread snapshot', async () => {
    const { chat, dir, threadId } = await setup();
    const ctx = await chat.resolveInlineShellContext(threadId);
    expect(ctx.worktreePath).toBe(dir);
    expect(ctx.wslDistro).toBeUndefined();
    expect(Array.isArray(ctx.permissionRules)).toBe(true);

    await chat.persistInlineShellRun(run(threadId));
    const snap = await chat.handleCommand(
      cmd('thread.open', { threadId, afterSeq: null, limit: 16 }),
    );
    if (snap.type !== 'thread.snapshot') throw new Error(`unexpected ${JSON.stringify(snap)}`);
    const rows = (snap.payload as { rows: Array<{ kind: string; turnId: string | null }> }).rows;
    const shellRow = rows.find((r) => r.kind === 'inline_shell_run');
    expect(shellRow?.turnId).toBeNull();
  });
});
