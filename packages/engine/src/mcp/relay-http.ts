import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpRelaySession } from './relay';

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MCP_PATH = '/mcp';

/**
 * @primitive createMcpRelayHttpServer
 * @invariants
 * - Listens strictly on loopback `127.0.0.1` with an OS-assigned ephemeral port (`http://127.0.0.1:<port>/mcp`).
 * - Requires `Authorization: Bearer <token>` on every request; missing or unknown tokens get `401`.
 * - Speaks Streamable HTTP JSON-RPC (`POST /mcp` for requests, notifications, and batches; `DELETE /mcp`
 *   to end a session; `405` for unsupported methods; `413` above 32 MiB) directly over the caller's
 *   `McpRelaySession`s, avoiding per-server stdio child processes on HTTP-capable ACP harnesses.
 * - Closing the server or revoking a token terminates in-flight requests cleanly without leaking sockets.
 * @consumers `McpRelayServer`, `packages/engine/test/mcp-relay-http.test.ts`
 */
export interface McpRelayHttpServer {
  readonly url: string;
  close(): Promise<void>;
}

export interface McpRelayHttpHost {
  /** Returns or lazily starts the session for `token`, or `undefined` if the token is unknown/closed. */
  getSession(token: string): McpRelaySession | undefined;
  /** Ends any active HTTP session for `token` without revoking the token itself (called on `DELETE /mcp`). */
  endSession(token: string): void;
}

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

function readBody(req: http.IncomingMessage): Promise<string | 'too_large'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let oversized = false;
    req.on('data', (chunk: Buffer | string) => {
      if (oversized) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        oversized = true;
        chunks.length = 0;
        resolve('too_large');
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (!oversized) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function dispatchRpc(
  session: McpRelaySession,
  message: Record<string, unknown>,
  res: http.ServerResponse,
): Promise<object | null> {
  const hasId = Object.hasOwn(message, 'id') && message.id !== undefined;
  const line = JSON.stringify(message);
  if (!hasId) {
    session.handle(line, () => undefined);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reply: object | null): void => {
      if (settled) return;
      settled = true;
      res.off('close', onAbort);
      resolve(reply);
    };
    const onAbort = (): void => {
      if (!res.writableEnded) finish(null);
    };
    res.once('close', onAbort);
    session.handle(line, (reply) => finish(reply));
  });
}

export async function createMcpRelayHttpServer(
  host: McpRelayHttpHost,
): Promise<McpRelayHttpServer> {
  const server = http.createServer((req, res) => {
    void handleRequest(host, req, res).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500);
        res.end();
      }
    });
  });

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done());
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr.port !== 'number') {
    server.close();
    throw new Error('mcp_relay_http_bind_failed');
  }

  return {
    url: `http://127.0.0.1:${addr.port}${MCP_PATH}`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections?.();
        server.close(() => done());
      }),
  };
}

async function handleRequest(
  host: McpRelayHttpHost,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  if (pathname !== MCP_PATH) {
    res.writeHead(404);
    res.end();
    return;
  }

  const token = bearerToken(req.headers.authorization);
  if (!token) {
    writeJson(res, 401, { error: 'unauthorized' });
    return;
  }

  if (req.method === 'DELETE') {
    if (!host.getSession(token)) {
      writeJson(res, 401, { error: 'unauthorized' });
      return;
    }
    host.endSession(token);
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST, DELETE' });
    res.end();
    return;
  }

  const session = host.getSession(token);
  if (!session) {
    writeJson(res, 401, { error: 'unauthorized' });
    return;
  }

  const raw = await readBody(req);
  if (raw === 'too_large') {
    res.writeHead(413, { connection: 'close' });
    res.end();
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    writeJson(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      writeJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      });
      return;
    }
    const items = parsed.filter(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null && !Array.isArray(item),
    );
    if (items.length !== parsed.length) {
      writeJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      });
      return;
    }
    const replies = (
      await Promise.all(items.map((item) => dispatchRpc(session, item, res)))
    ).filter((reply): reply is object => reply !== null);
    if (replies.length === 0) {
      res.writeHead(202);
      res.end();
      return;
    }
    writeJson(res, 200, replies);
    return;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    writeJson(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });
    return;
  }

  const reply = await dispatchRpc(session, parsed as Record<string, unknown>, res);
  if (reply === null) {
    res.writeHead(202);
    res.end();
    return;
  }
  writeJson(res, 200, reply);
}
