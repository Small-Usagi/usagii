import {
  canonicalPermissionToolName,
  isPathInsideWorktree,
  type PermissionToolCall,
  shellLeaves,
} from './permission-rules';

/**
 * @primitive isRiskyCall
 * @invariants
 * - What "Ask on risky actions" stops for. Pure: no I/O, no clock.
 * - Fails closed: a call, path or command it does not recognise is risky. Commands run by themselves only when every
 *   part of the line is on the list of harmless ones; the list never holds deletes, installs, pushes or downloads.
 * - Files: deletes, anything outside the project, secrets, and files that decide what runs or is allowed
 *   (`.git/`, `.usagii/`, CI workflows, hooks) are risky; other edits are not.
 * - A tool of another server (MCP) is risky unless the caller knows it only reads. Usagii's own tools are not: what
 *   they do has its own checks.
 * - What a call carries (`PermissionToolCall.carries`) counts too, whatever the call is named.
 * - It decides whether to ask, never whether to refuse; it is no sandbox. Tests and scripts of the project do run.
 * @consumers `ApprovalPolicyEngine` (mode `risky`), `packages/engine/test/risky-actions.test.ts`
 */
export function isRiskyCall(
  call: PermissionToolCall | undefined,
  info: { readonly toolKind?: string; readonly reads?: boolean } = {},
): boolean {
  if (info.reads) return false;
  // Starting a subagent changes nothing yet; each thing it does is checked on its own. Usagii asks for that itself,
  // without a call: a harness that reports the kind doesn't skip the check.
  if (info.toolKind === 'subagent' && !call) return false;
  if (!call || call.opaque) return true;
  if (call.carries?.some((part) => isRiskyCall(part))) return true;
  const root = call.worktreeRoot ?? null;
  const paths = call.arguments ?? (call.argument ? [call.argument] : []);
  switch (canonicalPermissionToolName(call.toolName)) {
    case 'Read':
      return (
        call.unknownPath === true ||
        paths.length === 0 ||
        paths.some((path) => isRiskyPath(path, root))
      );
    case 'Edit':
      return (
        info.toolKind === 'delete' ||
        call.toolName.trim().toLowerCase() === 'delete' ||
        call.unknownPath === true ||
        paths.length === 0 ||
        paths.some((path) => isRiskyPath(path, root))
      );
    case 'Search':
    case 'WebFetch':
    case 'Think':
      return false;
    case 'Bash':
      return !call.argument || isRiskyCommand(call.argument, root);
    default:
      // Only when the title is nothing but the name: more text after it can be a command.
      return !(
        /^mcp__usagii-subagents__/i.test(call.toolName) &&
        (call.argument ?? call.toolName).trim() === call.toolName
      );
  }
}

const EDGE = String.raw`(?:^|[\\/\s"'=:])`;
const SENSITIVE_RE = new RegExp(
  [
    // Secrets. `.env.example` and the like are meant to be read.
    `${EDGE}\\.env(?!\\.(?:example|sample|template|dist)\\b)(?![\\w-])`,
    `${EDGE}\\.(?:ssh|aws|azure|gnupg|kube|docker)(?:[\\\\/]|$)`,
    `${EDGE}\\.(?:npmrc|netrc|pypirc|git-credentials|pgpass)\\b`,
    String.raw`\bid_(?:rsa|dsa|ecdsa|ed25519)\b`,
    String.raw`\.(?:pem|pfx|p12|key|keystore|jks|kdbx)(?![\w-])`,
    `${EDGE}(?:credentials|secrets?)(?:\\.(?:json|ya?ml|toml|env|txt))?(?:[\\\\/\\s"']|$)`,
    // What decides which programs run, or what an agent may do.
    `${EDGE}\\.git(?:[\\\\/]|$)`,
    `${EDGE}\\.(?:usagii|uraura|husky)(?:[\\\\/]|$)`,
    `${EDGE}\\.claude[\\\\/]settings`,
    `${EDGE}\\.codex(?:[\\\\/]|$)`,
    `${EDGE}\\.github[\\\\/]workflows(?:[\\\\/]|$)`,
    // A pattern for hidden names (`.e*`) can reach any of these.
    `${EDGE}\\.[\\w-]*[*?[]`,
  ].join('|'),
  'i',
);

function isRiskyPath(path: string, root: string | null): boolean {
  return SENSITIVE_RE.test(path) || !isPathInsideWorktree(path, root);
}

const words = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/** Commands that only read or print, whatever they are given (paths are checked apart). */
const READS = words(`
  ls dir cat type head tail wc pwd echo printf which where basename dirname realpath stat du df
  cut tr nl cmp diff jq grep egrep fgrep findstr true false test sleep seq cd pushd popd
  get-childitem gci get-content gc get-item gi test-path select-object select select-string sls
  measure-object measure format-list fl format-table ft out-string out-null get-location gl
  set-location sl resolve-path split-path join-path write-output write-host get-date get-command gcm
  convertfrom-json convertto-json sort-object group-object
`);
/** Ordinary file work inside the project, like an edit. */
const FILE_WORK = words('mkdir md touch cp copy mv move copy-item move-item');
/** Checks and build tools a project runs all day. */
const DEV_TOOLS = words('tsc biome eslint prettier vitest jest oxlint ruff mypy pytest');
const PACKAGE_RUNNERS = words('npm pnpm yarn bun');
const SCRIPT_RE =
  /^(?:test|tests|lint|typecheck|type-check|check|build|format|fmt|verify|tsc|dev|start|compile|coverage|unit|e2e)(?:[:._-][\w:.-]*)?$/i;
const RISKY_SCRIPT_RE = /deploy|publish|release|push|upload|clean|reset|migrat|seed|drop|delete/i;
const GIT_READS = words(
  'status diff log show blame rev-parse ls-files ls-tree grep shortlog describe merge-base add mv',
);

/** Words of one simple command, quotes removed. */
function tokens(segment: string): string[] {
  return (segment.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((token) =>
    token.replace(/^(["'])(.*)\1$/s, '$2'),
  );
}

function isHarmlessGit(args: readonly string[]): boolean {
  let rest = [...args];
  for (;;) {
    if (rest[0] === '--no-pager') rest = rest.slice(1);
    else if (rest[0] === '-C') rest = rest.slice(2);
    else break;
  }
  const [command, ...options] = rest;
  if (!command) return false;
  if (options.some((o) => /^(?:--output|--ext-diff|--open-files-in-pager|--exec|-O)/.test(o))) {
    return false;
  }
  if (GIT_READS.has(command)) return !options.some((o) => /^(?:-f|--force)$/.test(o));
  const only = (allowed: RegExp): boolean => options.every((o) => allowed.test(o));
  switch (command) {
    case 'commit':
      return !options.some((o) => o.startsWith('--amend'));
    case 'branch':
      return only(/^(?:--show-current|--list|-a|-r|-v|-vv|--all|--remotes)$/);
    case 'switch':
      return !options.some((o) => /^(?:-f|-C|--force|--force-create|--discard-changes)/.test(o));
    case 'remote':
      return only(/^-v$/);
    case 'stash':
    case 'worktree':
      return options.length === 1 && options[0] === 'list';
    case 'tag':
      return only(/^(?:-l|--list)$/);
    default:
      return false;
  }
}

function isHarmlessScript(runner: string, args: readonly string[]): boolean {
  let [command, ...rest] = args;
  if (command === 'run' || command === 'run-script') {
    // Options before the script's name change how it runs; those ask.
    [command, ...rest] = rest;
  } else if (command === 'exec' || (runner === 'bun' && command === 'x')) {
    return DEV_TOOLS.has((rest[0] ?? '').toLowerCase());
  } else if (!/^(?:t|test|tst|lint|build|typecheck|check|format)$/.test(command ?? '')) {
    return false;
  }
  return (
    !!command && (command === 't' || SCRIPT_RE.test(command)) && !RISKY_SCRIPT_RE.test(command)
  );
}

function isHarmlessSegment(segment: string): boolean {
  const [program = '', ...args] = tokens(segment);
  const name = program.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  if (args.length === 1 && /^(?:--version|-v|-V)$/.test(args[0] as string)) {
    return /^(?:node|bun|deno|npm|pnpm|yarn|git|python3?|cargo|rustc|go|tsc|dotnet|java|ruby)$/.test(
      name,
    );
  }
  if (READS.has(name) || FILE_WORK.has(name)) return true;
  if (DEV_TOOLS.has(name)) return true;
  if (PACKAGE_RUNNERS.has(name)) return isHarmlessScript(name, args);
  switch (name) {
    case 'git':
      return isHarmlessGit(args);
    case 'rg':
      return !args.some((arg) => /^--(?:pre|hostname-bin)/.test(arg));
    case 'find':
      return !args.some((arg) => /^-(?:delete|exec|ok|fprint|fls)/.test(arg));
    case 'sort':
      return !args.some((arg) => /^(?:-[a-z]*o|--output|--compress)/i.test(arg));
    case 'uniq':
      return args.every((arg) => arg.startsWith('-'));
    case 'date':
      return args.every((arg) => arg.startsWith('+'));
    case 'sed':
      // Only "print these lines"; its scripts can write files and run commands.
      return args[0] === '-n' && /^\d+(?:,\d+)?p$/.test(args[1] ?? '') && args.length <= 3;
    case 'npx':
    case 'bunx':
      return DEV_TOOLS.has((args[0] ?? '').toLowerCase());
    case 'cargo':
      return /^(?:test|build|check|clippy|fmt|tree|metadata)$/.test(args[0] ?? '');
    case 'go':
      return /^(?:test|build|vet|fmt|list|version)$/.test(args[0] ?? '');
    case 'dotnet':
      return /^(?:test|build)$/.test(args[0] ?? '');
    case 'python':
    case 'python3':
      return args[0] === '-m' && /^(?:pytest|unittest|mypy|ruff)$/.test(args[1] ?? '');
    default:
      return false;
  }
}

/** Output thrown away or joined; it writes no file. */
const HARMLESS_REDIRECT_RE = /\d?>&\d|[\d&*]?>{1,2}\s*(?:\/dev\/null|\$null|nul)(?![\w./\\-])/gi;
/** Another command, or a file, hidden inside the line. */
const NESTED_RE = /\$\(|`|[<>]/;
/** Variables with a value the line does not show. */
const VARIABLE_RE =
  /\$(?!\?|(?:LASTEXITCODE|null|true|false)\b)(?:\w|\{)|%\w+%|(?:^|[\s"'=])~(?:[\\/\w]|$)/i;

/** A path-like word, or the value of `--option=path`. */
function leavesProject(token: string, root: string | null): boolean {
  const value = /^-{1,2}[\w-]+=(.+)$/.exec(token)?.[1] ?? token;
  // `dir /s`: a Windows switch, not a path.
  if (/^\/[a-z?]$/i.test(value)) return false;
  // `https://…` names no file.
  if (/^https?:\/\//i.test(value)) return false;
  const isPath = /^(?:[A-Za-z]:|[\\/])/.test(value) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value);
  return isPath && !isPathInsideWorktree(value, root);
}

/** True unless every part of the line is known to be harmless and stays inside the project. */
export function isRiskyCommand(command: string, root: string | null): boolean {
  const line = command.replace(HARMLESS_REDIRECT_RE, ' ');
  if (NESTED_RE.test(line) || VARIABLE_RE.test(line) || SENSITIVE_RE.test(line)) return true;
  // Script blocks and sub-expressions (PowerShell) run what is inside them; quoted text is only text.
  if (/[(){}]/.test(line.replace(/"[^"]*"|'[^']*'/g, ''))) return true;
  const { leaves, opaque } = shellLeaves(line);
  if (opaque || leaves.length === 0) return true;
  return leaves.some(
    (leaf) => !isHarmlessSegment(leaf) || tokens(leaf).some((token) => leavesProject(token, root)),
  );
}
