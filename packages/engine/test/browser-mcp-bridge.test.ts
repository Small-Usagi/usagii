import { describe, expect, test } from 'bun:test';
import { BROWSER_BRIDGE_TOOL_NAMES } from '@usagii/shared';
import { createMcpSpawnBridgeHandler } from '../src/orchestrator/mcp-spawn-bridge';
import { buildTurnMcpServersWithSubagentBridge } from '../src/orchestrator/subagent-gate';

const rpc = (id: number, method: string, params?: unknown) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params });
const spawn = async () => ({ ok: false, status: 'refused' as const, summary: '' });

describe('browser tools on the usagii-subagents bridge', () => {
  test('lists only the scoped tools and returns a screenshot as MCP image content', async () => {
    const seen: unknown[] = [];
    const handle = createMcpSpawnBridgeHandler(spawn, {
      tools: ['browser_snapshot', 'browser_screenshot'],
      browserTransport: async (request) => {
        seen.push(request);
        return { ok: true, text: 'shot', image: { mimeType: 'image/jpeg', data: 'aW1n' } };
      },
    });
    const list = JSON.parse((await handle(rpc(1, 'tools/list'))) ?? '');
    expect(list.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'browser_snapshot',
      'browser_screenshot',
    ]);
    const args = { annotate: true };
    const reply = JSON.parse(
      (await handle(rpc(2, 'tools/call', { name: 'browser_screenshot', arguments: args }))) ?? '',
    );
    expect(seen).toEqual([{ tool: 'browser_screenshot', arguments: args }]);
    expect(reply.result).toEqual({
      isError: false,
      content: [
        { type: 'text', text: 'shot' },
        { type: 'image', mimeType: 'image/jpeg', data: 'aW1n' },
      ],
    });
    const hidden = JSON.parse(
      (await handle(rpc(3, 'tools/call', { name: 'browser_interact', arguments: {} }))) ?? '',
    );
    expect(hidden.error.code).toBe(-32601);
  });

  test('a client cancel aborts a waiting credential request', async () => {
    let aborted = false;
    const handle = createMcpSpawnBridgeHandler(spawn, {
      tools: ['browser_request_credential_fill'],
      browserTransport: (_request, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ ok: false, text: 'cancelled' });
          });
        }),
    });
    const pending = handle(
      rpc(7, 'tools/call', { name: 'browser_request_credential_fill', arguments: {} }),
    );
    const params = { requestId: 7 };
    await handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params }));
    expect(await pending).toBeNull();
    expect(aborted).toBe(true);
  });

  test('browser tools alone are enough to offer the bridge, in canonical order', () => {
    const { tools } = buildTurnMcpServersWithSubagentBridge({
      enabled: false,
      browserTools: [...BROWSER_BRIDGE_TOOL_NAMES].reverse(),
      pipeName: '\\\\.\\pipe\\x',
      distro: undefined,
      base: [],
      maxParallel: 1,
      mintToken: () => 'a'.repeat(64),
    });
    expect(tools).toEqual([...BROWSER_BRIDGE_TOOL_NAMES]);
  });
});
