import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { BACKGROUND_COMMANDS_MAX, type BackgroundCommandState } from '@usagii/shared';
import {
  BackgroundCommands,
  outputTail,
  type StartedTerminal,
} from '../src/acp/background-commands';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker();
afterEach(() => temps.cleanup());

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function fakeTerminal(command: string) {
  let text = '';
  let killed = false;
  const { promise: exited, resolve } = Promise.withResolvers<{
    exitCode: number | null;
    signal: string | null;
  }>();
  const terminal: StartedTerminal = {
    command,
    output: () => text,
    exited,
    killed: () => killed,
    stop: async () => {
      killed = true;
      resolve({ exitCode: null, signal: 'SIGKILL' });
    },
  };
  return {
    terminal,
    print: (more: string) => {
      text += more;
    },
    exit: (exitCode: number) => resolve({ exitCode, signal: null }),
  };
}

describe('BackgroundCommands', () => {
  test('a command joins once it has run for a while, and its output and exit follow', async () => {
    const background = new BackgroundCommands({ joinAfterMs: 20, refreshMs: 5 });
    const seen: BackgroundCommandState[][] = [];
    background.subscribe((threadId, commands) => {
      expect(threadId).toBe('chat');
      seen.push(commands);
    });
    const quick = fakeTerminal('git status');
    background.track('chat', quick.terminal);
    quick.exit(0);
    const build = fakeTerminal('cargo build');
    background.track('chat', build.terminal);
    expect(background.list('chat')).toEqual([]);

    await wait(40);
    build.print('Compiling\n');
    await wait(20);
    expect(background.list('chat')).toMatchObject([
      { command: 'cargo build', status: 'running', output: ['Compiling'] },
    ]);
    const updates = seen.length;
    await wait(20);
    expect(seen).toHaveLength(updates);

    build.print('error: no\n');
    build.exit(101);
    await wait(5);
    expect(background.list('chat')).toMatchObject([
      { status: 'failed', exitCode: 101, output: ['Compiling', 'error: no'] },
    ]);
    expect(background.list('other')).toEqual([]);
  });

  test('stop ends a running command once and belongs to its own chat', async () => {
    const background = new BackgroundCommands({ joinAfterMs: 1 });
    background.track('chat', fakeTerminal('bun run dev').terminal);
    await wait(15);
    const id = background.list('chat')[0]?.id ?? '';
    expect(await background.stop('other', id)).toBe(false);
    expect(await background.stop('chat', id)).toBe(true);
    await wait(5);
    expect(background.list('chat')[0]?.status).toBe('stopped');
    expect(await background.stop('chat', id)).toBe(false);
  });

  test('a full list drops an ended command before a running one', async () => {
    const background = new BackgroundCommands({ joinAfterMs: 1 });
    const all = Array.from({ length: BACKGROUND_COMMANDS_MAX }, (_, i) => fakeTerminal(`run ${i}`));
    for (const { terminal } of all) background.track('chat', terminal);
    await wait(15);
    all[3]?.exit(0);
    background.track('chat', fakeTerminal('newest').terminal);
    await wait(15);
    const commands = background.list('chat').map((c) => c.command);
    expect(commands).toHaveLength(BACKGROUND_COMMANDS_MAX);
    expect(commands).toContain('run 0');
    expect(commands).not.toContain('run 3');
    expect(commands.at(-1)).toBe('newest');
  });

  test('the output tail drops colour codes, blank lines and redrawn progress', () => {
    expect(outputTail('\u001b[32mok\u001b[0m\r\n\n10%\r50%\r100%\nlast')).toEqual([
      'ok',
      '100%',
      'last',
    ]);
  });

  test('the broker reports a command it started, with live output and a way to stop it', async () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      kill() {
        proc.exitCode = 1;
        proc.emit('exit', 1, null);
        return true;
      },
    });
    const started: StartedTerminal[] = [];
    const broker = new WorktreeBroker({
      worktreeRoot: temps.make('usagii-bg-'),
      authorizeMutation: async () => true,
      onTerminalStarted: (terminal) => started.push(terminal),
      spawnImpl: (() => proc as unknown as ChildProcess) as never,
    });
    await broker.terminalCreate({ command: 'bun', args: ['run', 'dev'] });
    const [terminal] = started;
    if (!terminal) throw new Error('not reported');
    expect(terminal.command).toBe('bun run dev');
    proc.stdout.emit('data', Buffer.from('ready'));
    expect(terminal.output()).toBe('ready');
    expect(terminal.killed()).toBe(false);
    await terminal.stop();
    expect(terminal.killed()).toBe(true);
    expect((await terminal.exited).exitCode).toBe(1);
  });
});
