import type { McpServerRecord, TransitionKind } from '@usagii/shared';

export interface AcpStdioMcpServerEntry {
  readonly type?: 'stdio';
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface AcpHttpMcpServerEntry {
  readonly type: 'http';
  readonly name: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly command?: undefined;
  readonly args?: undefined;
  readonly env?: undefined;
}

export type AcpMcpServerEntry = AcpStdioMcpServerEntry | AcpHttpMcpServerEntry;

export interface CodeModeStubDescriptor {
  readonly name: 'code_mode_runtime';
  readonly description: string;
  readonly deferredServerIds: readonly string[];
  readonly deferredServerNames: readonly string[];
}

export interface GateMcpServersResult {
  readonly activeServers: readonly McpServerRecord[];
  readonly acpMcpServers: readonly AcpMcpServerEntry[];
  readonly gatedServerNames: readonly string[];
  readonly strippedServerCount: number;
  readonly codeModeStub: CodeModeStubDescriptor | null;
  readonly discoveryNote: string;
}

/**
 * @primitive gateMcpServersForTurn
 * @invariants
 * - On cross-provider/cross-harness switch boot, strips all unpinned MCP server tool schemas to avoid Turn-1 cold-cache bloat and keeps only pinned servers (`pinnedServerIds`; there is no separate "core" tier).
 * - The deferred servers are reported as a `codeModeStub` descriptor (data only) plus a neutral discovery note. The note never names a tool: no `code_mode_runtime` tool is registered in the live turn path yet.
 * - On same-model / same-provider turns, preserves active servers unchanged so static prompt-cache prefixes stay byte-for-byte identical.
 * @consumers `HandoffCompiler`, `DurableChatService`, `packages/engine/test/handoff-compiler.test.ts`
 */
function toAcpMcpServers(servers: readonly McpServerRecord[]): AcpMcpServerEntry[] {
  const entries: AcpMcpServerEntry[] = [];
  for (const s of servers) {
    if (s.transport === 'stdio') {
      entries.push({
        name: s.displayName,
        command: s.commandOrUrl,
        args: [],
      });
    } else if (s.transport === 'streamable_http') {
      entries.push({
        type: 'http',
        name: s.displayName,
        url: s.commandOrUrl,
      });
    }
  }
  return entries;
}

export function gateMcpServersForTurn(input: {
  readonly servers: readonly McpServerRecord[];
  readonly transitionKind: TransitionKind;
  readonly presetId?: string;
  readonly pinnedServerIds?: ReadonlySet<string>;
}): GateMcpServersResult {
  const enabled = input.servers.filter((s) => s.enabled);

  if (input.transitionKind !== 'cross_provider') {
    return {
      activeServers: enabled,
      acpMcpServers: toAcpMcpServers(enabled),
      gatedServerNames: [],
      strippedServerCount: 0,
      codeModeStub: null,
      discoveryNote: '',
    };
  }

  const pinned = input.pinnedServerIds ?? new Set<string>();
  const activeServers = enabled.filter((s) => pinned.has(s.serverId));
  const gatedServers = enabled.filter((s) => !pinned.has(s.serverId));
  const gatedServerNames = gatedServers.map((s) => s.displayName);
  const gatedServerIds = gatedServers.map((s) => s.serverId);

  const codeModeStub: CodeModeStubDescriptor | null =
    gatedServers.length > 0
      ? Object.freeze({
          name: 'code_mode_runtime',
          description: `CodeModeRuntime stub: discover or execute tools from ${gatedServers.length} deferred MCP server(s) on demand (${gatedServerNames.join(', ')}).`,
          deferredServerIds: Object.freeze(gatedServerIds),
          deferredServerNames: Object.freeze(gatedServerNames),
        })
      : null;

  const discoveryNote =
    gatedServerNames.length > 0
      ? // Never name a tool here: no `code_mode_runtime` tool is registered yet, and the model
        // would try to call it. `codeModeStub` carries the deferred-server data for when one is.
        `Deferred idle MCP servers (${gatedServerNames.length}): ${gatedServerNames.join(', ')}. Request on-demand discovery only if needed.`
      : '';

  return {
    activeServers,
    acpMcpServers: toAcpMcpServers(activeServers),
    gatedServerNames,
    strippedServerCount: gatedServers.length,
    codeModeStub,
    discoveryNote,
  };
}
