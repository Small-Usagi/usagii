import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { promptText, runAiderBridge } from '../src/bridges/aider';
import { AiderOutput } from '../src/bridges/aider-output';
import { acpProgram } from '../src/bridges/launch';
import { parseEngineArgs } from '../src/cli-args';

/** Stands in for Aider: says what it was given, writes its history as Aider does, and can hang or fail. */
const FAKE = `
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const of = (flag) => args[args.indexOf(flag) + 1];
const message = readFileSync(of('--message-file'), 'utf8');
const history = of('--chat-history-file');
const old = existsSync(history) ? readFileSync(history, 'utf8') : '';
appendFileSync(history, '> a.py  \\n#### ' + message.trim() + '\\n');
if (message.includes('fail')) { console.error('no such option'); process.exit(2); }
if (message.includes('denied')) { console.log('litellm.AuthenticationError: bad key'); process.exit(0); }
writeFileSync('a.py', 'new');
console.log('Aider v0.86.2\\nModel: openai/m with whole edit format\\nGit repo: none\\na.py');
console.log(JSON.stringify({ message, old: old.includes('first'), noGit: args.includes('--no-git'), first: args[0] }));
console.log('Tokens: 1k sent, 2 received.\\nApplied edit to a.py');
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

function start(folder = temp()) {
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
  return { cwd, folder, call, send, open, prompt, updates, text, end };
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
  bridge.send({ method: 'session/cancel', params: { sessionId: session } });
  expect((await answer).result).toEqual({ stopReason: 'cancelled' });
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

test('text passes on as it arrives, except what may be a line of its own', () => {
  const seen: string[] = [];
  const output = new AiderOutput({
    onText: (text) => seen.push(text),
    onEdit: (path) => seen.push(`<${path}>`),
    isOwnNote: (line) => line === 'b.py',
  });
  const parts = [
    '\r\nTok',
    'ens: 5\r\nb.',
    'py\nSome te',
    'xt here\n\nc.py\nApplied edit',
    ' to x y.py\nend',
  ];
  for (const part of parts) output.write(part);
  output.end();
  expect(seen).toEqual(['Some te', 'xt here\n', '\nc.py\n', '<x y.py>', 'end']);
  expect(output.error).toBeNull();
});

test('a prompt keeps its files, and the engine starts the bridge only for Aider', () => {
  expect(
    promptText([
      { type: 'text', text: 'look' },
      { type: 'resource_link', uri: 'file:///a.py' },
      { type: 'resource', resource: { uri: 'file:///b.py', text: 'x = 1' } },
    ]),
  ).toBe('look\n\nfile:///a.py\n\nfile:///b.py\nx = 1');
  expect(acpProgram('kilo', 'kilo.cmd', ['acp'])).toEqual(['kilo.cmd', ['acp']]);
  const [path, args] = acpProgram('aider', 'aider.exe', ['--version', '--pipe']);
  expect(path).toBe(process.execPath);
  // Aider's own arguments are never taken for the engine's.
  expect(parseEngineArgs(args)).toEqual({
    pipeName: undefined,
    lockName: undefined,
    version: false,
    aiderAcp: ['aider.exe', '--version', '--pipe'],
  });
});
