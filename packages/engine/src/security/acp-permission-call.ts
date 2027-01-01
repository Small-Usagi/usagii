import { isMutatingPermissionTool, type PermissionToolCall } from './permission-rules';

export interface AcpPermissionToolCallShape {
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
  /** True when the request named more distinct paths than `maxPaths`, or one that is not text. */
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
  let unreadable = false;
  const pushCandidate = (candidate: unknown): void => {
    if (typeof candidate !== 'string') {
      // It names something nobody can check; the files after it still count.
      if (candidate !== undefined && candidate !== null) unreadable = true;
      return;
    }
    if (candidate.trim().length === 0) return;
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
  return { paths: [...out], truncated: truncated || unreadable };
}

const MCP_TOOL_RE = /^(mcp__[A-Za-z0-9_.-]+)/;
const IDENT_TOOL_RE = /^([A-Za-z_][A-Za-z0-9_.-]{0,127})(?:\s|\(|:|$)/;
/** The names harnesses give a command in a tool's input. */
export const COMMAND_KEYS = ['command', 'cmd', 'commandLine'] as const;
const JOINS_COMMANDS_RE = /[;&|`\n\r]|[$<>]\(/;
/** One word that is an address whose `&`s only join its query. */
const URL_WORD_RE = /^https?:\/\/[^\s;|`$<>(){}\\&]*(?:&[\w.-]+=[^\s;|`$<>(){}\\&]*)*$/i;

/** Whether a field of an input holds any text; a list may hold more than that. */
function hasText(value: unknown): boolean {
  return (Array.isArray(value) ? value : [value]).some((v) => typeof v === 'string' && v.trim());
}

/** Every command an input names, each on its own: which of the names the harness reads can't be told from here. */
function commandsOf(raw: unknown): { readonly lines: readonly string[]; readonly opaque: boolean } {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const values = COMMAND_KEYS.map((key) => input[key]).filter(hasText);
  return {
    lines: [...new Set(values.map((v) => (Array.isArray(v) ? v.join(' ') : String(v))))],
    // A list that is not all text: part of the command can't be read.
    opaque: values.some((v) => Array.isArray(v) && v.some((part) => typeof part !== 'string')),
  };
}

/**
 * True when text could run as more than one command. Fails closed: prose with a `;` or `&` counts too, except the `&`s
 * of an address that ends it. Linear, whatever the length: agents write these titles.
 */
function joinsCommands(title: string): boolean {
  if (!JOINS_COMMANDS_RE.test(title)) return false;
  let start = title.length;
  while (start > 0 && !/\s/.test(title.charAt(start - 1))) start -= 1;
  return !URL_WORD_RE.test(title.slice(start)) || JOINS_COMMANDS_RE.test(title.slice(0, start));
}

/**
 * @primitive permissionCallFromAcpToolCall
 * @invariants
 * - Maps an ACP `session/request_permission` `toolCall` (title, kind, optional `rawInput` / `locations`) to a
 *   {@link PermissionToolCall}. MCP tools keep their `mcp__server__tool` name.
 * - A title can be text the agent wrote, such as its command. So a name never hides what the call does: a command or
 *   file it brings along, or a command written after the name, is in `carries`. When nothing but the title is known,
 *   a title that could run more than one command counts as one. An input with several commands carries each. Pure.
 * @consumers `AcpAdapter`, `packages/engine/test/permission-rules.test.ts`
 */
export function permissionCallFromAcpToolCall(
  toolCall: AcpPermissionToolCallShape | undefined,
  worktreeRoot: string | null,
): PermissionToolCall {
  const title = toolCall?.title?.trim() ?? '';
  const kind = toolCall?.kind?.trim() || 'other';
  const raw = toolCall?.rawInput;
  const { lines: commands, opaque } = commandsOf(raw);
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
    ...(opaque ? { opaque } : {}),
    worktreeRoot,
  });
  const withCarried = (
    call: PermissionToolCall,
    lines: readonly string[],
    fileTools: readonly string[] = [],
  ): PermissionToolCall => {
    const carries = [
      ...lines.map(run),
      ...(extracted.paths.length > 0 || extracted.truncated ? fileTools.map(files) : []),
    ];
    return carries.length > 0 ? { ...call, carries } : call;
  };
  if (mcp?.[1]) {
    const titleIsCommand = titleRuns || (kind === 'execute' && title !== mcp[1]);
    const lines = commands.length > 0 || !titleIsCommand ? commands : [title];
    // Of a call that runs something, the title may be the agent's description: only the command itself counts.
    const argument = kind === 'execute' ? (lines[0] ?? title) : title;
    return withCarried({ toolName: mcp[1], argument, worktreeRoot }, lines, fileToolsOf(kind));
  }
  switch (kind) {
    case 'read':
      return withCarried(files('Read'), commands);
    case 'edit':
    case 'delete':
    case 'move':
      return withCarried(files('Edit'), commands);
    case 'execute':
      return withCarried(run(commands[0] ?? title), commands.slice(1), ['Read']);
    case 'fetch':
      return withCarried(
        { toolName: 'WebFetch', argument: stringField(raw, ['url']) ?? title, worktreeRoot },
        commands,
        ['Read'],
      );
    case 'search':
      return withCarried(
        {
          toolName: 'Search',
          argument: stringField(raw, ['pattern', 'query']) ?? title,
          worktreeRoot,
        },
        commands,
        ['Read'],
      );
    case 'think':
      return withCarried({ toolName: 'Think', argument: title, worktreeRoot }, commands, ['Read']);
    default: {
      const ident = IDENT_TOOL_RE.exec(title)?.[1] ?? 'Other';
      const lines = commands.length > 0 || !titleRuns ? commands : [title];
      // A name that only reads can't be right when the call brings a command.
      const toolName = lines.length > 0 && !isMutatingPermissionTool(ident) ? 'Other' : ident;
      return withCarried(
        {
          toolName,
          argument: title,
          worktreeRoot,
          nameFromTitle: true,
          ...(extracted.paths.length === 0 ? { unknownPath: true } : {}),
        },
        lines,
        fileToolsOf(kind),
      );
    }
  }
}

/** The file tools whose rules apply to files of a call that is only known by its name. */
function fileToolsOf(kind: string): readonly string[] {
  if (kind === 'read' || kind === 'search') return ['Read'];
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return ['Edit'];
  return ['Read', 'Edit'];
}

const REMEMBERED_INPUT_KEYS: readonly string[] = [
  ...COMMAND_KEYS,
  ...ACP_RAW_INPUT_PATH_KEYS,
  ...['url', 'pattern', 'query', 'tool', 'toolName', 'name'],
];

/** The parts of two inputs that rules look at; a value the newer one really has wins. */
function mergeInput(known: unknown, newer: unknown): Record<string, unknown> {
  const entries = (raw: unknown): [string, unknown][] =>
    Object.entries(raw && typeof raw === 'object' ? raw : {});
  const own = entries(newer).filter(
    ([key, value]) => REMEMBERED_INPUT_KEYS.includes(key) && hasText(value),
  );
  const isCommand = ([key]: [string, unknown]): boolean =>
    (COMMAND_KEYS as readonly string[]).includes(key);
  const kept = entries(known).filter((entry) => !own.some(isCommand) || !isCommand(entry));
  return Object.fromEntries([...kept, ...own]);
}

/**
 * @primitive AnnouncedToolCalls
 * @invariants What each tool call of a turn said it is, by id, for a permission request that leaves some of it out:
 *   its title as the harness wrote it, its kind, files, and the parts of its input that rules look at. File contents
 *   are not kept. A later value takes the place of an earlier one, and an empty one never does. All names for a command
 *   are one value.
 * @consumers `AcpAdapter`, `packages/engine/test/acp-permission-call.test.ts`
 */
export class AnnouncedToolCalls extends Map<string, AcpPermissionToolCallShape> {
  /** Takes the params of any `session/update`; everything but a tool call is ignored. */
  remember(params: unknown): void {
    const { update } = (params ?? {}) as { update?: Record<string, unknown> };
    if (update?.sessionUpdate !== 'tool_call' && update?.sessionUpdate !== 'tool_call_update')
      return;
    const { toolCallId, title, kind, rawInput, locations } = update;
    if (typeof toolCallId !== 'string') return;
    this.set(
      toolCallId,
      this.complete(toolCallId, {
        title: typeof title === 'string' ? title : undefined,
        kind: typeof kind === 'string' ? kind : undefined,
        rawInput,
        locations,
      }),
    );
  }

  /** A request's tool call with what it leaves out filled in; what the request says itself wins. */
  complete(
    toolCallId: string,
    toolCall: AcpPermissionToolCallShape | undefined,
  ): AcpPermissionToolCallShape {
    const known = this.get(toolCallId);
    const own = toolCall?.locations;
    return {
      title: toolCall?.title?.trim() ? toolCall.title : known?.title,
      kind: toolCall?.kind?.trim() || known?.kind,
      locations: Array.isArray(own) && own.length > 0 ? own : known?.locations,
      rawInput: mergeInput(known?.rawInput, toolCall?.rawInput),
    };
  }
}
