import { windowsCmdExe } from '../process/windows-cmd';
import { terminateProcessTree } from './transport/process-tree';

const DEFAULT_TIMEOUT_MS = 15_000;

export interface AcpAnswer {
  /** `agentInfo.version`, when it says. */
  readonly version: string | null;
}

/**
 * @primitive acpHandshake
 * @invariants
 * - Starts the program, sends one ACP `initialize` request (protocol v1) and stops the program again. No session
 *   is opened and nothing else is sent.
 * - `null` means it does not speak ACP here: it failed to start, answered something else, or stayed silent.
 * - Resolves only after the process is gone, so its folder can be deleted.
 * @consumers `probeInstalledHarnesses`, `HarnessInstaller`
 */
export async function acpHandshake(
  binaryPath: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<AcpAnswer | null> {
  const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
  const command = isCmdShim
    ? [windowsCmdExe(), '/d', '/c', binaryPath, ...args]
    : [binaryPath, ...args];
  let stop: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const child = Bun.spawn(command, {
      env: { ...env },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
    });
    stop = async () => {
      await terminateProcessTree(child.pid).catch(() => false);
      child.kill();
      await Promise.race([child.exited, Bun.sleep(2_000)]);
    };
    void child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: 1, clientCapabilities: {} },
      })}\n`,
    );
    await child.stdin.flush();
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    return await Promise.race([readAnswer(child.stdout), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    await stop?.();
  }
}

async function readAnswer(stdout: ReadableStream<Uint8Array>): Promise<AcpAnswer | null> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let message: {
        id?: unknown;
        result?: { protocolVersion?: unknown; agentInfo?: { version?: unknown } | null };
      } | null;
      try {
        message = JSON.parse(line) as typeof message;
      } catch {
        continue;
      }
      if (message?.id !== 1) continue;
      if (typeof message.result?.protocolVersion !== 'number') return null;
      const version = message.result.agentInfo?.version;
      return { version: typeof version === 'string' ? version : null };
    }
  }
  return null;
}
