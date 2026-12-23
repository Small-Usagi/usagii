import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type McpServer, mcpServersFrom, parseMcpConfig, splitCommandLine } from '@usagii/shared';
import { connectMcp, McpError } from '../src/mcp/connection';
import { findServers } from '../src/mcp/found';
import { savedSignIn, startSignIn } from '../src/mcp/oauth';
import type { McpRelayServer } from '../src/mcp/relay';
import { loginIn, McpService } from '../src/mcp/service';
import { ProcessRunner } from '../src/process/process-runner';

const runner = new ProcessRunner();
let service: ReturnType<typeof fakeService>;

/** A web MCP server that wants a sign-in: registration, PKCE, tokens that run out, and renewing them. */
function fakeService() {
  const seen = { tokens: new Set<string>(), headers: [] as Headers[], challenge: '', refreshes: 0 };
  let issued = 0;
  const tokens = () => {
    const access_token = `access-${++issued}`;
    seen.tokens.clear();
    seen.tokens.add(access_token);
    return Response.json({
      access_token,
      refresh_token: `refresh-${issued}`,
      token_type: 'bearer',
    });
  };
  const http = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { origin, pathname, searchParams } = new URL(request.url);
      if (pathname === '/.well-known/oauth-protected-resource/mcp') {
        return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
      }
      if (pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (pathname === '/register') {
        return Response.json({ ...(await request.json()), client_id: 'usagii-client' });
      }
      if (pathname === '/authorize') {
        seen.challenge = searchParams.get('code_challenge') ?? '';
        const back = new URL(searchParams.get('redirect_uri') ?? '');
        back.searchParams.set('state', searchParams.get('state') ?? '');
        back.searchParams.set('code', 'the-code');
        return Response.redirect(back.toString());
      }
      if (pathname === '/token') {
        const form = new URLSearchParams(await request.text());
        if (form.get('grant_type') === 'refresh_token') {
          seen.refreshes += 1;
          return tokens();
        }
        const digest = new Bun.CryptoHasher('sha256').update(form.get('code_verifier') ?? '');
        const matches = digest.digest('base64url') === seen.challenge;
        return matches && form.get('code') === 'the-code'
          ? tokens()
          : Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      if (pathname !== '/mcp') return new Response(null, { status: 404 });
      seen.headers.push(request.headers);
      const token = request.headers.get('authorization')?.replace(/^Bearer /i, '') ?? '';
      if (!seen.tokens.has(token) && token !== 'a-key') {
        return new Response(null, {
          status: 401,
          headers: {
            'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          },
        });
      }
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const { id, method } = (await request.json()) as { id?: number; method: string };
      if (id === undefined) return new Response(null, { status: 202 });
      const result =
        method === 'initialize'
          ? {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake', version: '1' },
            }
          : method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'whoami',
                    inputSchema: { type: 'object' },
                    annotations: { readOnlyHint: true },
                  },
                ],
              }
            : { content: [{ type: 'text', text: '{"login":"usagi-dev"}' }] };
      return Response.json({ jsonrpc: '2.0', id, result });
    },
  });
  return { ...seen, seen, url: `http://127.0.0.1:${http.port}/mcp`, stop: () => http.stop(true) };
}

beforeEach(() => {
  service = fakeService();
});
afterEach(() => service.stop());

const memoryStore = () => {
  let value: string | null = null;
  return {
    read: async () => value,
    write: async (next: string) => {
      value = next;
    },
  };
};
const web = (address: string) => ({
  server: { address, runsIn: 'windows' as const, transport: 'auto' as const, folder: '' },
  cwd: null,
  variables: {},
});

test('signing in keeps only tokens, renews them, and a lost sign-in says so', async () => {
  const store = memoryStore();
  await expect(connectMcp(web(service.url), { runner })).rejects.toMatchObject({
    code: 'signed_out',
  });
  const attempt = await startSignIn(service.url, store);
  const page = new URL(attempt.url);
  expect(page.searchParams.get('code_challenge_method')).toBe('S256');
  const callback = new URL(page.searchParams.get('redirect_uri') ?? '');
  expect(callback.hostname).toBe('127.0.0.1');
  // Another page can't answer for the user.
  expect((await fetch(`${callback}?code=evil&state=guess`)).status).toBe(404);
  expect(await (await fetch(attempt.url)).text()).toContain('Signed in');
  await attempt.finished;

  const connect = async () => {
    const auth = await savedSignIn(store);
    if (!auth) throw new Error('nothing saved');
    return connectMcp({ ...web(service.url), auth }, { runner });
  };
  const first = await connect();
  expect(first.tools().map((tool) => tool.name)).toEqual(['whoami']);
  await first.close();

  service.seen.tokens.clear();
  await (await connect()).close();
  expect(service.seen.refreshes).toBe(1);
  expect(await store.read()).toContain('refresh-2');
});

test('giving up on a sign-in ends it and saves nothing', async () => {
  const store = memoryStore();
  const attempt = await startSignIn(service.url, store);
  attempt.cancel();
  await expect(attempt.finished).rejects.toBeInstanceOf(McpError);
  expect(await store.read()).toBeNull();
  await expect(startSignIn('http://127.0.0.1:1/mcp', store)).rejects.toMatchObject({
    code: 'failed',
  });
});

test('a key in the headers works without a sign-in, and an address nobody answers is unreachable', async () => {
  const connection = await connectMcp(
    { ...web(service.url), variables: { Authorization: 'Bearer a-key' } },
    { runner },
  );
  expect(connection.tools()).toHaveLength(1);
  await connection.close();
  await expect(connectMcp(web('http://127.0.0.1:1/mcp'), { runner })).rejects.toMatchObject({
    code: 'unreachable',
  });
});

test('an account is added by signing in, learns its name, and signs out again', async () => {
  const rows = new Map<string, string>();
  const secrets = new Map<string, string>();
  const mcp = new McpService({
    worker: {
      async appOp<T>(method: string, input?: unknown): Promise<T> {
        const { scope, json } = input as { scope: string; json: string | null };
        if (method === 'listSetting') {
          return [...rows].map(([id, text]) => ({ scope: id, json: text })) as T;
        }
        if (json === null) rows.delete(scope);
        else rows.set(scope, json);
        return undefined as T;
      },
    },
    settings: {
      get: async () => ({ enabled: {}, projectEnabled: {} }) as never,
      stored: async () => ({ value: {}, projects: {} }),
      patch: async () => ({ value: {}, projects: {} }),
      onChange: () => () => undefined,
    },
    secrets: {
      get: async (id) => secrets.get(id) ?? null,
      set: async (id, value) => void secrets.set(id, value),
      delete: async (id) => void secrets.delete(id),
      deleteAll: async (prefix) => {
        for (const id of [...secrets.keys()]) if (id.startsWith(prefix)) secrets.delete(id);
      },
    },
    overrides: { owner: async (root) => root },
    runner,
    relay: { close: async () => undefined } as unknown as McpRelayServer,
    onChange: () => undefined,
  });
  const until = async (id: string, state: McpServer['state']): Promise<McpServer> => {
    for (let i = 0; i < 200; i++) {
      const server = (await mcp.list()).find((entry) => entry.id === id);
      if (server?.state === state) return server;
      await Bun.sleep(20);
    }
    throw new Error(`never ${state}: ${JSON.stringify(await mcp.list())}`);
  };
  const id = await mcp.add({
    name: 'Fake',
    address: service.url,
    runsIn: 'windows',
    variables: [],
  });
  expect((await until(id, 'signed_out')).signIn).toBe(true);
  const { url } = await mcp.signIn(id);
  await until(id, 'signing_in');
  await fetch(url ?? '');
  expect((await until(id, 'ready')).tools).toHaveLength(1);
  expect(JSON.stringify([...rows])).not.toContain('access-');
  await mcp.signOut(id);
  await until(id, 'signed_out');
  expect(secrets.size).toBe(0);

  // A cancelled sign-in leaves the server where it was.
  await mcp.signIn(id);
  await mcp.signOut(id);
  await until(id, 'signed_out');
  await mcp.dispose();
});

test("the account's name is found in a free-form answer", () => {
  expect(loginIn('[{"type":"text","text":"{\\"login\\":\\"usagi-dev\\",\\"id\\":1}"}]')).toBe(
    'usagi-dev',
  );
  expect(loginIn('You are signed in as usagi@example.com.')).toBe('usagi@example.com');
  expect(loginIn('nobody')).toBeNull();
});

test('configs of other tools are read whatever way they spell a server', async () => {
  expect(
    parseMcpConfig('{ "mcpServers": { "a": { "command": "npx", "args": ["-y", "a b"] } } }'),
  ).toEqual([{ name: 'a', address: 'npx -y "a b"', variables: [] }]);
  expect(
    parseMcpConfig('"b": { "url": "https://b.test/mcp", "headers": { "X-Key": "1" } },'),
  ).toEqual([
    { name: 'b', address: 'https://b.test/mcp', variables: [{ name: 'X-Key', value: '1' }] },
  ]);
  expect(parseMcpConfig('not json')).toEqual([]);
  expect(parseMcpConfig('[1]')).toEqual([]);
  expect(
    mcpServersFrom({ c: { type: 'local', command: ['uvx', 'c'], environment: { K: 'v' } } }),
  ).toEqual([{ name: 'c', address: 'uvx c', variables: [{ name: 'K', value: 'v' }] }]);
  expect(splitCommandLine('"C:\\My Tools\\x.exe" --a=\'b c\' ""')).toEqual([
    'C:\\My Tools\\x.exe',
    '--a=b c',
    '',
  ]);

  const home = mkdtempSync(join(tmpdir(), 'usagii-found-'));
  try {
    mkdirSync(join(home, '.codex'));
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
    writeFileSync(join(home, '.claude.json'), '{ broken');
    writeFileSync(
      join(home, '.codex', 'config.toml'),
      '[mcp_servers.play]\ncommand = "npx"\nargs = ["play"]\n[mcp_servers.play.env]\nTOKEN = "t"\n',
    );
    writeFileSync(
      join(home, '.config', 'opencode', 'opencode.jsonc'),
      '{ // mine\n "mcp": { "docs": { "type": "remote", "url": "https://docs.test", }, } }',
    );
    expect(await findServers(home)).toEqual([
      {
        from: 'Codex',
        servers: [
          { name: 'play', address: 'npx play', variables: [{ name: 'TOKEN', value: 't' }] },
        ],
      },
      {
        from: 'OpenCode',
        servers: [{ name: 'docs', address: 'https://docs.test', variables: [] }],
      },
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
