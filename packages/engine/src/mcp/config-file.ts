import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchResolution } from '../acp/registry';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import { entryFromWsl } from './relay';

/**
 * @primitive materializeTurnMcpConfigFile
 * @invariants
 * - Only writes a file when `launch.manifest.mcpConfigFlag` is set and `servers` is non-empty;
 *   otherwise returns `launch` and `servers` untouched with a no-op `cleanup`.
 * - Writes an owner-only (`0o600`) JSON file (`{ mcpServers: { [name]: { command, args, env? } } }`)
 *   containing only Usagii's turn-scoped relay/bridge entries (never user secrets), translates the
 *   path to `/mnt/<drive>/...` when `launch.wsl` is set, appends `[flag, path]` to `launch.args`,
 *   and returns `mcpServers: []` for the ACP wire so upgraded harnesses never double-mount relays.
 * - `cleanup()` is idempotent and swallows missing-file errors.
 * @consumers `DurableChatService`, `packages/engine/test/mcp-config-file.test.ts`
 */
export interface MaterializedMcpConfig {
  readonly launch: LaunchResolution;
  readonly mcpServers: readonly AcpMcpServerEntry[];
  readonly filePath: string | null;
  readonly cleanup: () => void;
}

function toHarnessPath(filePath: string, inWsl: boolean): string {
  const slashes = filePath.replaceAll('\\', '/');
  return inWsl
    ? slashes.replace(/^([A-Za-z]):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`)
    : slashes;
}

export function materializeTurnMcpConfigFile(input: {
  readonly launch: LaunchResolution;
  readonly servers: readonly AcpMcpServerEntry[] | undefined;
  readonly folder?: string;
}): MaterializedMcpConfig {
  const flag = input.launch.manifest.mcpConfigFlag;
  const servers = input.servers ?? [];
  if (!flag || servers.length === 0) {
    return {
      launch: input.launch,
      mcpServers: servers,
      filePath: null,
      cleanup: () => undefined,
    };
  }

  const dir = input.folder ?? join(tmpdir(), 'usagii-mcp-config');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = join(dir, `mcp-${randomUUID()}.json`);
  const mcpServers: Record<
    string,
    {
      readonly command: string;
      readonly args: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
    }
  > = {};
  for (const server of servers) {
    const hasEnv = server.env !== undefined && Object.keys(server.env).length > 0;
    mcpServers[server.name] = {
      command: server.command,
      args: [...server.args],
      ...(hasEnv ? { env: { ...server.env } } : {}),
    };
  }
  writeFileSync(filePath, JSON.stringify({ mcpServers }, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });

  const harnessPath = toHarnessPath(filePath, Boolean(input.launch.wsl));
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      rmSync(filePath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  };

  return {
    launch: {
      ...input.launch,
      args: [...input.launch.args, flag, harnessPath],
    },
    mcpServers: [],
    filePath,
    cleanup,
  };
}

/** Merges `toolTurns` entries (with WSL translation), materializes the config file when needed, and registers cleanup. */
export function applyTurnMcpConfigFile(input: {
  readonly launch: LaunchResolution;
  readonly servers: readonly AcpMcpServerEntry[] | undefined;
  readonly toolTurns: Array<{
    readonly entries: readonly AcpMcpServerEntry[];
    asksItself(title: string): boolean;
    close(): void;
  }>;
  readonly wslEngine?: string | null;
  readonly folder?: string;
}): {
  readonly launch: LaunchResolution;
  readonly mcpServers: readonly AcpMcpServerEntry[] | undefined;
} {
  const merged =
    input.toolTurns.length > 0
      ? [
          ...(input.servers ?? []),
          ...input.toolTurns
            .flatMap((turn) => turn.entries)
            .map((entry) => (input.wslEngine ? entryFromWsl(entry, input.wslEngine) : entry)),
        ]
      : input.servers;
  const result = materializeTurnMcpConfigFile({
    launch: input.launch,
    servers: merged,
    ...(input.folder ? { folder: input.folder } : {}),
  });
  if (!result.filePath) {
    return { launch: input.launch, mcpServers: merged };
  }
  input.toolTurns.push({ entries: [], asksItself: () => false, close: result.cleanup });
  return { launch: result.launch, mcpServers: result.mcpServers };
}
