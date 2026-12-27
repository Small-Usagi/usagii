import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { McpServer } from '@usagii/shared';
import { AppRouter } from '../src/app/router';
import { EngineSecretStore, memoryKeychain } from '../src/app/secrets';
import { AppSettingsService } from '../src/app/settings';
import type { AcpMcpServerEntry } from '../src/context/mcp-gate';
import { MCP_RELAY_PIPE_SUFFIX, McpRelayServer } from '../src/mcp/relay';
import { type McpAsk, McpService, type McpTurnInput } from '../src/mcp/service';
import { ProcessRunner } from '../src/process/process-runner';

const NOTES = `"${process.execPath}" "${resolve(import.meta.dir, 'fixtures/mcp-server.ts')}"`;

let dir: string;
let mcp: McpService;
let settings: AppSettingsService;
let blobs: Map<string, Uint8Array>;
let rows: Map<string, string>;

function start(): McpService {
  const worker = {
    async appOp<T>(method: string, input?: unknown): Promise<T> {
      const arg = input as { key: string; scope: string; json: string | null } & {
        id: string;
        ids: string[];
        prefix: string;
        blob: Uint8Array;
      };
      if (method === 'listSetting') {
        return [...rows]
          .filter(([id]) => id.startsWith(`${arg.key}|`))
          .map(([id, json]) => ({ scope: id.split('|')[1] ?? '', json })) as T;
      }
      if (method === 'putSetting') {
        if (arg.json === null) rows.delete(`${arg.key}|${arg.scope}`);
        else rows.set(`${arg.key}|${arg.scope}`, arg.json);
      }
      if (method === 'putSecret') blobs.set(arg.id, arg.blob);
      if (method === 'getSecret') return (blobs.get(arg.id) ?? null) as T;
      if (method === 'listSecrets') {
        return [...blobs.keys()].filter((id) => id.startsWith(arg.prefix)) as T;
      }
      if (method === 'deleteSecrets') for (const id of arg.ids) blobs.delete(id);
      return undefined as T;
    },
  };
  settings = new AppSettingsService(worker, new AppRouter());
  return new McpService({
    worker,
    settings,
    secrets: new EngineSecretStore(worker, memoryKeychain()),
    overrides: { owner: async (root) => root },
    runner: new ProcessRunner(),
    relay: new McpRelayServer(
      `\\\\.\\pipe\\usagii-test-${crypto.randomUUID()}${MCP_RELAY_PIPE_SUFFIX}`,
    ),
    onChange: () => undefined,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'usagii-mcp-'));
  blobs = new Map();
  rows = new Map();
  mcp = start();
});
afterEach(async () => {
  await mcp.dispose();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function settled(id: string): Promise<McpServer> {
  for (let i = 0; i < 300; i++) {
    const server = (await mcp.list()).find((entry) => entry.id === id);
    if (server && server.state !== 'connecting' && server.state !== 'unknown') return server;
    await Bun.sleep(50);
  }
  throw new Error('never settled');
}

/** Talks to one server the way a harness does: by starting the entry it was given. */
function harness(entry: AcpMcpServerEntry | undefined) {
  if (!entry || entry.type === 'http') throw new Error('expected stdio entry');
  const child = spawn(entry.command, entry.args, {
    env: { ...process.env, ...entry.env },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const waiting = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  let buffer = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let next = 0;
  // biome-ignore lint/suspicious/noExplicitAny: whatever the server answers
  const request = (method: string, params: object = {}): Promise<any> => {
    const id = ++next;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((done, fail) => {
      waiting.set(id, (message) => (message.error ? fail(message.error) : done(message.result)));
    });
  };
  return {
    request,
    call: async (name: string, args: object = {}): Promise<string> => {
      const result = await request('tools/call', { name, arguments: args });
      return `${result.isError ? 'refused: ' : ''}${result.content[0].text}`;
    },
    ended: new Promise<void>((done) => child.once('exit', () => done())),
    stop: () => child.kill(),
  };
}

const turn = (over: Partial<McpTurnInput> = {}): McpTurnInput => ({
  root: dir,
  readOnly: false,
  ask: async () => true,
  refuses: async () => false,
  ...over,
});

test('a program is started, listed and used by a chat, with its own variables and the chat folder', async () => {
  const id = await mcp.add({
    name: 'My Notes',
    address: NOTES,
    runsIn: 'windows',
    variables: [{ name: 'NOTES_KEY', value: 'secret-carrot' }],
  });
  const server = await settled(id);
  expect(server).toMatchObject({ state: 'ready', variables: ['NOTES_KEY'], signIn: false });
  expect(server.tools).toEqual([
    { name: 'list_notes', description: 'List notes', changes: false },
    { name: 'add_note', description: 'Add a note', changes: true },
    { name: 'where', description: 'Folder and key', changes: false },
  ]);
  expect(JSON.stringify([...rows, await mcp.list()])).not.toContain('secret-carrot');

  const asked: McpAsk[] = [];
  const servers = await mcp.serversFor(dir);
  expect(servers).toEqual([{ id, slug: 'my-notes' }]);
  const open = mcp.openTurn(
    servers,
    turn({
      ask: async (call) => {
        asked.push(call);
        return !call.title.includes('no thanks');
      },
    }),
  );
  expect(open.asksItself('mcp__my-notes__add_note')).toBe(true);
  // How Claude Code words it.
  expect(open.asksItself('my-notes: add_note')).toBe(true);
  expect(open.asksItself('mcp__my-notes__add_note; rm -rf /')).toBe(false);
  expect(open.asksItself('mcp__other__add_note')).toBe(false);
  expect(JSON.stringify(open.entries)).not.toContain('secret-carrot');
  const agent = harness(open.entries[0]);
  expect((await agent.request('initialize', { protocolVersion: '2025-06-18' })).serverInfo).toEqual(
    {
      name: 'My Notes',
      version: '1',
    },
  );
  const { tools } = await agent.request('tools/list');
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
    'list_notes',
    'add_note',
    'where',
  ]);
  expect(tools[1].inputSchema.properties).toHaveProperty('text');
  expect((await agent.call('where')).split('|').slice(0, 2)).toEqual([dir, 'secret-carrot']);
  expect(await agent.call('add_note', { text: 'wash dishes' })).toBe('added wash dishes');
  expect(await agent.call('add_note', { text: 'no thanks' })).toBe(
    'refused: The user did not allow this.',
  );
  expect(await agent.call('list_notes')).toBe('buy carrots\nwash dishes');
  expect(asked[1]).toEqual({
    toolKey: 'mcp__my-notes__add_note',
    title: 'My Notes: add_note {"text":"wash dishes"}',
    force: false,
  });

  // The harness's copy ends with the turn, and its token opens nothing afterwards.
  open.close();
  await agent.ended;
  const late = harness(open.entries[0]);
  await late.ended;
}, 60_000);

test('tool switches, read only, "ask" and switching off hold inside a running chat', async () => {
  const id = await mcp.add({ name: 'notes', address: NOTES, runsIn: 'windows', variables: [] });
  await settled(id);
  const servers = await mcp.serversFor(dir);
  let force: boolean | undefined;
  const open = mcp.openTurn(
    servers,
    turn({
      ask: async (call) => {
        force = call.force;
        return true;
      },
      refuses: async (key) => key === 'mcp__notes__where',
    }),
  );
  const agent = harness(open.entries[0]);
  const names = async () =>
    (await agent.request('tools/list')).tools.map((tool: { name: string }) => tool.name);
  await mcp.edit({ id, toolsOff: ['list_notes'] });
  expect(await names()).toEqual(['add_note', 'where']);
  expect(await agent.call('list_notes')).toContain('does not allow');
  expect(await agent.call('where')).toContain('does not allow');
  await mcp.edit({ id, approval: 'allow' });
  await agent.call('add_note', { text: 'a' });
  expect(force).toBeUndefined();
  await mcp.edit({ id, approval: 'ask' });
  await agent.call('add_note', { text: 'b' });
  expect(force).toBe(true);
  await mcp.edit({ id, approval: 'read' });
  expect(await names()).toEqual(['where']);
  expect(await agent.call('add_note', { text: 'c' })).toContain('does not allow');
  await mcp.edit({ id, approval: 'allow' });

  const reader = mcp.openTurn(servers, turn({ readOnly: true }));
  const readAgent = harness(reader.entries[0]);
  expect(await readAgent.call('add_note', { text: 'd' })).toBe('refused: This chat is read-only.');

  await settings.patch('mcp', { projectEnabled: { [id]: false } }, dir);
  expect(await agent.call('add_note', { text: 'e' })).toContain('switched notes off');
  expect(await mcp.serversFor(dir)).toEqual([]);
  expect(await mcp.serversFor(join(dir, 'other'))).toHaveLength(1);
  open.close();
  reader.close();
}, 60_000);

test('a server that does not start says why, without its secrets, and works after it is fixed', async () => {
  const id = await mcp.add({
    name: 'broken',
    address: `${NOTES} --fail`,
    runsIn: 'windows',
    variables: [{ name: 'NOTES_KEY', value: 'secret-carrot' }],
  });
  const server = await settled(id);
  expect(server).toMatchObject({
    state: 'error',
    error: { code: 'stopped', detail: 'no database at •••' },
  });
  // The chat starts anyway; it just has no tools from this one.
  const open = mcp.openTurn(await mcp.serversFor(dir), turn());
  const agent = harness(open.entries[0]);
  expect(await agent.request('tools/list')).toEqual({ tools: [] });
  open.close();

  await mcp.edit({ id, address: NOTES });
  expect((await settled(id)).state).toBe('ready');
  const missing = await mcp.add({
    name: 'missing',
    address: 'surely-not-a-program --x',
    runsIn: 'windows',
    variables: [],
  });
  expect((await settled(missing)).error).toEqual({
    code: 'not_found',
    detail: 'surely-not-a-program',
  });
}, 60_000);

test('names stay apart, variables can be changed, and removing forgets everything', async () => {
  mkdirSync(join(dir, 'work'));
  const id = await mcp.add({ name: 'Notes', address: NOTES, runsIn: 'windows', variables: [] });
  await settled(id);
  const again = { address: NOTES, runsIn: 'windows' as const, variables: [] };
  await expect(mcp.add({ name: 'notes!', ...again })).rejects.toThrow('name_taken');
  await expect(mcp.add({ name: 'usagii subagents', ...again })).rejects.toThrow('name_taken');

  await mcp.setVariable({ id, name: 'NOTES_KY', value: 'one' });
  await mcp.setVariable({ id, from: 'NOTES_KY', name: 'NOTES_KEY' });
  await mcp.edit({ id, folder: join(dir, 'work') });
  expect((await settled(id)).variables).toEqual(['NOTES_KEY']);
  const open = mcp.openTurn(await mcp.serversFor(dir), turn());
  const agent = harness(open.entries[0]);
  const [folder, key, pid] = (await agent.call('where')).split('|');
  expect([folder, key]).toEqual([join(dir, 'work'), 'one']);
  open.close();

  // It survives a restart of Usagii, and its program doesn't.
  await mcp.dispose();
  expect(() => process.kill(Number(pid), 0)).toThrow();
  mcp = start();
  expect((await mcp.list())[0]).toMatchObject({ id, name: 'Notes', variables: ['NOTES_KEY'] });
  await mcp.remove(id);
  expect(await mcp.list()).toEqual([]);
  expect(blobs.size).toBe(0);
  expect(rows.size).toBe(0);
}, 60_000);
