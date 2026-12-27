import net from 'node:net';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import { secureListeningPipe } from '../ipc/pipe-dacl';
import { createMcpRelayHttpServer, type McpRelayHttpServer } from './relay-http';

declare const USAGII_STANDALONE: boolean;

/** Endpoint suffix next to the engine's own pipe. */
export const MCP_RELAY_PIPE_SUFFIX = '-mcp-v1';
export const MCP_RELAY_PIPE_ENV = 'USAGII_MCP_PIPE';
export const MCP_RELAY_TOKEN_ENV = 'USAGII_MCP_TOKEN';
/** Tool arguments can hold whole files. */
const MAX_LINE_CHARS = 32 * 1024 * 1024;
const MAX_TOKEN_CHARS = 128;

/** What answers one agent's connection to one server. */
export interface McpRelaySession {
  /** One JSON-RPC line from the agent. Answers go through `send`. */
  handle(line: string, send: (message: object) => void): void;
  /** The agent's connection ended. */
  end(): void;
}

/**
 * The entry a harness starts: either a loopback Streamable HTTP endpoint (when `httpUrl` is
 * supplied for an HTTP-capable harness) or this engine as a small stdio relay process.
 */
export function mcpRelayEntry(input: {
  readonly name: string;
  readonly pipeName: string;
  readonly token: string;
  readonly httpUrl?: string;
}): AcpMcpServerEntry {
  if (input.httpUrl) {
    return {
      type: 'http',
      name: input.name,
      url: input.httpUrl,
      headers: { Authorization: `Bearer ${input.token}` },
    };
  }
  const standalone = typeof USAGII_STANDALONE !== 'undefined' && USAGII_STANDALONE;
  return {
    name: input.name,
    command: process.execPath,
    args: [...(standalone ? [] : [resolve(import.meta.dir, '../main.ts')]), '--mcp-relay'],
    env: { [MCP_RELAY_PIPE_ENV]: input.pipeName, [MCP_RELAY_TOKEN_ENV]: input.token },
  };
}

/**
 * The same entry for a harness inside WSL. Linux can start Windows programs, and `WSLENV` names the variables they get.
 * `engine`: this engine's program as Linux sees it.
 */
export function entryFromWsl(entry: AcpMcpServerEntry, engine: string): AcpMcpServerEntry {
  if (entry.type === 'http') return entry;
  const names = Object.keys(entry.env ?? {});
  return {
    ...entry,
    command: engine,
    env: { ...entry.env, WSLENV: names.map((name) => `${name}/w`).join(':') },
  };
}

const httpUrlsByPipe = new Map<string, string>();

/** Returns the active loopback Streamable HTTP URL for a listening `McpRelayServer` pipe, if any. */
export function relayHttpUrlForPipe(pipeName: string): string | undefined {
  return httpUrlsByPipe.get(pipeName);
}

/**
 * @primitive McpRelayServer
 * @invariants
 * - Its own owner-only named pipe, plus an optional loopback-only (`127.0.0.1:0`) Streamable HTTP
 *   endpoint (`httpUrl`) sharing the exact same per-turn token sessions.
 * - A pipe connection sends its token on the first line; an HTTP request sends `Authorization: Bearer <token>`.
 *   An unknown token is rejected without an answer.
 * - `open` hands out a token for one turn; closing the returned handle ends its pipe sockets and HTTP session.
 * @consumers `McpService`, `ComputerUseService`, `SettingsTools`, `packages/engine/test/mcp-service.test.ts`, `packages/engine/test/mcp-relay-http.test.ts`
 */
export class McpRelayServer {
  private readonly sessions = new Map<
    string,
    {
      readonly start: () => McpRelaySession;
      readonly sockets: Set<net.Socket>;
      httpSession?: McpRelaySession;
    }
  >();
  private readonly server = net.createServer((socket) => this.serve(socket));
  private httpServer: McpRelayHttpServer | undefined;
  private listening: Promise<void> | undefined;

  constructor(readonly pipeName: string) {}

  /** Loopback Streamable HTTP URL (`http://127.0.0.1:<port>/mcp`) once `listen()` has started it. */
  get httpUrl(): string | undefined {
    return this.httpServer?.url;
  }

  listen(): Promise<void> {
    this.listening ??= (async () => {
      await new Promise<void>((done, fail) => {
        this.server.once('error', fail);
        this.server.listen(this.pipeName, () => {
          try {
            secureListeningPipe(this.pipeName);
            done();
          } catch (error) {
            this.server.close();
            fail(error as Error);
          }
        });
      });
      try {
        this.httpServer = await createMcpRelayHttpServer({
          getSession: (token) => {
            const entry = this.sessions.get(token);
            if (!entry) return undefined;
            entry.httpSession ??= entry.start();
            return entry.httpSession;
          },
          endSession: (token) => {
            const entry = this.sessions.get(token);
            if (!entry?.httpSession) return;
            entry.httpSession.end();
            entry.httpSession = undefined;
          },
        });
        httpUrlsByPipe.set(this.pipeName, this.httpServer.url);
      } catch {
        // Loopback HTTP is an optimization; keep the named-pipe relay working even if bind fails.
      }
    })();
    return this.listening;
  }

  open(start: () => McpRelaySession): { readonly token: string; readonly close: () => void } {
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const sockets = new Set<net.Socket>();
    const record: {
      readonly start: () => McpRelaySession;
      readonly sockets: Set<net.Socket>;
      httpSession?: McpRelaySession;
    } = { start, sockets };
    this.sessions.set(token, record);
    return {
      token,
      close: () => {
        this.sessions.delete(token);
        for (const socket of sockets) socket.destroy();
        record.httpSession?.end();
        record.httpSession = undefined;
      },
    };
  }

  async close(): Promise<void> {
    httpUrlsByPipe.delete(this.pipeName);
    for (const entry of this.sessions.values()) {
      for (const socket of entry.sockets) socket.destroy();
      entry.httpSession?.end();
      entry.httpSession = undefined;
    }
    this.sessions.clear();
    if (this.httpServer) {
      const http = this.httpServer;
      this.httpServer = undefined;
      await http.close();
    }
    if (this.listening) await new Promise<void>((done) => this.server.close(() => done()));
  }

  private serve(socket: net.Socket): void {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let session: McpRelaySession | undefined;
    let owner: Set<net.Socket> | undefined;
    const send = (message: object): void => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
    };
    socket.on('error', () => undefined);
    socket.on('close', () => {
      owner?.delete(socket);
      session?.end();
    });
    socket.on('data', (chunk) => {
      buffer += decoder.write(chunk as Buffer);
      for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (session) {
          if (line) session.handle(line, send);
          continue;
        }
        const known = this.sessions.get(line);
        if (!known) {
          socket.destroy();
          return;
        }
        owner = known.sockets;
        owner.add(socket);
        session = known.start();
      }
      if (buffer.length > (session ? MAX_LINE_CHARS : MAX_TOKEN_CHARS)) socket.destroy();
    });
  }
}

/** `--mcp-relay`: passes lines between the harness (stdin, stdout) and the engine, and ends when either side does. */
export async function runMcpRelay(): Promise<void> {
  const pipeName = process.env[MCP_RELAY_PIPE_ENV];
  const token = process.env[MCP_RELAY_TOKEN_ENV];
  if (!pipeName || !token) throw new Error('--mcp-relay needs its pipe and token');
  const socket = net.createConnection(pipeName);
  await new Promise<void>((done) => {
    socket.once('error', () => done());
    socket.once('close', () => done());
    socket.once('connect', () => {
      socket.write(`${token}\n`);
      process.stdin.pipe(socket);
      socket.pipe(process.stdout);
      process.stdin.once('end', () => done());
      process.stdin.once('close', () => done());
    });
  });
  socket.destroy();
  process.exit(0);
}
