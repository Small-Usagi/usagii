import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_HARNESS_MANIFESTS } from '@usagii/shared';
import { resolveProbedCapabilities } from '../src/acp/handshake';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { applyTurnMcpConfigFile, formatAcpMcpServer } from '../src/mcp/config-file';
import { McpRelayServer, mcpRelayEntry, relayHttpUrlForPipe } from '../src/mcp/relay';
import { createMcpRelayHttpServer } from '../src/mcp/relay-http';
import type { McpTurn } from '../src/mcp/service';

function makeEchoSession(onEnd?: () => void) {
  return {
    handle(line: string, send: (message: object) => void): void {
      const msg = JSON.parse(line) as { id?: unknown; method?: string; params?: unknown };
      if (msg.id !== undefined) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { echoed: msg.method, params: msg.params ?? null },
        });
      }
    },
    end(): void {
      onEnd?.();
    },
  };
}

describe('createMcpRelayHttpServer', () => {
  test('serves Streamable HTTP JSON-RPC over loopback with Bearer token auth and session lifecycle', async () => {
    let ended = 0;
    const validToken = 'test-secret-token-123';
    const session = makeEchoSession(() => {
      ended += 1;
    });
    const server = await createMcpRelayHttpServer({
      getSession: (token) => (token === validToken ? session : undefined),
      endSession: (token) => {
        if (token === validToken) session.end();
      },
    });
    try {
      expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

      // Missing or invalid token => 401.
      const noAuth = await fetch(server.url, { method: 'POST', body: '{}' });
      expect(noAuth.status).toBe(401);
      const badAuth = await fetch(server.url, {
        method: 'POST',
        headers: { authorization: 'Bearer wrong' },
        body: '{}',
      });
      expect(badAuth.status).toBe(401);

      // Wrong path => 404; unsupported method => 405.
      const wrongPath = await fetch(server.url.replace('/mcp', '/other'), {
        method: 'POST',
        headers: { authorization: `Bearer ${validToken}` },
        body: '{}',
      });
      expect(wrongPath.status).toBe(404);
      const getMethod = await fetch(server.url, {
        method: 'GET',
        headers: { authorization: `Bearer ${validToken}` },
      });
      expect(getMethod.status).toBe(405);

      // Single JSON-RPC request => 200 with JSON-RPC reply.
      const rpc = await fetch(server.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${validToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(rpc.status).toBe(200);
      expect(await rpc.json()).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: { echoed: 'tools/list', params: null },
      });

      // Notification (no id) => 202 Accepted.
      const notif = await fetch(server.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${validToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      expect(notif.status).toBe(202);

      // Batch with request + notification => 200 with array of replies.
      const batch = await fetch(server.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${validToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify([
          { jsonrpc: '2.0', method: 'notifications/ping' },
          { jsonrpc: '2.0', id: 'b1', method: 'tools/call', params: { name: 'x' } },
        ]),
      });
      expect(batch.status).toBe(200);
      expect(await batch.json()).toEqual([
        { jsonrpc: '2.0', id: 'b1', result: { echoed: 'tools/call', params: { name: 'x' } } },
      ]);

      // DELETE ends session cleanly.
      const del = await fetch(server.url, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${validToken}` },
      });
      expect(del.status).toBe(200);
      expect(ended).toBe(1);
    } finally {
      await server.close();
    }
  });

  test('a call that waits starts an SSE response before the reply, and stays JSON without SSE support', async () => {
    const waiting: Array<() => void> = [];
    const server = await createMcpRelayHttpServer({
      getSession: () => ({
        handle(line, send) {
          const { id } = JSON.parse(line) as { id: number };
          waiting.push(() => send({ jsonrpc: '2.0', id, result: { ok: true } }));
        },
        end() {},
      }),
      endSession: () => {},
      streamAfterMs: 10,
      keepAliveMs: 10,
    });
    const call = (accept: string) =>
      fetch(server.url, {
        method: 'POST',
        headers: { authorization: 'Bearer t', accept },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call' }),
      });
    try {
      // The response starts while the call still waits, so this resolves before the reply is sent.
      const streamed = await call('application/json, text/event-stream');
      expect(streamed.headers.get('content-type')).toContain('text/event-stream');
      await Bun.sleep(40);
      waiting.shift()?.();
      const body = await streamed.text();
      expect(body.match(/: waiting/g)?.length).toBeGreaterThan(1);
      expect(body).toEndWith(
        'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n',
      );

      const plain = call('application/json');
      while (waiting.length === 0) await Bun.sleep(5);
      await Bun.sleep(30);
      waiting.shift()?.();
      expect(await (await plain).json()).toEqual({ jsonrpc: '2.0', id: 7, result: { ok: true } });
    } finally {
      await server.close();
    }
  });
});

describe('McpRelayServer loopback HTTP integration & ACP wire formatting', () => {
  test('upgrades --mcp-relay entries to loopback HTTP for non-WSL harnesses advertising mcpHttp', async () => {
    const pipeName =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\usagii-test-http-${randomUUID()}`
        : join(tmpdir(), `usagii-test-http-${randomUUID()}.sock`);
    const relay = new McpRelayServer(pipeName);
    await relay.listen();
    try {
      expect(relay.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      expect(relayHttpUrlForPipe(pipeName)).toBe(relay.httpUrl);

      let ended = 0;
      const handle = relay.open(() =>
        makeEchoSession(() => {
          ended += 1;
        }),
      );
      const stdioEntry = mcpRelayEntry({ name: 'github', pipeName, token: handle.token });

      const registry = new HarnessRegistry();
      const baseManifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === 'claude-code');
      if (!baseManifest) throw new Error('missing claude-code manifest');
      const probed = resolveProbedCapabilities(
        baseManifest,
        { version: '1.0.0', agentName: 'claude-code', mcpCapabilities: { http: true } },
        '1.0.0',
      );
      expect(probed).toEqual({ mcpTools: true, mcpHttp: true });
      registry.setProbedCapabilities('claude-code', probed);
      const manifest = registry.list().find((m) => m.harnessId === 'claude-code');
      if (!manifest) throw new Error('missing registry manifest');

      const launch: LaunchResolution = {
        manifest,
        routeConfig: {
          kind: 'officialBinary',
          harnessId: 'claude-code',
          binaryPath: '/usr/bin/claude',
          loginOwner: 'vendor-cli',
        },
        binaryPath: '/usr/bin/claude',
        args: [...manifest.acpArgs],
        envAllowlist: [],
      };
      const toolTurns: McpTurn[] = [
        { entries: [stdioEntry], asksItself: () => false, close: handle.close },
      ];
      const applied = applyTurnMcpConfigFile({ launch, servers: [], toolTurns });

      expect(applied.mcpServers).toEqual([
        {
          type: 'http',
          name: 'github',
          url: relay.httpUrl as string,
          headers: { Authorization: `Bearer ${handle.token}` },
        },
      ]);

      // Verify ACP wire formatting produces headers as [{ name, value }].
      const wire = formatAcpMcpServer(
        applied.mcpServers?.[0] as NonNullable<typeof applied.mcpServers>[number],
      );
      expect(wire).toEqual({
        type: 'http',
        name: 'github',
        url: relay.httpUrl as string,
        headers: [{ name: 'Authorization', value: `Bearer ${handle.token}` }],
      });

      // Live HTTP call through the upgraded entry succeeds, then fails with 401 after turn close.
      const res = await fetch(relay.httpUrl as string, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${handle.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        jsonrpc: '2.0',
        id: 7,
        result: { echoed: 'ping', params: null },
      });

      handle.close();
      expect(ended).toBe(1);
      const afterClose = await fetch(relay.httpUrl as string, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${handle.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' }),
      });
      expect(afterClose.status).toBe(401);
    } finally {
      await relay.close();
    }
    expect(relayHttpUrlForPipe(pipeName)).toBeUndefined();
  });
});
