import { isMutatingPermissionTool, type PermissionToolCall } from './permission-rules';

interface AcpPermissionToolCallShape {
  readonly title?: string | undefined;
  readonly kind?: string | undefined;
  readonly rawInput?: unknown;
  readonly locations?: unknown;
}

function stringField(obj: unknown, keys: readonly string[]): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) {
      return (v as string[]).join(' ');
    }
  }
  return null;
}

/** Upper bound on distinct paths extracted from a single ACP toolCall for rule evaluation. */
export const MAX_ACP_TOOL_CALL_PATHS = 256;

export interface ExtractedAcpPaths {
  readonly paths: readonly string[];
  /** True when the request named more distinct paths than `maxPaths` (or contained unreadable array entries). */
  readonly truncated: boolean;
}

const ACP_RAW_INPUT_PATH_KEYS = [
  'file_path',
  'filePath',
  'path',
  'absolute_path',
  'notebook_path',
  'paths',
] as const;

/**
 * Shared affected-path extractor for ACP `session/request_permission` `toolCall` payloads, used by
 * both permission evaluation (`permissionCallFromAcpToolCall`) and checkpoint preparation
 * (`inspectContainedPermissionPaths`). Reads `locations` and `rawInput.{file_path,filePath,path,
 * absolute_path,notebook_path,paths}` without spreading untrusted arrays.
 */
export function extractAcpToolCallPaths(
  toolCall: unknown,
  maxPaths = MAX_ACP_TOOL_CALL_PATHS,
): ExtractedAcpPaths {
  if (typeof toolCall !== 'object' || toolCall === null) {
    return { paths: [], truncated: false };
  }
  const call = toolCall as Record<string, unknown>;
  const out = new Set<string>();
  let truncated = false;
  const pushCandidate = (candidate: unknown): void => {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) return;
    if (out.has(candidate)) return;
    if (out.size >= maxPaths) {
      truncated = true;
      return;
    }
    out.add(candidate);
  };
  if (Array.isArray(call.locations)) {
    for (const loc of call.locations) {
      const candidate =
        typeof loc === 'object' && loc !== null ? (loc as { path?: unknown }).path : loc;
      pushCandidate(candidate);
      if (truncated) break;
    }
  }
  if (!truncated && typeof call.rawInput === 'object' && call.rawInput !== null) {
    const input = call.rawInput as Record<string, unknown>;
    for (const key of ACP_RAW_INPUT_PATH_KEYS) {
      const value = input[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          pushCandidate(item);
          if (truncated) break;
        }
      } else {
        pushCandidate(value);
      }
      if (truncated) break;
    }
  }
  return { paths: [...out], truncated };
}

const MCP_TOOL_RE = /^(mcp__[A-Za-z0-9_.-]+)/;
const IDENT_TOOL_RE = /^([A-Za-z_][A-Za-z0-9_.-]{0,127})(?:\s|\(|:|$)/;
const COMMAND_KEYS = ['command', 'cmd', 'commandLine'] as const;
/** An address at the end of a title whose `&`s only join its query. */
const URL_AT_END_RE = /https?:\/\/[^\s;|`$<>(){}\\&]*(?:&[\w.-]+=[^\s;|`$<>(){}\\&]*)*$/i;

/** True when text could run as more than one command. Fails closed: prose with a `;` or `&` counts too. */
function joinsCommands(title: string): boolean {
  return /[;&|`\n\r]|[$<>]\(/.test(title.replace(URL_AT_END_RE, ''));
}

/**
 * @primitive permissionCallFromAcpToolCall
 * @invariants
 * - Maps an ACP `session/request_permission` `toolCall` (title, kind, optional `rawInput` / `locations`) to a
 *   {@link PermissionToolCall}. MCP tools keep their `mcp__server__tool` name.
 * - A title can be text the agent wrote, such as its command. So a name never hides what the call does: a command or
 *   file it brings along, or a command written after the name, is in `carries`. When nothing but the title is known,
 *   a title that could run more than one command counts as one. Pure.
 * @consumers `AcpAdapter`, `packages/engine/test/permission-rules.test.ts`
 */
export function permissionCallFromAcpToolCall(
  toolCall: AcpPermissionToolCallShape | undefined,
  worktreeRoot: string | null,
): PermissionToolCall {
  const title = toolCall?.title?.trim() ?? '';
  const kind = toolCall?.kind?.trim() || 'other';
  const raw = toolCall?.rawInput;
  const command = stringField(raw, COMMAND_KEYS);
  const mcp =
    MCP_TOOL_RE.exec(title) ??
    MCP_TOOL_RE.exec(stringField(raw, ['tool', 'toolName', 'name']) ?? '');
  const extracted = extractAcpToolCallPaths(toolCall);
  const titleRuns = joinsCommands(title);
  const files = (toolName: string): PermissionToolCall => {
    const [first] = extracted.paths;
    return {
      toolName,
      argument: first ?? title,
      ...(extracted.paths.length > 1 ? { arguments: extracted.paths } : {}),
      ...(extracted.truncated ? { opaque: true } : {}),
      ...(first === undefined ? { unknownPath: true } : {}),
      worktreeRoot,
    };
  };
  const run = (line: string): PermissionToolCall => ({
    toolName: 'Bash',
    argument: line,
    worktreeRoot,
  });
  const withCarried = (
    call: PermissionToolCall,
    line: string | null,
    fileTools: readonly string[] = [],
  ): PermissionToolCall => {
    const carries = [
      ...(line === null ? [] : [run(line)]),
      ...(extracted.paths.length > 0 ? fileTools.map(files) : []),
    ];
    return carries.length > 0 ? { ...call, carries } : call;
  };
  if (mcp?.[1]) {
    const line = command ?? (titleRuns || (kind === 'execute' && title !== mcp[1]) ? title : null);
    // Of a call that runs something, the title may be the agent's description: only the command itself counts.
    const argument = kind === 'execute' ? (line ?? title) : title;
    return withCarried({ toolName: mcp[1], argument, worktreeRoot }, line, fileToolsOf(kind));
  }
  switch (kind) {
    case 'read':
      return withCarried(files('Read'), command);
    case 'edit':
    case 'delete':
    case 'move':
      return withCarried(files('Edit'), command);
    case 'execute':
      return withCarried(run(command ?? title), null, ['Read']);
    case 'fetch':
      return withCarried(
        { toolName: 'WebFetch', argument: stringField(raw, ['url']) ?? title, worktreeRoot },
        command,
        ['Read'],
      );
    case 'search':
      return withCarried(
        {
          toolName: 'Search',
          argument: stringField(raw, ['pattern', 'query']) ?? title,
          worktreeRoot,
        },
        command,
        ['Read'],
      );
    case 'think':
      return withCarried({ toolName: 'Think', argument: title, worktreeRoot }, command, ['Read']);
    default: {
      const ident = IDENT_TOOL_RE.exec(title)?.[1] ?? 'Other';
      const line = command ?? (titleRuns ? title : null);
      // A name that only reads can't be right when the call brings a command.
      const toolName = line !== null && !isMutatingPermissionTool(ident) ? 'Other' : ident;
      return withCarried({ toolName, argument: title, worktreeRoot }, line, fileToolsOf(kind));
    }
  }
}

/** The file tools whose rules apply to files of a call that is only known by its name. */
function fileToolsOf(kind: string): readonly string[] {
  if (kind === 'read' || kind === 'search') return ['Read'];
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return ['Edit'];
  return ['Read', 'Edit'];
}
