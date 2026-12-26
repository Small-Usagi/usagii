import { homedir } from 'node:os';
import {
  type OAuthClientProvider,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  type JSONRPCMessage,
  type Tool,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { isWebAddress, type McpStoredServer, splitCommandLine } from '@usagii/shared';
import { ENGINE_VERSION } from '../hello';
import { forwardToWsl } from '../process/cli-env';
import type { ManagedChildHandle, ProcessRunner } from '../process/process-runner';
import { classifyPath } from '../wsl/paths';

/** Package runners download the server the first time, which takes a while. */
const CONNECT_TIMEOUT_MS = 90_000;
const WEB_TIMEOUT_MS = 30_000;
const MAX_TOOLS = 512;

/** Why a server can't be used right now. `code` is stable; `detail` is the server's own words, without secrets. */
export class McpError extends Error {
  constructor(
    readonly code:
      | 'signed_out'
      | 'not_found'
      | 'stopped'
      | 'unreachable'
      | 'timeout'
      | 'cli_signed_out'
      | 'failed',
    readonly detail = '',
  ) {
    super(detail || code);
    this.name = 'McpError';
  }
}

export interface McpTarget {
  readonly server: Pick<McpStoredServer, 'address' | 'runsIn' | 'transport' | 'folder'>;
  /** Where a command runs when the server names no folder. */
  readonly cwd: string | null;
  /** Environment variables of a command, headers of a web address. */
  readonly variables: Readonly<Record<string, string>>;
  readonly auth?: OAuthClientProvider;
}

export interface McpConnection {
  readonly client: Client;
  readonly tools: () => readonly Tool[];
  readonly close: () => Promise<void>;
  /** Resolves when the server went away, whoever ended it. */
  readonly closed: Promise<void>;
}

/** A server that runs as a program: JSON lines over stdin and stdout, in its own process tree without a window. */
class CommandTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  /** Last thing it wrote to stderr, for the settings page. */
  lastWords = '';
  private child: ManagedChildHandle | undefined;
  private readonly buffer = new ReadBuffer();
  private ended = false;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly target: McpTarget,
  ) {}

  start(): Promise<void> {
    const { server, variables } = this.target;
    const cwd = server.folder || this.target.cwd || homedir();
    const inWsl = server.runsIn === 'wsl';
    const [program = '', ...args] = splitCommandLine(server.address);
    const env: Record<string, string> = { ...getDefaultEnvironment() };
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    Object.assign(env, variables);
    if (inWsl) forwardToWsl(env, Object.keys(variables));
    // A login shell inside WSL, because that is what puts npx and uvx on the PATH.
    if (!program) throw new McpError('not_found', '');
    const command = inWsl ? 'wsl.exe' : Bun.which(program, { PATH: env.PATH ?? env.Path ?? '' });
    if (!command) throw new McpError('not_found', program);
    // A folder inside WSL is only there in its own distro.
    const place = classifyPath(cwd);
    const there = place.kind === 'wsl' ? place : null;
    const child = this.runner.spawnManaged({
      worktreeRoot: cwd.startsWith('/') || there ? homedir() : cwd,
      command,
      args: inWsl
        ? [
            ...(there ? ['-d', there.distro] : []),
            '--cd',
            there?.linuxPath ?? cwd,
            '--',
            'bash',
            '-lc',
            'exec "$@"',
            '_',
            program,
            ...args,
          ]
        : args,
      env,
      label: 'mcp',
    });
    this.child = child;
    const { process: proc } = child;
    return new Promise((resolve, reject) => {
      proc.once('error', (error) => {
        reject(new McpError('not_found', error.message));
        this.end();
      });
      proc.once('spawn', () => resolve());
      proc.once('close', () => this.end());
      proc.stdin?.on('error', (error) => this.onerror?.(error));
      proc.stderr?.on('data', (chunk: Buffer) => {
        const line = chunk.toString('utf8').trim().split(/\r?\n/).at(-1)?.trim();
        if (line) this.lastWords = line.slice(0, 300);
      });
      proc.stdout?.on('data', (chunk: Buffer) => {
        this.buffer.append(chunk);
        for (;;) {
          try {
            const message = this.buffer.readMessage();
            if (!message) return;
            this.onmessage?.(message);
          } catch (error) {
            // Some servers print a greeting before they speak the protocol.
            this.onerror?.(error as Error);
          }
        }
      });
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.process.stdin;
    if (this.ended || !stdin?.writable) throw new McpError('stopped', this.lastWords);
    await new Promise<void>((resolve, reject) => {
      if (stdin.write(serializeMessage(message))) {
        resolve();
        return;
      }
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onStop = () => {
        cleanup();
        reject(new McpError('stopped', this.lastWords));
      };
      const cleanup = () => {
        stdin.off('drain', onDrain);
        stdin.off('close', onStop);
        stdin.off('error', onStop);
      };
      stdin.once('drain', onDrain);
      stdin.once('close', onStop);
      stdin.once('error', onStop);
    });
  }

  async close(): Promise<void> {
    await this.child?.requestStop();
    this.end();
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    this.buffer.clear();
    this.onclose?.();
  }
}

/** Never shows a value the user stored as a secret. */
function redact(text: string, values: readonly string[]): string {
  let clean = text;
  for (const value of values) if (value.length > 3) clean = clean.replaceAll(value, '•••');
  return clean.replace(/\s+/g, ' ').trim().slice(0, 300);
}

const statusOf = (error: unknown): number | undefined =>
  error instanceof StreamableHTTPError || error instanceof SseError ? error.code : undefined;

function explain(error: unknown, target: McpTarget, lastWords = ''): McpError {
  const values = Object.values(target.variables);
  if (error instanceof McpError) return new McpError(error.code, redact(error.detail, values));
  if (error instanceof UnauthorizedError || statusOf(error) === 401) {
    return new McpError('signed_out');
  }
  const message = redact(
    lastWords || (error instanceof Error ? error.message : String(error)),
    values,
  );
  if (isWebAddress(target.server.address)) {
    return new McpError(statusOf(error) === undefined ? 'unreachable' : 'failed', message);
  }
  return new McpError(/timed? ?out/i.test(String(error)) ? 'timeout' : 'stopped', message);
}

/**
 * @primitive connectMcp
 * @invariants
 * - Resolves with a connected client and its complete tool list, or rejects with `McpError`. Details never contain a
 *   stored value.
 * - A command runs through `ProcessRunner` (job object, no window) with a small environment plus the server's own
 *   variables; the engine's environment is not passed on.
 * - A web address tries Streamable HTTP and falls back to SSE only when the server doesn't know it.
 * @consumers `McpService`, `packages/engine/test/mcp-service.test.ts`
 */
export async function connectMcp(
  target: McpTarget,
  deps: { readonly runner: ProcessRunner; readonly onTools?: () => void },
): Promise<McpConnection> {
  const { address, transport: choice } = target.server;
  const web = isWebAddress(address);
  let command: CommandTransport | undefined;

  const open = async (transport: Transport): Promise<McpConnection> => {
    const client = new Client({ name: 'usagii', version: ENGINE_VERSION });
    let markClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      markClosed = resolve;
    });
    client.onclose = () => markClosed();
    const close = async () => {
      await client.close().catch(() => undefined);
      markClosed();
    };
    try {
      await client.connect(transport, { timeout: web ? WEB_TIMEOUT_MS : CONNECT_TIMEOUT_MS });
      let tools = await listTools(client);
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        tools = await listTools(client);
        deps.onTools?.();
      });
      return { client, tools: () => tools, close, closed };
    } catch (error) {
      await close();
      throw error;
    }
  };

  try {
    if (!web) {
      command = new CommandTransport(deps.runner, target);
      return await open(command);
    }
    const url = new URL(address);
    const options = {
      requestInit: { headers: { ...target.variables } },
      ...(target.auth ? { authProvider: target.auth } : {}),
    };
    if (choice === 'sse') return await open(new SSEClientTransport(url, options));
    try {
      return await open(new StreamableHTTPClientTransport(url, options) as Transport);
    } catch (error) {
      const status = statusOf(error);
      const unknown = status !== undefined && [400, 404, 405, 406].includes(status);
      if (choice === 'http' || !unknown) throw error;
      return await open(new SSEClientTransport(url, options)).catch(() => {
        throw error;
      });
    }
  } catch (error) {
    throw explain(error, target, command?.lastWords);
  }
}

async function listTools(client: Client): Promise<readonly Tool[]> {
  if (!client.getServerCapabilities()?.tools) return [];
  const tools: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor && tools.length < MAX_TOOLS);
  return tools.slice(0, MAX_TOOLS);
}
