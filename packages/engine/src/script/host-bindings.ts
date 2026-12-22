import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { InlineShellRun, InlineShellTarget } from '@usagii/shared';
import { z } from 'zod';
import { resolveGit, toProcessArgv } from '../git/which-git';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import { ProcessRunner } from '../process/process-runner';
import type { InlineShellRunner } from '../shell/inline-shell-runner';
import {
  maskFileText,
  type ReadLineRange,
  type SessionReadHashTracker,
  type StagedRead,
  sliceLineRange,
} from '../tools/read-hashes';

/** Structured error thrown by host bindings so Psychoscript scripts can catch & self-correct. */
export class ScriptHostError extends Error {
  readonly code: string;
  readonly suggestions: readonly string[];

  constructor(code: string, message: string, suggestions: readonly string[] = []) {
    super(message);
    this.name = 'ScriptHostError';
    this.code = code;
    this.suggestions = suggestions;
  }
}

/** Driver-agnostic descriptor for one host binding exposed to `PsychoscriptVm`. */
export interface ScriptHostBindingSpec {
  readonly type: 'async' | 'sync-thenable';
  readonly handler: (args: readonly unknown[], signal: AbortSignal) => unknown | Promise<unknown>;
  readonly properties?: Readonly<Record<string, ScriptHostBindingSpec>>;
}

export type ScriptHostBindingsMap = Readonly<
  Record<string, ScriptHostBindingSpec | Record<string, ScriptHostBindingSpec>>
>;

export interface RgMatch {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface ShellRunResult {
  readonly exitCode: number | null;
  readonly output: string;
  readonly status: InlineShellRun['status'];
  readonly spilledArtifactId: string | null;
}

export interface ScriptHostBindingsContext {
  readonly threadId: string;
  readonly worktreePath: string;
  readonly inlineShellRunner: InlineShellRunner;
  readonly processRunner?: ProcessRunner;
  /** Resolves the thread's shell context (worktree, distro, permission rules) before each shell call. */
  readonly prepareShellContext?: (threadId: string) => Promise<void>;
  /** Optional home directory override (used in tests to verify vendor auth path blocking). */
  readonly homeDir?: string;
  /** Enables deduplication in `fs.readDelta`; without it (user macros) it returns the file text. */
  readonly readDelta?: ScriptReadDeltaContext;
}

export interface ScriptReadDeltaContext {
  readonly tracker: SessionReadHashTracker;
  /** 1-based number of the turn the script runs in. */
  readonly turnNumber: number;
  /** Receives every read; the owner commits those whose text reached the model. */
  readonly onStaged: (read: StagedRead) => void;
}

const shellRunArgsSchema = z.tuple([
  z.string().min(1, 'shell.run requires a non-empty command string').max(4096),
  z
    .strictObject({
      cwd: z.string().min(1).max(4096).optional(),
      approved: z.boolean().optional(),
    })
    .optional(),
]);

const rgSearchArgsSchema = z.tuple([
  z.string().min(1, 'rg.search requires a non-empty pattern string').max(1024),
  z
    .strictObject({
      path: z.string().min(1).max(1024).optional(),
      glob: z.string().min(1).max(256).optional(),
      maxResults: z.int().min(1).max(500).optional(),
      ignoreCase: z.boolean().optional(),
    })
    .optional(),
]);

const gitDiffArgsSchema = z.tuple([
  z
    .strictObject({
      statOnly: z.boolean().optional(),
      path: z.string().min(1).max(1024).optional(),
    })
    .optional(),
]);

const fsReadArgsSchema = z.tuple([
  z.string().min(1, 'fs.read requires a non-empty relative path inside the worktree').max(1024),
  z
    .strictObject({
      startLine: z.int().min(1).optional(),
      endLine: z.int().min(1).optional(),
    })
    .optional(),
]);

const fsReadDeltaArgsSchema = z.tuple([
  z
    .string()
    .min(1, 'fs.readDelta requires a non-empty relative path inside the worktree')
    .max(1024),
  z
    .strictObject({
      startLine: z.int().min(1).optional(),
      endLine: z.int().min(1).optional(),
      forceFull: z.boolean().optional(),
    })
    .optional(),
]);

/** Forbidden vendor auth directories (relative to user home) that `fs.read` hard-blocks. */
const BLOCKED_HOME_REL_DIRS = ['.claude', '.codex', '.gemini', '.config/opencode'] as const;

function formatZodHint(bindingName: string, issues: readonly z.core.$ZodIssue[]): string {
  const details = issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'args';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
  return `Invalid arguments for ${bindingName}: ${details}`;
}

/**
 * Safely quotes a tagged-template substitution for shell execution without metacharacter injection.
 * Uses PowerShell single-quoted escaping (`''`) for `'powershell'` targets and POSIX single-quoted
 * escaping (`'\''`) for `'bash'` / `'sh'` / `'wsl'` targets.
 */
export function quoteShellSubstitution(
  value: unknown,
  shellTarget: InlineShellTarget = 'bash',
): string {
  const raw = String(value ?? '');
  if (raw.length === 0) return "''";
  if (/^[a-zA-Z0-9_./:@%+=,-]+$/.test(raw)) return raw;
  if (shellTarget === 'powershell') {
    return `'${raw.replaceAll("'", "''")}'`;
  }
  return `'${raw.replaceAll("'", "'\\''")}'`;
}

/** Parses tagged template call arguments `(strings, ...substitutions)` or single-string call. */
function parseTaggedTemplate(
  args: readonly unknown[],
  bindingName: string,
): { readonly strings: readonly string[]; readonly values: readonly unknown[] } {
  const first = args[0];
  if (Array.isArray(first) && first.every((part) => typeof part === 'string')) {
    return { strings: first as readonly string[], values: args.slice(1) };
  }
  if (typeof first === 'string' && args.length === 1) {
    return { strings: [first], values: [] };
  }
  throw new ScriptHostError(
    'invalid_arguments',
    `Invalid arguments for ${bindingName}: expected a tagged template literal or a single string.`,
    [`Use ${bindingName}\`...\` or pass a string argument.`],
  );
}

function isEnvFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return lower === '.env' || lower.startsWith('.env.') || lower.endsWith('.env');
}

function isSubPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Resolves `requestedPath` strictly inside `worktreePath`, rejecting `../` traversal,
 * symlink escapes, `.env*` files, and vendor auth directories (`~/.claude`, `~/.codex`,
 * `~/.gemini`, `~/.config/opencode`).
 */
export function resolveJailedWorktreePath(
  worktreePath: string,
  requestedPath: string,
  homeDir = homedir(),
): string {
  if (!requestedPath || requestedPath.includes('\0')) {
    throw new ScriptHostError('path_blocked', 'Invalid path: empty or contains null byte.');
  }

  let canonicalWorktree: string;
  try {
    canonicalWorktree = realpathSync(worktreePath);
  } catch {
    canonicalWorktree = resolve(worktreePath);
  }

  const candidate = isAbsolute(requestedPath)
    ? resolve(requestedPath)
    : resolve(canonicalWorktree, requestedPath);

  // Check vendor auth paths against both candidate and realpath.
  const canonicalHome = resolve(homeDir);
  for (const relDir of BLOCKED_HOME_REL_DIRS) {
    const blockedRoot = resolve(canonicalHome, relDir);
    if (isSubPath(blockedRoot, candidate)) {
      throw new ScriptHostError(
        'path_blocked',
        `Access denied: vendor auth directory "${relDir}" is strictly blocked.`,
      );
    }
  }

  if (!isSubPath(canonicalWorktree, candidate)) {
    throw new ScriptHostError(
      'path_blocked',
      `Access denied: "${requestedPath}" resolves outside the workspace worktree.`,
    );
  }

  let canonicalTarget = candidate;
  try {
    canonicalTarget = realpathSync(candidate);
  } catch {
    // File may not exist yet; candidate is already verified inside worktree.
  }

  if (!isSubPath(canonicalWorktree, canonicalTarget)) {
    throw new ScriptHostError(
      'path_blocked',
      `Access denied: symlink target for "${requestedPath}" escapes the workspace worktree.`,
    );
  }

  for (const relDir of BLOCKED_HOME_REL_DIRS) {
    const blockedRoot = resolve(canonicalHome, relDir);
    if (isSubPath(blockedRoot, canonicalTarget)) {
      throw new ScriptHostError(
        'path_blocked',
        `Access denied: vendor auth directory "${relDir}" is strictly blocked.`,
      );
    }
  }

  const segments = canonicalTarget.split(sep);
  if (segments.some((seg) => isEnvFileName(seg)) || isEnvFileName(basename(requestedPath))) {
    throw new ScriptHostError(
      'path_blocked',
      `Access denied: environment secret files (.env*) are blocked from script reads.`,
    );
  }

  return canonicalTarget;
}

function createAbortError(message = 'Aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

async function runManagedProcess(
  runner: ProcessRunner,
  input: {
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
    readonly label: string;
  },
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  if (input.signal.aborted) throw createAbortError(`${input.label} aborted`);
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') cleanEnv[k] = v;
  }
  const handle = runner.spawnManaged({
    worktreeRoot: input.cwd,
    command: input.command,
    args: [...input.args],
    env: cleanEnv,
    label: input.label,
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  handle.process.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(Buffer.from(chunk)));
  handle.process.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(Buffer.from(chunk)));

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void handle.requestStop();
  }, input.timeoutMs);

  const onAbort = (): void => {
    void handle.requestStop();
  };
  input.signal.addEventListener('abort', onAbort, { once: true });

  try {
    const exitCode = await new Promise<number>((resolveExit, rejectExit) => {
      handle.process.once('error', (err) => rejectExit(err));
      handle.process.once('close', (code) => resolveExit(code ?? 1));
    });
    if (input.signal.aborted) throw createAbortError(`${input.label} aborted`);
    if (timedOut) throw new Error(`${input.label} timed out after ${input.timeoutMs}ms`);
    return {
      exitCode,
      stdout: Buffer.concat(stdoutChunks).toString('utf8'),
      stderr: Buffer.concat(stderrChunks).toString('utf8'),
    };
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener('abort', onAbort);
  }
}

async function runRipgrepParameterized(
  worktreePath: string,
  pattern: string,
  opts: {
    readonly path?: string;
    readonly glob?: string;
    readonly maxResults?: number;
    readonly ignoreCase?: boolean;
  },
  signal: AbortSignal,
  runner: ProcessRunner,
  homeDir: string,
): Promise<readonly RgMatch[]> {
  if (signal.aborted) throw createAbortError('rg aborted');
  const maxResults = opts.maxResults ?? 100;
  const searchTarget = opts.path
    ? resolveJailedWorktreePath(worktreePath, opts.path, homeDir)
    : resolve(worktreePath);

  const rgArgs: string[] = [
    '--json',
    '--no-heading',
    '--color=never',
    '--hidden',
    '--glob',
    '!.git',
    '--glob',
    '!.env*',
  ];
  if (opts.ignoreCase) rgArgs.push('--ignore-case');
  if (opts.glob) rgArgs.push('--glob', opts.glob);
  rgArgs.push('--', pattern, searchTarget);

  try {
    const res = await runManagedProcess(runner, {
      command: 'rg',
      args: rgArgs,
      cwd: worktreePath,
      signal,
      timeoutMs: 15_000,
      label: 'script-rg',
    });
    if (signal.aborted) throw createAbortError('rg aborted');
    if (res.exitCode !== 0 && res.exitCode !== 1) {
      throw new Error(res.stderr || `rg exited with ${res.exitCode}`);
    }
    const matches: RgMatch[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      if (!rawLine.trim()) continue;
      if (matches.length >= maxResults) break;
      try {
        const parsed = JSON.parse(rawLine) as {
          type?: string;
          data?: {
            path?: { text?: string };
            line_number?: number;
            lines?: { text?: string };
          };
        };
        if (parsed.type === 'match' && parsed.data?.path?.text && parsed.data.line_number) {
          const absFile = isAbsolute(parsed.data.path.text)
            ? parsed.data.path.text
            : resolve(worktreePath, parsed.data.path.text);
          if (isEnvFileName(basename(absFile))) continue;
          const relFile = relative(worktreePath, absFile).replaceAll('\\', '/');
          const rawText = (parsed.data.lines?.text ?? '').replace(/\r?\n$/, '');
          matches.push({
            file: relFile,
            line: parsed.data.line_number,
            text: maskSecretsWithPlaceholders(rawText).text,
          });
        }
      } catch {
        // Ignore non-JSON lines from rg.
      }
    }
    return matches;
  } catch (err) {
    if (signal.aborted) throw createAbortError('rg aborted');
    // Fallback pure-TS regex scan if `rg` binary is unavailable on PATH.
    const msg = err instanceof Error ? err.message : String(err);
    if (
      !msg.includes('ENOENT') &&
      !msg.includes('not found') &&
      !msg.includes('Executable not found')
    ) {
      throw new ScriptHostError('rg_failed', maskSecretsWithPlaceholders(msg).text);
    }
    return fallbackScanWorktree(
      worktreePath,
      searchTarget,
      pattern,
      maxResults,
      Boolean(opts.ignoreCase),
    );
  }
}

function fallbackScanWorktree(
  worktreePath: string,
  targetPath: string,
  pattern: string,
  maxResults: number,
  ignoreCase: boolean,
): readonly RgMatch[] {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch (err) {
    throw new ScriptHostError(
      'invalid_pattern',
      `Invalid search pattern: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const matches: RgMatch[] = [];
  const walk = (dirOrFile: string): void => {
    if (matches.length >= maxResults) return;
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(dirOrFile);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      const name = basename(dirOrFile);
      if (name === '.git' || name === 'node_modules') return;
      for (const entry of readdirSync(dirOrFile)) {
        if (matches.length >= maxResults) return;
        walk(resolve(dirOrFile, entry));
      }
      return;
    }
    if (!st.isFile() || isEnvFileName(basename(dirOrFile))) return;
    let content: string;
    try {
      content = readFileSync(dirOrFile, 'utf8');
    } catch {
      return;
    }
    const lines = content.split(/\r?\n/);
    const relFile = relative(worktreePath, dirOrFile).replaceAll('\\', '/');
    for (let i = 0; i < lines.length; i += 1) {
      if (matches.length >= maxResults) return;
      const lineText = lines[i] ?? '';
      if (regex.test(lineText)) {
        matches.push({
          file: relFile,
          line: i + 1,
          text: maskSecretsWithPlaceholders(lineText).text,
        });
      }
    }
  };
  walk(targetPath);
  return matches;
}

interface LineRangeOptions {
  readonly startLine?: number;
  readonly endLine?: number;
}

function assertLineOrder(bindingName: string, opts: LineRangeOptions | undefined): void {
  if (
    opts?.startLine !== undefined &&
    opts.endLine !== undefined &&
    opts.endLine < opts.startLine
  ) {
    throw new ScriptHostError(
      'invalid_arguments',
      `${bindingName}: endLine must be greater than or equal to startLine.`,
    );
  }
}

function toLineRange(opts: LineRangeOptions | undefined): ReadLineRange | undefined {
  if (opts?.startLine === undefined && opts?.endLine === undefined) return undefined;
  return {
    startLine: opts.startLine ?? 1,
    ...(opts.endLine !== undefined ? { endLine: opts.endLine } : {}),
  };
}

/**
 * @primitive createScriptHostBindings
 * @invariants
 * - Exposes strictly 4 safe local host capability groups (`sh`/`shell.run`, `rg`/`rg.search`,
 *   read-only `git.status()`/`git.diff()`, and worktree-jailed `fs.read()`/`fs.readDelta()`) with zero `psychoscript` imports.
 * - `sh`/`shell.run` delegates exclusively to `InlineShellRunner` (inheriting Windows/WSL2 routing,
 *   `Bun.stripANSI()`, `maskSecretsWithPlaceholders`, `<250ms` `AbortSignal`, and `allow`/`ask`/`deny` rules).
 * - `fs.read` always returns masked file text, so `JSON.parse(await fs.read(...))` is safe.
 *   `fs.readDelta` may return an unchanged receipt or a unified diff, only when `ctx.readDelta` is set.
 * - Both mask the whole file before cutting a line range.
 * - Both resolve canonical/symlink paths and hard-block `.env*`, `~/.claude`, `~/.codex`,
 *   `~/.gemini`, `~/.config/opencode`, and any path outside `worktreePath`.
 * - Every host call validates arguments via `zod/v4` `safeParse` and throws catchable `ScriptHostError` hints.
 * - Never exposes vendor auth files, OS keychain secrets, `profile:switch`, or quota-rotation hooks.
 * @consumers `PsychoscriptVm`, `MacroRunner`, `createRunScriptTool`, `packages/engine/test/psychoscript-vm.test.ts`
 */
export function createScriptHostBindings(ctx: ScriptHostBindingsContext): ScriptHostBindingsMap {
  const processRunner = ctx.processRunner ?? new ProcessRunner();
  const homeDir = ctx.homeDir ?? homedir();

  const runShellCommand = async (
    command: string,
    opts: { readonly cwd?: string; readonly approved?: boolean } | undefined,
    signal: AbortSignal,
  ): Promise<ShellRunResult> => {
    if (signal.aborted) throw createAbortError('shell.run aborted');
    await ctx.prepareShellContext?.(ctx.threadId);
    if (signal.aborted) throw createAbortError('shell.run aborted');
    const resolvedCwd = opts?.cwd
      ? resolveJailedWorktreePath(ctx.worktreePath, opts.cwd, homeDir)
      : ctx.worktreePath;
    const subRunId = `script_sh_${crypto.randomUUID()}`;
    const onAbort = (): void => {
      void ctx.inlineShellRunner.abortInline(ctx.threadId, subRunId);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const run = await ctx.inlineShellRunner.runInline({
        threadId: ctx.threadId,
        command,
        cwd: resolvedCwd,
        runId: subRunId,
        defaultDecision: 'ask',
        recordPendingApproval: false,
      });
      if (signal.aborted || run.status === 'aborted') {
        throw createAbortError('shell command aborted');
      }
      if (run.status === 'denied') {
        throw new ScriptHostError(
          'permission_denied',
          run.errorMessage ?? `Command denied by shell permission rules: ${command}`,
          ['Avoid destructive or denied commands; scripts cannot bypass shell permission rules.'],
        );
      }
      if (run.status === 'pending_approval') {
        throw new ScriptHostError(
          'approval_required',
          run.errorMessage ??
            `Scripts cannot run commands that require interactive approval (no matching allow rule): ${command}`,
          ['Only commands covered by a Bash allow rule can run from scripts.'],
        );
      }
      return {
        exitCode: run.exitCode,
        output: run.output,
        status: run.status,
        spilledArtifactId: run.spilledArtifactId,
      };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };

  const shBinding: ScriptHostBindingSpec = {
    type: 'async',
    handler: async (args, signal) => {
      const { strings, values } = parseTaggedTemplate(args, 'sh');
      const shellTarget = ctx.inlineShellRunner.getShellTarget(ctx.threadId, ctx.worktreePath);
      let built = strings[0] ?? '';
      for (let i = 0; i < values.length; i += 1) {
        built += quoteShellSubstitution(values[i], shellTarget) + (strings[i + 1] ?? '');
      }
      const trimmed = built.trim();
      if (!trimmed) {
        throw new ScriptHostError('invalid_arguments', 'sh`...` requires a non-empty command.');
      }
      return runShellCommand(trimmed, undefined, signal);
    },
  };

  const shellRunBinding: ScriptHostBindingSpec = {
    type: 'async',
    handler: async (args, signal) => {
      const parsed = shellRunArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw new ScriptHostError(
          'invalid_arguments',
          formatZodHint('shell.run', parsed.error.issues),
          ['Call shell.run(command: string, opts?: { cwd?: string })'],
        );
      }
      const [command, opts] = parsed.data;
      return runShellCommand(command, opts, signal);
    },
  };

  const rgSearchBinding: ScriptHostBindingSpec = {
    type: 'async',
    handler: async (args, signal) => {
      const parsed = rgSearchArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw new ScriptHostError(
          'invalid_arguments',
          formatZodHint('rg.search', parsed.error.issues),
          [
            'Call rg.search(pattern: string, opts?: { path?: string, glob?: string, maxResults?: number, ignoreCase?: boolean })',
          ],
        );
      }
      const [pattern, opts] = parsed.data;
      return runRipgrepParameterized(
        ctx.worktreePath,
        pattern,
        opts ?? {},
        signal,
        processRunner,
        homeDir,
      );
    },
  };

  const rgTemplateBinding: ScriptHostBindingSpec = {
    type: 'async',
    handler: async (args, signal) => {
      const { strings, values } = parseTaggedTemplate(args, 'rg');
      // Combine raw template fragments and substitutions safely without any shell interpolation.
      let pattern = strings[0] ?? '';
      for (let i = 0; i < values.length; i += 1) {
        pattern += String(values[i] ?? '') + (strings[i + 1] ?? '');
      }
      const trimmed = pattern.trim();
      if (!trimmed) {
        throw new ScriptHostError(
          'invalid_arguments',
          'rg`...` requires a non-empty search pattern.',
        );
      }
      return runRipgrepParameterized(ctx.worktreePath, trimmed, {}, signal, processRunner, homeDir);
    },
    properties: {
      search: rgSearchBinding,
    },
  };

  const buildGitCmd = (gitArgs: readonly string[]): string[] => {
    if (process.platform === 'win32') {
      try {
        return [...toProcessArgv(resolveGit(ctx.worktreePath)), ...gitArgs];
      } catch {
        return ['git', ...gitArgs];
      }
    }
    return ['git', ...gitArgs];
  };

  const gitStatusBinding: ScriptHostBindingSpec = {
    type: 'async',
    handler: async (args, signal) => {
      if (args.length > 0) {
        throw new ScriptHostError('invalid_arguments', 'git.status() takes no arguments.');
      }
      const [command, ...cmdArgs] = buildGitCmd(['status', '--porcelain=v1', '-b']);
      const res = await runManagedProcess(processRunner, {
        command: command ?? 'git',
        args: cmdArgs,
        cwd: ctx.worktreePath,
        signal,
        timeoutMs: 15_000,
        label: 'script-git-status',
      });
      if (res.exitCode !== 0) {
        throw new ScriptHostError(
          'git_failed',
          maskSecretsWithPlaceholders(res.stderr || `git status exited with ${res.exitCode}`).text,
        );
      }
      return maskSecretsWithPlaceholders(res.stdout).text;
    },
  };

  const gitDiffBinding: ScriptHostBindingSpec = {
    type: 'async',
    handler: async (args, signal) => {
      const parsed = gitDiffArgsSchema.safeParse(args.length === 0 ? [undefined] : args);
      if (!parsed.success) {
        throw new ScriptHostError(
          'invalid_arguments',
          formatZodHint('git.diff', parsed.error.issues),
          ['Call git.diff({ statOnly?: boolean, path?: string })'],
        );
      }
      const [opts] = parsed.data;
      const gitArgs: string[] = ['diff', '--no-color'];
      if (opts?.statOnly) gitArgs.push('--stat');
      if (opts?.path) {
        const jailed = resolveJailedWorktreePath(ctx.worktreePath, opts.path, homeDir);
        gitArgs.push('--', relative(ctx.worktreePath, jailed));
      }
      const [command, ...cmdArgs] = buildGitCmd(gitArgs);
      const res = await runManagedProcess(processRunner, {
        command: command ?? 'git',
        args: cmdArgs,
        cwd: ctx.worktreePath,
        signal,
        timeoutMs: 15_000,
        label: 'script-git-diff',
      });
      if (res.exitCode !== 0) {
        throw new ScriptHostError(
          'git_failed',
          maskSecretsWithPlaceholders(res.stderr || `git diff exited with ${res.exitCode}`).text,
        );
      }
      return maskSecretsWithPlaceholders(res.stdout).text;
    },
  };

  const readJailedFile = (reqPath: string): string => {
    const jailedPath = resolveJailedWorktreePath(ctx.worktreePath, reqPath, homeDir);
    try {
      return readFileSync(jailedPath, 'utf8');
    } catch (err) {
      throw new ScriptHostError(
        'fs_read_failed',
        `Unable to read "${reqPath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const fsReadBinding: ScriptHostBindingSpec = {
    type: 'sync-thenable',
    handler: (args, signal) => {
      if (signal.aborted) throw createAbortError('fs.read aborted');
      const parsed = fsReadArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw new ScriptHostError(
          'invalid_arguments',
          formatZodHint('fs.read', parsed.error.issues),
          ['Call fs.read(path: string, opts?: { startLine?: number, endLine?: number })'],
        );
      }
      const [reqPath, opts] = parsed.data;
      assertLineOrder('fs.read', opts);
      const masked = maskFileText(readJailedFile(reqPath));
      const range = toLineRange(opts);
      return range ? sliceLineRange(masked, range) : masked;
    },
  };

  const fsReadDeltaBinding: ScriptHostBindingSpec = {
    type: 'sync-thenable',
    handler: (args, signal) => {
      if (signal.aborted) throw createAbortError('fs.readDelta aborted');
      const parsed = fsReadDeltaArgsSchema.safeParse(args);
      if (!parsed.success) {
        throw new ScriptHostError(
          'invalid_arguments',
          formatZodHint('fs.readDelta', parsed.error.issues),
          [
            'Call fs.readDelta(path: string, opts?: { startLine?: number, endLine?: number, forceFull?: boolean })',
          ],
        );
      }
      const [reqPath, opts] = parsed.data;
      assertLineOrder('fs.readDelta', opts);
      const content = readJailedFile(reqPath);
      const range = toLineRange(opts);
      if (!ctx.readDelta) {
        const masked = maskFileText(content);
        return range ? sliceLineRange(masked, range) : masked;
      }
      const read = ctx.readDelta.tracker.stageRead({
        threadId: ctx.threadId,
        filePath: reqPath,
        worktreeRoot: ctx.worktreePath,
        content,
        turnId: ctx.readDelta.turnNumber,
        ...(range ? { range } : {}),
        ...(opts?.forceFull ? { forceFull: true } : {}),
      });
      ctx.readDelta.onStaged(read);
      return read.text;
    },
  };

  return {
    sh: shBinding,
    shell: {
      run: shellRunBinding,
    },
    rg: rgTemplateBinding,
    git: {
      status: gitStatusBinding,
      diff: gitDiffBinding,
    },
    fs: {
      read: fsReadBinding,
      readDelta: fsReadDeltaBinding,
    },
  };
}
