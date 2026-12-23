import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type McpConfigServer, mcpServersFrom } from '@usagii/shared';

interface Source {
  readonly from: string;
  readonly file: string;
  /** Where the servers are in the file. */
  readonly field: string;
}

const MAX_BYTES = 8 * 1024 * 1024;

function sources(home: string): Source[] {
  const appData = join(home, 'AppData', 'Roaming');
  const opencode = join(home, '.config', 'opencode');
  return [
    { from: 'Claude Code', file: join(home, '.claude.json'), field: 'mcpServers' },
    {
      from: 'Claude',
      file: join(appData, 'Claude', 'claude_desktop_config.json'),
      field: 'mcpServers',
    },
    { from: 'Codex', file: join(home, '.codex', 'config.toml'), field: 'mcp_servers' },
    { from: 'Cursor', file: join(home, '.cursor', 'mcp.json'), field: 'mcpServers' },
    { from: 'VS Code', file: join(appData, 'Code', 'User', 'mcp.json'), field: 'servers' },
    { from: 'Gemini CLI', file: join(home, '.gemini', 'settings.json'), field: 'mcpServers' },
    { from: 'OpenCode', file: join(opencode, 'opencode.json'), field: 'mcp' },
    { from: 'OpenCode', file: join(opencode, 'opencode.jsonc'), field: 'mcp' },
  ];
}

/**
 * MCP servers other tools on this computer have, with their values. Files that are missing or can't be read are
 * skipped, and nothing is ever written to them.
 */
export async function findServers(
  home: string = homedir(),
): Promise<{ from: string; servers: McpConfigServer[] }[]> {
  const groups = new Map<string, McpConfigServer[]>();
  for (const { from, file, field } of sources(home)) {
    try {
      const bytes = await readFile(file);
      if (bytes.byteLength > MAX_BYTES) continue;
      const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
      const config = (file.endsWith('.toml') ? Bun.TOML : Bun.JSONC).parse(text) as Record<
        string,
        unknown
      > | null;
      const have = groups.get(from) ?? [];
      const names = new Set(have.map((server) => server.name));
      const servers = mcpServersFrom(config?.[field]).filter((server) => !names.has(server.name));
      if (servers.length > 0) groups.set(from, [...have, ...servers]);
    } catch {
      // Not installed, or half written right now.
    }
  }
  return [...groups].map(([from, servers]) => ({ from, servers }));
}
