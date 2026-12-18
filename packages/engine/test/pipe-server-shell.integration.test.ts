import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { encodeMessage, type InlineShellRun, type Message } from '@usagii/shared';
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
    expect(run.status).toBe('completed');
    expect(run.output).toContain('hello');
    expect(run.includeInNextPrompt).toBe(true);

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
    expect(calls[0]).toBe('prepare:thread-9');
    expect(calls.some((c) => c === `getWorktreePath:thread-9:${tmpdir()}`)).toBe(true);
    expect(persisted.map((r) => r.runId)).toEqual(['cb:t:0:p1']);

    expect(runner.getPendingPromptRuns('thread-9').map((r) => r.runId)).toEqual(['cb:t:0:p1']);
    runner.markRunsAttached('thread-9', ['cb:t:0:p1', 'unknown'], 'turn-2');
    expect(runner.getPendingPromptRuns('thread-9')).toHaveLength(0);
    expect(runner.getRun('cb:t:0:p1')?.attachedToTurnId).toBe('turn-2');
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
