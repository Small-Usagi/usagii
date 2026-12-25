import net from 'node:net';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import { secureListeningPipe } from '../ipc/pipe-dacl';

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

/** The entry a harness starts: this engine as a small program that only passes lines on. */
export function mcpRelayEntry(input: {
  readonly name: string;
  readonly pipeName: string;
  readonly token: string;
}): AcpMcpServerEntry {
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
  const names = Object.keys(entry.env ?? {});
  return {
    ...entry,
    command: engine,
    env: { ...entry.env, WSLENV: names.map((name) => `${name}/w`).join(':') },
  };
}

/**
 * @primitive McpRelayServer
 * @invariants
 * - Its own owner-only named pipe. A connection sends its token on the first line and gets exactly the one session
 *   behind it; an unknown token is closed without an answer.
 * - `open` hands out a token for one turn; closing the returned handle ends its connections.
 * @consumers `McpService`, `packages/engine/test/mcp-service.test.ts`
 */
export class McpRelayServer {
  private readonly sessions = new Map<
    string,
    { readonly start: () => McpRelaySession; readonly sockets: Set<net.Socket> }
  >();
  private readonly server = net.createServer((socket) => this.serve(socket));
  private listening: Promise<void> | undefined;

  constructor(readonly pipeName: string) {}

  listen(): Promise<void> {
    this.listening ??= new Promise<void>((done, fail) => {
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
    return this.listening;
  }

  open(start: () => McpRelaySession): { readonly token: string; readonly close: () => void } {
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const sockets = new Set<net.Socket>();
    this.sessions.set(token, { start, sockets });
    return {
      token,
      close: () => {
        this.sessions.delete(token);
        for (const socket of sockets) socket.destroy();
      },
    };
  }

  async close(): Promise<void> {
    for (const { sockets } of this.sessions.values())
      for (const socket of sockets) socket.destroy();
    this.sessions.clear();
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
