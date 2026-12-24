import type { McpRelaySession } from './relay';

/** What a tool server behind the relay answers with. */
export interface RpcToolServer {
  readonly name: string | (() => Promise<string>);
  readonly tools: () => Promise<readonly object[]>;
  readonly call: (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    params: Record<string, unknown>,
  ) => Promise<object>;
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * @primitive rpcSession
 * @invariants
 * - The MCP side of one agent's connection: answers `initialize`, `ping`, `tools/list` and `tools/call`, nothing else.
 * - Cancelling a call, or the connection ending, aborts the call's signal.
 * @consumers `McpService`, `ComputerUseService`
 */
export function rpcSession(server: RpcToolServer): McpRelaySession {
  const calls = new Map<unknown, AbortController>();
  const answer = async (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<object> => {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: params.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: {
            name: typeof server.name === 'string' ? server.name : await server.name(),
            version: '1',
          },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: await server.tools() };
      case 'tools/call': {
        const { arguments: args } = params;
        return await server.call(
          String(params.name),
          typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {},
          signal,
          params,
        );
      }
      default:
        throw new RpcError(-32601, `Not supported: ${method}`);
    }
  };
  return {
    handle: (line, send) => {
      let message: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
      try {
        message = JSON.parse(line);
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
        return;
      }
      const { id: requestId, method, params = {} } = message ?? {};
      if (typeof method !== 'string') return;
      if (requestId === undefined) {
        if (method === 'notifications/cancelled') calls.get(params.requestId)?.abort();
        return;
      }
      const abort = new AbortController();
      calls.set(requestId, abort);
      void answer(method, params, abort.signal)
        .then(
          (result) => send({ jsonrpc: '2.0', id: requestId, result }),
          (error: unknown) =>
            send({
              jsonrpc: '2.0',
              id: requestId,
              error: {
                code: error instanceof RpcError ? error.code : -32603,
                message: error instanceof RpcError ? error.message : 'Failed',
              },
            }),
        )
        .finally(() => calls.delete(requestId));
    },
    end: () => {
      for (const abort of calls.values()) abort.abort();
    },
  };
}
