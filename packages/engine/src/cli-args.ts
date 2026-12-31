import { AIDER_ACP_FLAG } from './bridges/launch';
import { LOOKUP_FLAG } from './lookup/lookup-line';

/** Parsed engine startup flags. */
export interface EngineCliArgs {
  readonly pipeName: string | undefined;
  readonly lockName: string | undefined;
  readonly profileDb?: string | undefined;
  readonly version: boolean;
  /** Runs the local stdio MCP bridge for `spawn_subagent` without acquiring the engine lock (R7). */
  readonly mcpSpawnBridge?: boolean;
  /** Runs the small program harnesses start to reach one of the user's MCP servers through the engine. */
  readonly mcpRelay?: boolean;
  /** Speaks ACP for Aider without acquiring the engine lock: Aider's program, then its arguments. */
  readonly aiderAcp?: readonly string[];
  /** Looks something up in the chat it is run from: the words after `usagii-lookup`. */
  readonly lookup?: readonly string[];
}

/** Parses CLI flags for the Usagii per-user engine binary. */
export function parseEngineArgs(argv: readonly string[]): EngineCliArgs {
  if (argv[0] === LOOKUP_FLAG) {
    return { pipeName: undefined, lockName: undefined, version: false, lookup: argv.slice(1) };
  }
  const own = argv.indexOf(AIDER_ACP_FLAG);
  // Everything after it is Aider's, whatever it is called.
  if (own !== -1) {
    const aiderAcp = argv.slice(own + 1);
    return { pipeName: undefined, lockName: undefined, version: false, aiderAcp };
  }
  let pipeName: string | undefined;
  let lockName: string | undefined;
  let profileDb: string | undefined;
  let version = false;
  let mcpSpawnBridge = false;
  let mcpRelay = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version') {
      version = true;
    } else if (arg === '--mcp-spawn-bridge') {
      mcpSpawnBridge = true;
    } else if (arg === '--mcp-relay') {
      mcpRelay = true;
    } else if (arg === '--pipe') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--pipe requires a pipe name');
      }
      pipeName = next;
      i++;
    } else if (arg === '--lock') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--lock requires a lock name');
      }
      lockName = next;
      i++;
    } else if (arg === '--profile-db') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--profile-db requires a database path');
      }
      profileDb = next;
      i++;
    }
  }

  return {
    pipeName,
    lockName,
    ...(profileDb === undefined ? {} : { profileDb }),
    version,
    ...(mcpSpawnBridge ? { mcpSpawnBridge: true } : {}),
    ...(mcpRelay ? { mcpRelay: true } : {}),
  };
}
