import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { tmpdir } from 'node:os';
import {
  encodeMessage,
  type InlineShellRun,
  type Message,
  type ToolPermissionRule,
} from '@usagii/shared';
import { EnginePipeServer } from '../src/pipe-server';
import { InlineShellRunner } from '../src/shell/inline-shell-runner';
import { InlineShellService } from '../src/shell/service';

interface Client {
  readonly frames: Message[];
  send(msg: unknown): void;
  waitFor(pred: (msg: Message) => boolean, timeoutMs?: number): Promise<Message>;
  close(): void;
}

function connect(pipeName: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const frames: Message[] = [];
    const waiters: Array<{ pred: (m: Message) => boolean; done: (m: Message) => void }> = [];
    const socket = net.connect(pipeName);
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) {
          const msg = JSON.parse(line) as Message;
          frames.push(msg);
          for (const w of [...waiters]) {
            if (w.pred(msg)) {
              waiters.splice(waiters.indexOf(w), 1);
              w.done(msg);
            }
          }
        }
        idx = buffer.indexOf('\n');
      }
    });
    socket.once('error', reject);
    socket.once('connect', () =>
      resolve({
        frames,
        send: (msg) => socket.write(`${encodeMessage(msg as Message)}\n`),
        waitFor: (pred, timeoutMs = 15_000) => {
          const hit = frames.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(
              () => rej(new Error('timed out waiting for frame')),
              timeoutMs,
            );
            waiters.push({
              pred,
              done: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
        close: () => socket.destroy(),
      }),
    );
  });
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function startServer(withShell: boolean): Promise<Client> {
  const pipeName = `\\\\.\\pipe\\usagii-shell-test-${randomUUID()}`;
  let service: InlineShellService | undefined;
  const runner = new InlineShellRunner({
    getWorktreePath: () => tmpdir(),
    onEvent: (event) => service?.publish(event),
  });
  service = new InlineShellService(runner);
  const server = new EnginePipeServer({ pipeName, ...(withShell ? { shell: service } : {}) });
  await server.listen();
  const client = await connect(pipeName);
  cleanups.push(async () => {
    client.close();
    await server.close();
    runner.dispose();
  });
  return client;
}

describe('EnginePipeServer shell port', () => {
  test('runs a command, pushes shell:event frames, and replies with the run record', async () => {
    const client = await startServer(true);
    const runId = 'cb:turn-1:0:n1';
    client.send({
      v: 1,
      id: 'r1',
      type: 'shell:runInline',
      payload: { threadId: 'thread-1', command: 'echo hello', runId },
    });
    const reply = await client.waitFor((m) => m.id === 'r1');
    expect(reply.type).toBe('shell:runInline.result');
    const run = (reply as Extract<Message, { type: 'shell:runInline.result' }>).payload.run;
    expect(run.runId).toBe(runId);
    expect(run.status).toBe('running');
    expect(run.includeInNextPrompt).toBe(true);

    const completedFrame = await client.waitFor(
      (m) =>
        m.type === 'shell:event' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.runId === runId &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind ===
          'inline_shell_completed',
    );
    const completedEvent = (completedFrame as Extract<Message, { type: 'shell:event' }>).payload
      .event;
    if (completedEvent.kind === 'inline_shell_completed') {
      expect(completedEvent.status).toBe('completed');
      expect(completedEvent.output).toContain('hello');
    }

    const kinds = client.frames
      .filter((m) => m.type === 'shell:event')
      .map((m) => (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind);
    expect(kinds[0]).toBe('inline_shell_started');
    expect(kinds.at(-1)).toBe('inline_shell_completed');

    // Reusing a finished runId is refused; a fresh nonce runs again.
    client.send({
      v: 1,
      id: 'r2',
      type: 'shell:runInline',
      payload: { threadId: 'thread-1', command: 'echo again', runId },
    });
    const refused = await client.waitFor((m) => m.id === 'r2');
    expect(refused.type).toBe('error');
    expect((refused as Extract<Message, { type: 'error' }>).payload.code).toBe('worker_failed');

    client.send({
      v: 1,
      id: 'r3',
      type: 'shell:runInline',
      payload: { threadId: 'thread-1', command: 'echo again', runId: 'cb:turn-1:0:n2' },
    });
    expect((await client.waitFor((m) => m.id === 'r3')).type).toBe('shell:runInline.result');
    await client.waitFor(
      (m) =>
        m.type === 'shell:event' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.runId === 'cb:turn-1:0:n2' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind ===
          'inline_shell_completed',
    );

    client.send({
      v: 1,
      id: 's1',
      type: 'shell:setIncludeInPrompt',
      payload: { threadId: 'thread-1', runId, includeInNextPrompt: false },
    });
    const toggled = await client.waitFor((m) => m.id === 's1');
    expect(toggled.type).toBe('shell:setIncludeInPrompt.result');
    expect(
      (toggled as Extract<Message, { type: 'shell:setIncludeInPrompt.result' }>).payload
        .includeInNextPrompt,
    ).toBe(false);

    client.send({
      v: 1,
      id: 'a1',
      type: 'shell:abortInline',
      payload: { threadId: 'thread-1', runId: 'not-running' },
    });
    const abort = await client.waitFor((m) => m.id === 'a1');
    expect(abort.type).toBe('shell:abortInline.result');
    expect((abort as Extract<Message, { type: 'shell:abortInline.result' }>).payload.aborted).toBe(
      false,
    );
  }, 30_000);

  test('prepares the thread context before a run, persists the final run, and attaches exactly the sent runs', async () => {
    const pipeName = `\\\\.\\pipe\\usagii-shell-test-${randomUUID()}`;
    const calls: string[] = [];
    const contexts = new Map<string, string>();
    const persisted: InlineShellRun[] = [];
    let service: InlineShellService | undefined;
    const runner = new InlineShellRunner({
      getWorktreePath: (threadId) => {
        calls.push(`getWorktreePath:${threadId}:${contexts.get(threadId) ?? 'none'}`);
        return contexts.get(threadId) ?? null;
      },
      onEvent: (event) => service?.publish(event),
      persistRun: (run) => {
        persisted.push(run);
      },
    });
    service = new InlineShellService(runner, async (threadId) => {
      calls.push(`prepare:${threadId}`);
      contexts.set(threadId, tmpdir());
    });
    const server = new EnginePipeServer({ pipeName, shell: service });
    await server.listen();
    const client = await connect(pipeName);
    cleanups.push(async () => {
      client.close();
      await server.close();
      runner.dispose();
    });

    client.send({
      v: 1,
      id: 'p1',
      type: 'shell:runInline',
      payload: { threadId: 'thread-9', command: 'echo prepared', runId: 'cb:t:0:p1' },
    });
    expect((await client.waitFor((m) => m.id === 'p1')).type).toBe('shell:runInline.result');
    await client.waitFor(
      (m) =>
        m.type === 'shell:event' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.runId === 'cb:t:0:p1' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind ===
          'inline_shell_completed',
    );
    expect(calls[0]).toBe('prepare:thread-9');
    expect(calls.some((c) => c === `getWorktreePath:thread-9:${tmpdir()}`)).toBe(true);
    expect(persisted.map((r) => r.runId)).toEqual(['cb:t:0:p1']);

    expect(runner.getPendingPromptRuns('thread-9').map((r) => r.runId)).toEqual(['cb:t:0:p1']);
    runner.markRunsAttached('thread-9', ['cb:t:0:p1', 'unknown'], 'turn-2');
    expect(runner.getPendingPromptRuns('thread-9')).toHaveLength(0);
    expect(runner.getRun('cb:t:0:p1')?.attachedToTurnId).toBe('turn-2');
  }, 30_000);

  test('shell:runInline replies immediately on spawn so shell:abortInline stops a live run over the pipe', async () => {
    const client = await startServer(true);
    const runId = 'cb:turn-live:0:n1';
    const cmd = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30';
    client.send({
      v: 1,
      id: 'live-start',
      type: 'shell:runInline',
      payload: { threadId: 'thread-live', command: cmd, runId },
    });
    const startReply = await client.waitFor((m) => m.id === 'live-start');
    expect(startReply.type).toBe('shell:runInline.result');
    const initial = (startReply as Extract<Message, { type: 'shell:runInline.result' }>).payload
      .run;
    expect(initial.status).toBe('running');

    // While the 30s command is still running, abort it over the same pipe connection.
    client.send({
      v: 1,
      id: 'live-abort',
      type: 'shell:abortInline',
      payload: { threadId: 'thread-live', runId },
    });
    const abortReply = await client.waitFor((m) => m.id === 'live-abort');
    expect(abortReply.type).toBe('shell:abortInline.result');
    expect(
      (abortReply as Extract<Message, { type: 'shell:abortInline.result' }>).payload.aborted,
    ).toBe(true);

    const completedFrame = await client.waitFor(
      (m) =>
        m.type === 'shell:event' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.runId === runId &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind ===
          'inline_shell_completed',
    );
    const completedEvent = (completedFrame as Extract<Message, { type: 'shell:event' }>).payload
      .event;
    if (completedEvent.kind === 'inline_shell_completed') {
      expect(completedEvent.status).toBe('aborted');
    }
  }, 30_000);

  test('a fresh approved:true does not bypass ask rules and deny still wins', async () => {
    const pipeName = `\\\\.\\pipe\\usagii-shell-test-${randomUUID()}`;
    const rules = new Map<string, readonly ToolPermissionRule[]>([
      [
        'ask-thread',
        [{ id: 'ask-echo', scope: 'project', decision: 'ask', matcher: 'Bash(echo *)' }],
      ],
      [
        'deny-thread',
        [
          { id: 'deny-rm', scope: 'user', decision: 'deny', matcher: 'Bash(rm -rf *)' },
          { id: 'allow-rm', scope: 'project', decision: 'allow', matcher: 'Bash(rm -rf *)' },
        ],
      ],
    ]);
    let service: InlineShellService | undefined;
    const runner = new InlineShellRunner({
      getWorktreePath: () => tmpdir(),
      getPermissionRules: (threadId) => rules.get(threadId) ?? [],
      onEvent: (event) => service?.publish(event),
    });
    service = new InlineShellService(runner);
    const server = new EnginePipeServer({ pipeName, shell: service });
    await server.listen();
    const client = await connect(pipeName);
    cleanups.push(async () => {
      client.close();
      await server.close();
      runner.dispose();
    });

    const askPayload = {
      threadId: 'ask-thread',
      command: 'echo ask-ok',
      runId: 'ask-1',
      approved: true,
    };
    client.send({ v: 1, id: 'ask-fresh', type: 'shell:runInline', payload: askPayload });
    const first = await client.waitFor((m) => m.id === 'ask-fresh');
    expect(first.type).toBe('shell:runInline.result');
    const paused = (first as Extract<Message, { type: 'shell:runInline.result' }>).payload.run;
    expect(paused.status).toBe('pending_approval');
    expect(paused.exitCode).toBeNull();
    // Not executed yet: the fresh `approved: true` did not bypass the `ask` rule.
    expect(
      client.frames.filter(
        (m) =>
          m.type === 'shell:event' &&
          (m as Extract<Message, { type: 'shell:event' }>).payload.event.runId === 'ask-1',
      ),
    ).toHaveLength(0);

    // Continuing the same paused run with `approved: true` runs it.
    client.send({ v: 1, id: 'ask-approve', type: 'shell:runInline', payload: askPayload });
    const second = await client.waitFor((m) => m.id === 'ask-approve');
    const approved = (second as Extract<Message, { type: 'shell:runInline.result' }>).payload.run;
    expect(approved.status).toBe('running');
    const askCompleted = await client.waitFor(
      (m) =>
        m.type === 'shell:event' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.runId === 'ask-1' &&
        (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind ===
          'inline_shell_completed',
    );
    const askEvent = (askCompleted as Extract<Message, { type: 'shell:event' }>).payload.event;
    if (askEvent.kind === 'inline_shell_completed') {
      expect(askEvent.status).toBe('completed');
      expect(askEvent.output).toContain('ask-ok');
    }

    // A `deny` rule wins even when `approved: true` is sent.
    client.send({
      v: 1,
      id: 'deny-1',
      type: 'shell:runInline',
      payload: {
        threadId: 'deny-thread',
        command: 'rm -rf no-such-usagii-dir',
        runId: 'deny-1',
        approved: true,
      },
    });
    const deniedReply = await client.waitFor((m) => m.id === 'deny-1');
    const denied = (deniedReply as Extract<Message, { type: 'shell:runInline.result' }>).payload
      .run;
    expect(denied.status).toBe('denied');
    expect(denied.ruleDecision).toBe('deny');
  }, 30_000);

  test('a prepare failure rejects the run instead of falling back to the default cwd', async () => {
    const pipeName = `\\\\.\\pipe\\usagii-shell-test-${randomUUID()}`;
    const persisted: InlineShellRun[] = [];
    let service: InlineShellService | undefined;
    const runner = new InlineShellRunner({
      getWorktreePath: () => tmpdir(),
      onEvent: (event) => service?.publish(event),
      persistRun: (run) => {
        persisted.push(run);
      },
    });
    service = new InlineShellService(runner, async () => {
      throw new Error('worktree binding lookup failed');
    });
    const server = new EnginePipeServer({ pipeName, shell: service });
    await server.listen();
    const client = await connect(pipeName);
    cleanups.push(async () => {
      client.close();
      await server.close();
      runner.dispose();
    });

    client.send({
      v: 1,
      id: 'prep-fail',
      type: 'shell:runInline',
      payload: { threadId: 'thread-1', command: 'echo should-not-run', runId: 'prep-1' },
    });
    const reply = await client.waitFor((m) => m.id === 'prep-fail');
    expect(reply.type).toBe('error');
    expect((reply as Extract<Message, { type: 'error' }>).payload.code).toBe('worker_failed');
    expect(persisted).toHaveLength(0);
    expect(
      client.frames.filter(
        (m) =>
          m.type === 'shell:event' &&
          (m as Extract<Message, { type: 'shell:event' }>).payload.event.kind ===
            'inline_shell_started',
      ),
    ).toHaveLength(0);
  }, 30_000);

  test('answers shell_unavailable without a shell port', async () => {
    const client = await startServer(false);
    client.send({
      v: 1,
      id: 'u1',
      type: 'shell:runInline',
      payload: { threadId: 'thread-1', command: 'echo hi' },
    });
    const reply = await client.waitFor((m) => m.id === 'u1');
    expect(reply.type).toBe('error');
    expect((reply as Extract<Message, { type: 'error' }>).payload.code).toBe('shell_unavailable');
  });
});
