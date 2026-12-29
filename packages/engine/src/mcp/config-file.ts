import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchResolution } from '../acp/registry';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import {
  entryFromWsl,
  MCP_RELAY_PIPE_ENV,
  MCP_RELAY_TOKEN_ENV,
  relayHttpUrlForPipe,
} from './relay';

/**
 * @primitive materializeTurnMcpConfigFile
 * @invariants
 * - Only writes a file when `launch.manifest.mcpConfigFlag` is set and `servers` is non-empty;
 *   otherwise returns `launch` and `servers` untouched with a no-op `cleanup`.
 * - Writes an owner-only (`0o600`) JSON file (`{ mcpServers: { [name]: stdio | http } }`)
 *   containing only Usagii's turn-scoped relay/bridge entries (never user secrets), translates the
 *   path to `/mnt/<drive>/...` when `launch.wsl` is set, appends `[flag, path]` to `launch.args`,
 *   and returns `mcpServers: []` for the ACP wire so upgraded harnesses never double-mount relays.
 * - `cleanup()` is idempotent and swallows missing-file errors. Files a crash left behind are removed by the
 *   first write a day or more later.
 * @consumers `DurableChatService`, `AcpAdapter` (`formatAcpMcpServer`), `packages/engine/test/mcp-config-file.test.ts`
 */
export interface MaterializedMcpConfig {
  readonly launch: LaunchResolution;
  readonly mcpServers: readonly AcpMcpServerEntry[];
  readonly filePath: string | null;
  readonly cleanup: () => void;
}

/** Formats an `AcpMcpServerEntry` into the ACP v1 wire shape (`env`/`headers` as `[{ name, value }]`). */
export function formatAcpMcpServer(server: AcpMcpServerEntry): Record<string, unknown> {
  if (server.type === 'http') {
    return {
      type: 'http',
      name: server.name,
      url: server.url,
      headers: Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value })),
    };
  }
  return {
    ...server,
    env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })),
  };
}

function upgradeRelayEntryToHttp(entry: AcpMcpServerEntry): AcpMcpServerEntry {
  if (entry.type === 'http') return entry;
  const pipeName = entry.env?.[MCP_RELAY_PIPE_ENV];
  const token = entry.env?.[MCP_RELAY_TOKEN_ENV];
  if (!pipeName || !token) return entry;
  const httpUrl = relayHttpUrlForPipe(pipeName);
  if (!httpUrl) return entry;
  return {
    type: 'http',
    name: entry.name,
    url: httpUrl,
    headers: { Authorization: `Bearer ${token}` },
  };
}

function toHarnessPath(filePath: string, inWsl: boolean): string {
  const slashes = filePath.replaceAll('\\', '/');
  return inWsl
    ? slashes.replace(/^([A-Za-z]):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`)
    : slashes;
}

const LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;

/** Removes config files whose turn never cleaned up (the engine crashed); a running turn's file is newer. */
function removeLeftovers(dir: string): void {
  try {
    for (const name of readdirSync(dir)) {
      if (!/^mcp-[0-9a-f-]{36}\.json$/.test(name)) continue;
      const path = join(dir, name);
      if (Date.now() - statSync(path).mtimeMs > LEFTOVER_AGE_MS) rmSync(path, { force: true });
    }
  } catch {
    // Best effort: the next turn tries again.
  }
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
  removeLeftovers(dir);
  const filePath = join(dir, `mcp-${randomUUID()}.json`);
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const server of servers) {
    if (server.type === 'http') {
      const hasHeaders = server.headers !== undefined && Object.keys(server.headers).length > 0;
      mcpServers[server.name] = {
        type: 'http',
        url: server.url,
        ...(hasHeaders ? { headers: { ...server.headers } } : {}),
      };
    } else {
      const hasEnv = server.env !== undefined && Object.keys(server.env).length > 0;
      mcpServers[server.name] = {
        command: server.command,
        args: [...server.args],
        ...(hasEnv ? { env: { ...server.env } } : {}),
      };
    }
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

/**
 * Merges `toolTurns` entries (upgrading `--mcp-relay` entries to loopback Streamable HTTP on
 * non-WSL harnesses that advertised `mcpCapabilities.http: true`, or applying WSL translation),
 * materializes the config file when needed, and registers cleanup.
 */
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
  const preferHttp = !input.launch.wsl && input.launch.manifest.capabilities.mcpHttp === true;
  const baseServers = preferHttp
    ? input.servers?.map((entry) => upgradeRelayEntryToHttp(entry))
    : input.servers;
  const merged =
    input.toolTurns.length > 0
      ? [
          ...(baseServers ?? []),
          ...input.toolTurns
            .flatMap((turn) => turn.entries)
            .map((entry) => {
              if (preferHttp) return upgradeRelayEntryToHttp(entry);
              return input.wslEngine ? entryFromWsl(entry, input.wslEngine) : entry;
            }),
        ]
      : baseServers;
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
