import { windowsCmdExe } from '../process/windows-cmd';
import { attachProcessTreeGuard, terminateProcessTree } from './transport/process-tree';

const DEFAULT_TIMEOUT_MS = 15_000;

export interface AcpAnswer {
  /** `agentInfo.version`, when it says. */
  readonly version: string | null;
}

interface AcpTarget {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly cwd?: string;
}

/** The result of an ACP request; `undefined` when the program refused it or went away. */
type Request = (method: string, params: unknown) => Promise<unknown>;

/**
 * @primitive acpHandshake
 * @invariants
 * - Starts the program, sends one ACP `initialize` request (protocol v1) and stops the program again. No session
 *   is opened and nothing else is sent.
 * - `null` means it does not speak ACP here: it failed to start, answered something else, or stayed silent.
 * - Resolves only after the process is gone, so its folder can be deleted. The process also ends with the engine.
 * @consumers `probeInstalledHarnesses`, `HarnessInstaller`
 */
export async function acpHandshake(
  binaryPath: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  timeoutMs?: number,
): Promise<AcpAnswer | null> {
  return converse({ binaryPath, args, env, timeoutMs }, initialize);
}

/** One choice of an ACP session option, such as a model. */
export interface AcpOptionChoice {
  readonly value: string;
  readonly name: string;
}

export interface AcpSessionOption {
  readonly current: string | null;
  readonly choices: readonly AcpOptionChoice[];
}

/**
 * @primitive acpSessionOption
 * @invariants
 * - Opens an empty session in `cwd` and reads the choices of one session option. No prompt is sent, so nothing is
 *   used of a plan or key.
 * - `null` when the program didn't open a session or has no such option. Resolves only after the process is gone.
 * @consumers `HarnessModels`
 */
export async function acpSessionOption(
  target: AcpTarget & { readonly cwd: string },
  optionId: string,
): Promise<AcpSessionOption | null> {
  return converse(target, async (request) => {
    if (!(await initialize(request))) return null;
    const session = await request('session/new', { cwd: target.cwd, mcpServers: [] });
    const option = list(field(session, 'configOptions')).find(
      (entry) => field(entry, 'id') === optionId,
    );
    if (option === undefined) return null;
    const current = field(option, 'currentValue');
    // Choices may be listed in groups.
    const choices = list(field(option, 'options')).flatMap((entry) => {
      const group = field(entry, 'options');
      return Array.isArray(group) ? (group as unknown[]) : [entry];
    });
    return {
      current: typeof current === 'string' ? current : null,
      choices: choices.flatMap((choice) => {
        const value = field(choice, 'value');
        const name = field(choice, 'name');
        return typeof value === 'string'
          ? [{ value, name: typeof name === 'string' && name.trim() ? name.trim() : value }]
          : [];
      }),
    };
  });
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

async function initialize(request: Request): Promise<AcpAnswer | null> {
  const result = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  if (typeof field(result, 'protocolVersion') !== 'number') return null;
  const version = field(field(result, 'agentInfo'), 'version');
  return { version: typeof version === 'string' ? version : null };
}

/** Starts the program, lets `talk` send requests one after another, and stops the program again. */
async function converse<T>(
  target: AcpTarget,
  talk: (request: Request) => Promise<T>,
): Promise<T | null> {
  const { binaryPath, args } = target;
  const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
  const command = isCmdShim
    ? [windowsCmdExe(), '/d', '/c', binaryPath, ...args]
    : [binaryPath, ...args];
  let stop: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const child = Bun.spawn(command, {
      env: { ...target.env },
      ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
    });
    // Without it, a program behind a `.cmd` file would go on when the engine stops in the middle of this.
    const guard = attachProcessTreeGuard(child.pid);
    stop = async () => {
      await terminateProcessTree(child.pid).catch(() => false);
      child.kill();
      guard?.close();
      await Promise.race([child.exited, Bun.sleep(2_000)]);
    };
    const messages = readMessages(child.stdout);
    let id = 0;
    const request: Request = async (method, params) => {
      id += 1;
      void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      await child.stdin.flush();
      for (;;) {
        const { value, done } = await messages.next();
        if (done) return undefined;
        // A request from the program can carry the same id, but has a method.
        if (field(value, 'id') === id && field(value, 'method') === undefined) {
          return field(value, 'result');
        }
      }
    };
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), target.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    });
    return await Promise.race([talk(request), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    await stop?.();
  }
}

async function* readMessages(stdout: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      yield message;
    }
  }
}
