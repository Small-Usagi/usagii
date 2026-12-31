import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { offerLookupCommand } from '../src/lookup/lookup-command';
import { temps } from './helpers/snapshot-repo';

afterEach(() => temps.cleanup());

test('the command answers from cmd, PowerShell and Git Bash, in a folder with a space and a percent sign', async () => {
  const pipeName = `\\\\.\\pipe\\usagii-lookup-${randomUUID()}`;
  const asked: unknown[] = [];
  const server = net.createServer((socket) => {
    socket.once('data', (data) => {
      const { id, payload } = JSON.parse(String(data));
      asked.push(payload);
      const answer = { ok: true, text: 'the walrus sleeps' };
      const message = { v: 1, id, type: 'context.recall.result', payload: answer };
      socket.write(`${JSON.stringify(message)}\n`);
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((ready) => server.listen(pipeName, ready));
  try {
    const offer = offerLookupCommand({
      tools: ['recall_thread_history'],
      pipeName,
      harnessId: 'devin',
      folder: temps.make('usagii look 100% up-'),
      envs: [process.env],
    });
    const run = (program: string, args: readonly string[]) =>
      new Promise<string>((done, fail) => {
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([name]) => !/^path$/i.test(name)),
        );
        const child = spawn(program, args, { env: { ...env, ...offer?.env }, windowsHide: true });
        let out = '';
        child.stdout.on('data', (part) => {
          out += part;
        });
        child.once('error', fail);
        child.once('close', () => done(out.trim()));
      });
    expect(await run('cmd.exe', ['/d', '/c', 'usagii-lookup 12 800'])).toBe('the walrus sleeps');
    const shell = ['-NoProfile', '-Command', 'usagii-lookup "the walrus" sleeps'];
    expect(await run('powershell.exe', shell)).toBe('the walrus sleeps');
    const bash = join(dirname(dirname(Bun.which('git') ?? '')), 'bin', 'bash.exe');
    if (existsSync(bash)) {
      expect(await run(bash, ['-c', 'usagii-lookup "the walrus" sleeps'])).toBe(
        'the walrus sleeps',
      );
      expect(asked.pop()).toMatchObject({ arguments: { query: 'the walrus sleeps' } });
    }
    expect(asked).toMatchObject([
      { token: offer?.token, arguments: { eventId: 12, offset: 800 } },
      { arguments: { query: 'the walrus sleeps' } },
    ]);
  } finally {
    server.close();
  }
});
