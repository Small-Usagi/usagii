import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runAiderBridge } from '../src/bridges/aider';

/** Stands in for Aider: says what it was given, writes its history as Aider does, and can hang or fail. */
const FAKE = `
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const of = (flag) => args[args.indexOf(flag) + 1];
const message = readFileSync(of('--message-file'), 'utf8');
const history = of('--chat-history-file');
const old = existsSync(history) ? readFileSync(history, 'utf8') : '';
appendFileSync(history, '#### ' + message.trim() + '\\n');
const say = (line) => { appendFileSync(history, '> ' + line + '  \\n'); console.log(line); };
if (message.includes('look it up') || message.includes('again')) { console.log('usagii-lookup 12'); process.exit(0); }
if (message.includes('fail')) { console.error('no such option'); process.exit(2); }
if (message.includes('denied')) { say('litellm.AuthenticationError: bad key'); process.exit(0); }
writeFileSync('a.py', 'new');
for (const line of ['Aider v0.86.2', 'Model: openai/m with whole edit format', 'Git repo: none', 'a.py']) say(line);
console.log(JSON.stringify({ message, old: old.includes('first'), noGit: args.includes('--no-git'), first: args[0] }));
say('Tokens: 1k sent, 2 received.');
say('Applied edit to a.py');
if (message.includes('hang')) setInterval(() => {}, 1000);
`;

type Message = {
  id?: number;
  params?: { update: Record<string, unknown> };
  result?: Record<string, unknown>;
  error?: { message: string };
};

const folders: string[] = [];
const temp = () => {
  const folder = mkdtempSync(join(tmpdir(), 'aider-bridge-'));
  folders.push(folder);
  return folder;
};
afterEach(() => {
  for (const folder of folders.splice(0)) {
    // Windows may hold a stopped program's folder for a moment.
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function start(folder = temp(), forever = false) {
  const lookedUp: string[] = [];
  const cwd = temp();
  const script = join(folder, 'fake-aider.cjs');
  writeFileSync(script, FAKE);
  const input = new PassThrough();
  const messages: Message[] = [];
  const waiting = new Map<number, (message: Message) => void>();
  const done = runAiderBridge({
    command: [process.execPath, script, '--model', 'openai/m'],
    input,
    folder,
    lookUp: async (words) => {
      lookedUp.push(words.join(' '));
      return { ok: true, text: words[0] === '12' && forever ? 'again' : 'the walrus sleeps' };
    },
    write: (line) => {
      const message = JSON.parse(line) as Message;
      messages.push(message);
      if (message.id) waiting.get(message.id)?.(message);
    },
  });
  let id = 0;
  const send = (value: object) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
  const call = (method: string, params: object) => {
    const own = ++id;
    return new Promise<Message>((answered) => {
      waiting.set(own, answered);
      send({ id: own, method, params });
    });
  };
  const open = async () => String((await call('session/new', { cwd })).result?.sessionId);
  const prompt = (sessionId: string, text: string) =>
    call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  const updates = () =>
    messages.flatMap((message) => (message.params ? [message.params.update] : []));
  const text = () =>
    updates()
      .map((update) => (update.content as { text?: string } | undefined)?.text ?? '')
      .join('');
  const end = () => {
    input.end();
    return done;
  };
  return { lookedUp, cwd, folder, call, send, open, prompt, updates, text, end };
}

test('every message is one Aider run, which knows the conversation so far', async () => {
  const bridge = start();
  const hello = await bridge.call('initialize', { protocolVersion: 1 });
  expect(hello.result).toMatchObject({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true },
  });
  const session = await bridge.open();
  expect((await bridge.prompt(session, '/ask first')).result).toEqual({ stopReason: 'end_turn' });
  // Its banner, its note about the file and its token count are left out.
  expect(JSON.parse(bridge.text())).toEqual({
    // The empty line keeps `/ask` from being an Aider command.
    message: '\n/ask first\n',
    old: false,
    noGit: true,
    first: '--model',
  });
  expect(bridge.updates().at(-1)).toMatchObject({
    sessionUpdate: 'tool_call',
    title: 'Edit a.py',
    status: 'completed',
    locations: [{ path: join(bridge.cwd, 'a.py') }],
  });
  await bridge.end();

  // A later process goes on with it, and refuses one it does not have.
  const later = start(bridge.folder);
  const params = { sessionId: session, cwd: later.cwd };
  expect((await later.call('session/load', params)).result).toEqual({});
  await later.prompt(session, 'second');
  expect(JSON.parse(later.text())).toMatchObject({ old: true });
  for (const sessionId of ['../x', '00000000-0000-0000-0000-000000000000']) {
    const missing = await later.call('session/load', { sessionId, cwd: later.cwd });
    expect(missing.error?.message).toBe('Unknown session');
  }
  await later.end();
});

test('an answer that is only a lookup runs Aider again with what was found', async () => {
  const bridge = start();
  const session = await bridge.open();
  expect((await bridge.prompt(session, 'look it up')).result).toEqual({ stopReason: 'end_turn' });
  expect(JSON.parse(bridge.text())).toMatchObject({ message: '\nthe walrus sleeps\n' });
  expect(bridge.updates()[0]).toMatchObject({
    sessionUpdate: 'tool_call',
    title: 'usagii-lookup 12',
  });
  expect(bridge.lookedUp).toEqual(['12']);
  await bridge.end();

  // It can't go on like that forever: after five, the line is its answer.
  const endless = start(temp(), true);
  await endless.prompt(await endless.open(), 'look it up');
  expect(endless.lookedUp).toHaveLength(5);
  expect(endless.text()).toBe('usagii-lookup 12\n');
  await endless.end();
});

test('a failure ends the message with what Aider said', async () => {
  const bridge = start();
  const session = await bridge.open();
  expect((await bridge.prompt(session, 'fail')).error?.message).toBe('no such option');
  expect((await bridge.prompt(session, 'denied')).error?.message).toBe(
    'litellm.AuthenticationError: bad key',
  );
  await bridge.end();
});

test('stopping a message ends Aider', async () => {
  const bridge = start();
  const session = await bridge.open();
  const answer = bridge.prompt(session, 'hang');
  while (!bridge.updates().some((update) => update.kind === 'edit')) await Bun.sleep(20);
  // Loading it now would lose track of that Aider.
  const other = temp();
  const params = { sessionId: session, cwd: other };
  expect((await bridge.call('session/load', params)).error?.message).toContain('still working');
  bridge.send({ method: 'session/cancel', params: { sessionId: session } });
  expect((await answer).result).toEqual({ stopReason: 'cancelled' });
  // Once it is idle, it moves to the folder it is loaded with.
  expect((await bridge.call('session/load', params)).result).toEqual({});
  await bridge.prompt(session, 'again');
  expect(readFileSync(join(other, 'a.py'), 'utf8')).toBe('new');
  // The chat's process going away does the same.
  void bridge.prompt(session, 'hang');
  await Bun.sleep(50);
  await bridge.end();
});

test('a repository stays as it was: no new files in git, no made-up name, no changed .gitignore', async () => {
  const bridge = start();
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', ...args], { cwd: bridge.cwd })
      .stdout.toString()
      .trim();
  git('init', '-q');
  // The developer's own ignore rules may cover Aider already.
  git('config', 'core.excludesFile', join(bridge.cwd, '.git', 'none'));
  const session = await bridge.open();
  await bridge.prompt(session, 'one');
  await bridge.prompt(session, 'two');
  expect(JSON.parse(bridge.text().split('\n')[0] ?? '')).toMatchObject({ noGit: false });
  const exclude = readFileSync(join(bridge.cwd, '.git', 'info', 'exclude'), 'utf8');
  expect(exclude.match(/^\.aider\*$/gm)).toHaveLength(1);
  expect(existsSync(join(bridge.cwd, '.gitignore'))).toBe(false);
  expect(git('config', '--local', '--get', 'user.name')).toBe('');
  await bridge.end();
});
