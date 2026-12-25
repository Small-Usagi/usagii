import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve, win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  type EnvelopePillInput,
  INLINE_SHELL_MAX_UI_OUTPUT_BYTES,
  INLINE_SHELL_SPILL_TOKEN_THRESHOLD,
  type InlineShellChunkAgentEvent,
  type InlineShellCompletedAgentEvent,
  type InlineShellRun,
  type InlineShellStartedAgentEvent,
  type InlineShellTarget,
  serializeUserTurnEnvelope,
  type ToolPermissionRule,
  type UserTerminalRunEnvelopeInput,
} from '@usagii/shared';
import { TokenCounter } from '../context/tokenizer';
import type { EventStoreRouter } from '../db/event-store-router';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import { type ManagedChildHandle, ProcessRunner } from '../process/process-runner';
import { addProjectEnv } from '../process/project-env';
import { windowsPowerShellExe } from '../process/windows-cmd';
import { addHarnessCommands, wslCommandsFirst } from '../profiles/harness-accounts';
import { evaluatePermissionRules } from '../security/permission-rules';
import { DisplayBatchScheduler } from '../stream/scheduler';

/**
 * @primitive InlineShellArtifactStore
 * @invariants
 * - Ephemeral in-memory (or file-backed) `bun:sqlite` FTS5 store for inline shell outputs that
 *   exceed `INLINE_SHELL_SPILL_TOKEN_THRESHOLD` (2,500 tokens).
 * - Stores ONLY secret-masked, ANSI-stripped text so `search_artifact` never returns raw secrets.
 * - Supports BM25 FTS5 search scoped strictly to a single `artifactId`.
 * @consumers `InlineShellRunner`, `search_artifact` tool, future `PsychoscriptVm` `sh` binding
 */
export class InlineShellArtifactStore {
  private readonly db: Database;

  constructor(dbPath = ':memory:') {
    this.db = new Database(dbPath);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS shell_artifacts (
        artifact_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        command TEXT NOT NULL,
        cwd TEXT NOT NULL,
        exit_code INTEGER,
        token_count INTEGER NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    this.db.run(`
      CREATE VIRTUAL TABLE IF NOT EXISTS shell_artifacts_fts USING fts5(
        artifact_id UNINDEXED,
        line_no UNINDEXED,
        line_text
      );
    `);
  }

  store(input: {
    readonly artifactId?: string;
    readonly threadId: string;
    readonly runId: string;
    readonly command: string;
    readonly cwd: string;
    readonly exitCode: number | null;
    readonly tokenCount: number;
    readonly content: string;
    readonly createdAt?: number;
  }): string {
    const artifactId = input.artifactId ?? `shell_art_${randomUUID()}`;
    const createdAt = input.createdAt ?? Date.now();
    const lines = input.content.split(/\r?\n/);

    const insertMeta = this.db.query(
      `INSERT OR REPLACE INTO shell_artifacts
        (artifact_id, thread_id, run_id, command, cwd, exit_code, token_count, content, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    );
    const insertLine = this.db.query(
      `INSERT INTO shell_artifacts_fts (artifact_id, line_no, line_text) VALUES (?1, ?2, ?3)`,
    );

    const tx = this.db.transaction(() => {
      insertMeta.run(
        artifactId,
        input.threadId,
        input.runId,
        input.command,
        input.cwd,
        input.exitCode,
        input.tokenCount,
        input.content,
        createdAt,
      );
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? '';
        if (line.length === 0) continue;
        insertLine.run(artifactId, i + 1, line);
      }
    });
    tx();
    return artifactId;
  }

  get(artifactId: string): {
    readonly artifactId: string;
    readonly threadId: string;
    readonly runId: string;
    readonly command: string;
    readonly cwd: string;
    readonly exitCode: number | null;
    readonly tokenCount: number;
    readonly content: string;
    readonly createdAt: number;
  } | null {
    const row = this.db
      .query<
        {
          artifact_id: string;
          thread_id: string;
          run_id: string;
          command: string;
          cwd: string;
          exit_code: number | null;
          token_count: number;
          content: string;
          created_at: number;
        },
        [string]
      >('SELECT * FROM shell_artifacts WHERE artifact_id = ?1')
      .get(artifactId);
    if (!row) return null;
    return {
      artifactId: row.artifact_id,
      threadId: row.thread_id,
      runId: row.run_id,
      command: row.command,
      cwd: row.cwd,
      exitCode: row.exit_code,
      tokenCount: row.token_count,
      content: row.content,
      createdAt: row.created_at,
    };
  }

  searchArtifact(
    artifactId: string,
    query: string,
    limit = 20,
  ): ReadonlyArray<{ readonly lineNo: number; readonly text: string }> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    // Quote the query safely as an FTS5 phrase/token query to prevent FTS syntax errors.
    const safeQuery = `"${trimmed.replaceAll('"', '""')}"`;
    const rows = this.db
      .query<{ line_no: number; line_text: string }, [string, string, number]>(
        `SELECT line_no, line_text
         FROM shell_artifacts_fts
         WHERE artifact_id = ?1 AND shell_artifacts_fts MATCH ?2
         ORDER BY bm25(shell_artifacts_fts) ASC, line_no ASC
         LIMIT ?3`,
      )
      .all(artifactId, safeQuery, Math.max(1, Math.min(limit, 100)));
    return rows.map((r) => ({ lineNo: r.line_no, text: r.line_text }));
  }

  close(): void {
    this.db.close();
  }
}

/**
 * @primitive InlineShellRunner
 * @invariants
 * - Executes user-submitted or script-submitted shell commands directly via `ProcessRunner` with
 *   ZERO LLM calls, `stdin: 'ignore'` (no interactive TUI hangs), `<250 ms` process-tree abort,
 *   and native Windows vs. `wsl.exe -d <distro> --cd <path>` routing based on active `worktreePath`.
 * - Enforces declarative `allow` / `ask` / `deny` wildcard rules via `evaluatePermissionRules`
 *   before spawning (`deny` strictly wins; `ask` pauses with `status: 'pending_approval'`).
 *   `approved: true` only runs an `ask` command when it continues that paused run: same `runId`,
 *   thread, command and cwd. A caller-chosen `runId` that is live, finished, or another thread's
 *   is refused (throws), so records, prompt selection and Stop never cross runs.
 * - Decodes each stream with its own `StringDecoder`, captures at most `MAX_CAPTURE_BYTES`
 *   (8 MiB; past it the command is stopped and the run fails with `outputTruncated`), and strips
 *   ANSI / masks secrets on the joined text. Live chunks leave only on line breaks (never inside
 *   a line) and are masked with the stream's last ~1 KB of sent text as
 *   context, so a secret split across reads, or one whose label went out earlier, is masked.
 * - A spawn that throws still settles: a `failed` run is recorded and `inline_shell_completed`
 *   emitted. A relative `cwd` never overrides the tracked thread cwd. `abortInline` resolves
 *   `true` only once the process tree is confirmed gone.
 * - Native `cd` expands `~`, `$VAR` / `${VAR}` (PowerShell: `$env:VAR`, `$HOME`) from the child
 *   env and refuses `cd -`, `~user` and unset variables; in WSL the distro shell runs `cd … && pwd`
 *   and the thread cwd follows the reported path.
 * - Strips ANSI sequences via `Bun.stripANSI()`, masks secrets via `maskSecretsWithPlaceholders`,
 *   streams chunks over the 16 ms `DisplayBatchScheduler` (`inline_shell_chunk`), and persists
 *   exactly ONE final committed `inline_shell_run` event row to `EventStoreRouter` on completion
 *   (honoring `global.db` vs. active `profile.db` thread ownership).
 * - Spills outputs exceeding `INLINE_SHELL_SPILL_TOKEN_THRESHOLD` (2,500 tokens via `gpt-tokenizer`)
 *   into ephemeral FTS5 `InlineShellArtifactStore`, retaining a UI-safe `<= 256 KB` output view and
 *   building a compact head+tail+pointer `llmExcerpt` (lines cut to 2,000 chars, head and tail
 *   16 KB each) for prompt-cache-safe user-turn injection.
 * - Pending `includeInNextPrompt === true` runs serialize exclusively into `<user_terminal_run>`
 *   blocks in the user turn envelope (never mutating the frozen static system prompt prefix) and
 *   are marked `attachedToTurnId` upon consumption so they are never re-injected.
 * - Without an `EventStoreRouter` (the engine today), the final run goes to `persistRun`, which
 *   `main.ts` points at `DurableChatService.persistInlineShellRun` (a thread-level `inline_shell_run`
 *   row in the worker `event_log`).
 * @consumers `main.ts` (one runner per engine), `InlineShellService` (`shell:*` frames via
 *   `EnginePipeServer`), `DurableChatService` (`thread.send` reads `getPendingPromptRuns` and calls
 *   `markRunsAttached`), `HandoffCompiler.compileUserTurnWithTerminalRuns`,
 *   `packages/engine/test/inline-shell.test.ts`, `pipe-server-shell.integration.test.ts`.
 */

export type InlineShellAgentEvent =
  | InlineShellStartedAgentEvent
  | InlineShellChunkAgentEvent
  | InlineShellCompletedAgentEvent;

export interface InlineShellRunnerOptions {
  readonly processRunner?: ProcessRunner;
  readonly eventStoreRouter?: EventStoreRouter;
  readonly artifactStore?: InlineShellArtifactStore;
  readonly tokenCounter?: TokenCounter;
  readonly getPermissionRules?: (threadId: string) => readonly ToolPermissionRule[];
  readonly getWorktreePath?: (threadId: string) => string | null;
  readonly getWslDistro?: (threadId: string) => string | undefined;
  readonly getProfileEnv?: (threadId: string) => Readonly<Record<string, string>>;
  readonly onEvent?: (event: InlineShellAgentEvent) => void;
  /**
   * Durable sink for each finished (masked) run, called once per run after `recordFinalRun`.
   * A failure is logged and never fails the run. Used when no `EventStoreRouter` exists.
   */
  readonly persistRun?: (run: InlineShellRun) => void | Promise<void>;
  readonly batchIntervalMs?: number;
  readonly now?: () => number;
  readonly platform?: NodeJS.Platform;
  /** Default command timeout in ms (0 disables timeout). Defaults to 120_000 ms. */
  readonly defaultTimeoutMs?: number;
}

export interface RunInlineShellInput {
  readonly threadId: string;
  readonly command: string;
  readonly cwd?: string;
  readonly runId?: string;
  readonly approved?: boolean;
  readonly distro?: string;
  readonly timeoutMs?: number;
  /** Decision applied when no permission rule matches (`null` verdict). Scripts use `'ask'`. */
  readonly defaultDecision?: 'ask' | 'deny';
  /** Whether an `ask` verdict records a pending approval entry. Defaults to `true`. */
  readonly recordPendingApproval?: boolean;
}

/**
 * Credential-shaped variable names kept out of the child environment: `*_API_KEY`, `*_SECRET`,
 * `*_SECRET_ACCESS_KEY` (AWS), `*_TOKEN`, `*_PASSWORD` / `*_PASSWD` / `*_PASS`, `*_PRIVATE_KEY`,
 * `*_CREDENTIAL(S)` and `*_AUTH`, plus bare `API_KEY`, `TOKEN`, `PASSWORD` and the like.
 */
const SENSITIVE_ENV_KEY_RE =
  /(?:^|_)(?:API_?KEY|SECRET(?:_ACCESS)?(?:_KEY)?|ACCESS_KEY|(?:SESSION_|AUTH_|REFRESH_|ACCESS_)?TOKEN|PASSWORD|PASSWD|PASS|PRIVATE_KEY|CREDENTIALS?|AUTH)$/i;

/** Capture budget per run: bounds engine memory and the post-run strip / mask / tokenize pass. */
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
const PRIVATE_KEY_BEGIN_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PRIVATE_KEY_END_RE = /-----END [A-Z ]*PRIVATE KEY-----/;
/**
 * A line that could be part of a PEM body. Matches the body lines `maskSecretsWithPlaceholders`
 * redacts before an orphaned END line (any length, so a short last line counts too).
 */
const PRIVATE_KEY_BODY_LINE_RE = /^[A-Za-z0-9+/=]+[ \t]*\r?\n?$/;
/** Held possible key-body lines are released once they exceed this; no PEM key is this large. */
const LIVE_HELD_BODY_MAX_CHARS = 64 * 1024;
/** Already-sent text kept per stream as masking context for the next live chunk. */
const LIVE_CONTEXT_CHARS = 1024;
/** Each kept head / tail line of a spill excerpt is cut to this many characters. */
const EXCERPT_LINE_MAX_CHARS = 2000;
/** UTF-8 budget for the excerpt's head and for its tail (pointer and exit line come on top). */
const EXCERPT_SIDE_MAX_BYTES = 16 * 1024;

const WSL_UNC_RE = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(?:\\(.*))?$/i;

function stripAnsiFallback(text: string): string {
  if (!text.includes('\x1b')) return text;
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text.charCodeAt(i) === 0x1b) {
      const next = text.charCodeAt(i + 1);
      if (next === 0x5b) {
        // CSI sequence: ESC [ ... final byte 0x40..0x7E
        i += 2;
        while (i < n) {
          const c = text.charCodeAt(i);
          i += 1;
          if (c >= 0x40 && c <= 0x7e) break;
        }
        continue;
      }
      if (next === 0x5d) {
        // OSC sequence: ESC ] ... (BEL or ST)
        i += 2;
        while (i < n) {
          const c = text.charCodeAt(i);
          if (c === 0x07) {
            i += 1;
            break;
          }
          if (c === 0x1b && text.charCodeAt(i + 1) === 0x5c) {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
    }
    out += text[i] ?? '';
    i += 1;
  }
  return out;
}

function stripAnsi(text: string): string {
  const bunStrip = (Bun as { readonly stripANSI?: (input: string) => string }).stripANSI;
  return typeof bunStrip === 'function' ? bunStrip(text) : stripAnsiFallback(text);
}

function isWslPath(cwd: string, distro?: string): boolean {
  return Boolean(distro) || WSL_UNC_RE.test(cwd);
}

function buildSanitizedEnv(
  baseEnv: NodeJS.ProcessEnv,
  profileEnv: Readonly<Record<string, string>> | undefined,
  cwd: string,
  distro?: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEY_RE.test(key)) continue;
    env[key] = value;
  }
  env.TERM = 'dumb';
  env.NO_COLOR = '1';
  addProjectEnv(env, profileEnv, cwd, distro);
  if (!isWslPath(cwd, distro)) addHarnessCommands(env);
  return env;
}

function resolveShellInvocation(
  command: string,
  cwd: string,
  platform: NodeJS.Platform,
  distro?: string,
): {
  readonly executable: string;
  readonly args: readonly string[];
  readonly shellTarget: InlineShellTarget;
} {
  if (isWslPath(cwd, distro)) {
    return {
      executable: 'sh',
      args: ['-lc', `${wslCommandsFirst()}${command}`],
      shellTarget: 'wsl2',
    };
  }
  if (platform === 'win32') {
    return {
      executable: windowsPowerShellExe(),
      args: ['-NoProfile', '-NonInteractive', '-Command', command],
      shellTarget: 'powershell',
    };
  }
  return {
    executable: 'bash',
    args: ['-lc', command],
    shellTarget: 'bash',
  };
}

/**
 * Matches a pure `cd` command (not compound with `&&`, `||`, `;`, `|`, `&`, or newlines).
 * Returns the raw target argument (empty string for bare `cd`), or `null` if not a simple `cd`.
 */
function parseSimpleCdCommand(command: string): string | null {
  const trimmed = command.trim();
  if (/[;&|\r\n`]|(?:\$\()/.test(trimmed)) return null;
  if (trimmed === 'cd') return '';
  const match = /^cd\s+(.+)$/.exec(trimmed);
  if (!match) return null;
  let target = (match[1] ?? '').trim();
  if (
    (target.startsWith('"') && target.endsWith('"')) ||
    (target.startsWith("'") && target.endsWith("'"))
  ) {
    target = target.slice(1, -1);
  }
  return target;
}

/**
 * Expands a native `cd` target the way the shell would for the common forms: a leading `~`,
 * and `$VAR` / `${VAR}` (bash) or `$env:VAR` / `${env:VAR}` / `$HOME` (PowerShell) from `env`.
 * Forms the runner cannot reproduce (`cd -`, `~user`, unset or shell-local variables) return an
 * error rather than resolving the text literally.
 */
function expandCdTarget(
  target: string,
  env: Readonly<Record<string, string>>,
  shellTarget: InlineShellTarget,
): { readonly path: string } | { readonly error: string } {
  // The child's home, as the shell would see it (a profile can set its own HOME).
  const home =
    (shellTarget === 'powershell' ? (env.USERPROFILE ?? env.HOME) : env.HOME) || homedir();
  if (target === '' || target === '~') return { path: home };
  if (target === '-') {
    return { error: 'cd: `cd -` (previous directory) is not supported in the inline shell' };
  }
  if (/^~[^/\\]/.test(target)) {
    return { error: `cd: \`~user\` home directories are not supported: ${target}` };
  }
  const lookup = (name: string): string | undefined => {
    if (env[name] !== undefined) return env[name];
    if (shellTarget !== 'powershell') return undefined;
    // Windows env names are case-insensitive.
    const upper = name.toUpperCase();
    for (const [key, value] of Object.entries(env)) {
      if (key.toUpperCase() === upper) return value;
    }
    return undefined;
  };
  const missing: string[] = [];
  const pattern =
    shellTarget === 'powershell'
      ? /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}|\$env:([A-Za-z_][A-Za-z0-9_]*)|\$(HOME)\b/gi
      : /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
  let expanded = target.replace(pattern, (match, a?: string, b?: string, c?: string) => {
    const name = a ?? b ?? c ?? '';
    const value = name.toUpperCase() === 'HOME' && c !== undefined ? home : lookup(name);
    if (value === undefined) {
      missing.push(match);
      return match;
    }
    return value;
  });
  if (missing.length > 0) {
    return { error: `cd: cannot expand ${missing[0] ?? ''} in the inline shell` };
  }
  if (expanded.includes('$')) return { error: `cd: unsupported expansion: ${target}` };
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = resolve(home, expanded.slice(2));
  }
  return { path: expanded };
}

/** Maps a WSL Linux path back under the `\\wsl$\<distro>` UNC root a worktree was opened from. */
function linuxPathUnderUncRoot(uncCwd: string, linuxPath: string): string | null {
  const match = WSL_UNC_RE.exec(uncCwd);
  const distro = match?.[1];
  if (!match || !distro) return null;
  const root = uncCwd.slice(0, uncCwd.indexOf(distro) + distro.length);
  const rest = linuxPath.replace(/^\/+/, '').replaceAll('/', '\\');
  return rest ? `${root}\\${rest}` : root;
}

function isAbsoluteCwd(cwd: string): boolean {
  return isAbsolute(cwd) || win32.isAbsolute(cwd);
}

/** Keeps the last `maxBytes` UTF-8 bytes of `text` without splitting a code point. */
function keepUtf8Tail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

function truncateToUtf8Bytes(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return { text, truncated: false };
  const buf = Buffer.from(text, 'utf8');
  let end = maxBytes;
  // Back off UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte code point.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

function buildSpilledLlmExcerpt(input: {
  readonly maskedOutput: string;
  readonly tokenCount: number;
  readonly artifactId: string;
  readonly exitCode: number | null;
}): string {
  const lines = input.maskedOutput.split(/\r?\n/);
  const headCount = Math.min(25, Math.floor(lines.length / 2));
  const tailCount = Math.min(25, lines.length - headCount);
  const clip = (line: string): string =>
    line.length > EXCERPT_LINE_MAX_CHARS
      ? `${line.slice(0, EXCERPT_LINE_MAX_CHARS)}… [line truncated]`
      : line;
  // Bounded on both axes so one huge minified line cannot outgrow `llmExcerpt`'s schema cap.
  const head = truncateToUtf8Bytes(
    lines.slice(0, headCount).map(clip).join('\n'),
    EXCERPT_SIDE_MAX_BYTES,
  ).text;
  const tail =
    tailCount > 0
      ? keepUtf8Tail(
          lines
            .slice(lines.length - tailCount)
            .map(clip)
            .join('\n'),
          EXCERPT_SIDE_MAX_BYTES,
        )
      : '';
  const omittedLines = Math.max(0, lines.length - headCount - tailCount);
  const pointer =
    `... [output spilled: ${omittedLines} lines omitted (${input.tokenCount} tokens total). ` +
    `Full masked output stored in artifact "${input.artifactId}". ` +
    `Use search_artifact(artifactId="${input.artifactId}", query="...") to inspect.] ...`;
  const parts = [head, pointer, tail, `[exit_code=${input.exitCode ?? 'null'}]`].filter(
    (p) => p.length > 0,
  );
  return parts.join('\n');
}

interface ActiveInlineRun {
  readonly runId: string;
  readonly threadId: string;
  readonly handle: ManagedChildHandle;
  aborted: boolean;
}

export class InlineShellRunner {
  private readonly processRunner: ProcessRunner;
  private readonly eventStoreRouter?: EventStoreRouter;
  private readonly artifactStore: InlineShellArtifactStore;
  private readonly ownsArtifactStore: boolean;
  private readonly tokenCounter: TokenCounter;
  private readonly getPermissionRules: (threadId: string) => readonly ToolPermissionRule[];
  private readonly getWorktreePath: (threadId: string) => string | null;
  private readonly getWslDistro: (threadId: string) => string | undefined;
  private readonly getProfileEnv?: (threadId: string) => Readonly<Record<string, string>>;
  private readonly onEvent?: (event: InlineShellAgentEvent) => void;
  private readonly persistRun?: (run: InlineShellRun) => void | Promise<void>;
  private readonly batchIntervalMs: number;
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private readonly defaultTimeoutMs: number;

  private readonly threadCwds = new Map<string, string>();
  private readonly runsById = new Map<string, InlineShellRun>();
  private readonly runOrderByThread = new Map<string, string[]>();
  private readonly activeRuns = new Map<string, ActiveInlineRun>();
  /** `ask` verdicts awaiting approval, bound to the exact thread, command and cwd shown. */
  private readonly pendingApprovals = new Map<
    string,
    { readonly threadId: string; readonly command: string; readonly cwd: string }
  >();

  constructor(options: InlineShellRunnerOptions = {}) {
    this.processRunner = options.processRunner ?? new ProcessRunner();
    this.eventStoreRouter = options.eventStoreRouter;
    this.ownsArtifactStore = !options.artifactStore;
    this.artifactStore = options.artifactStore ?? new InlineShellArtifactStore();
    this.tokenCounter = options.tokenCounter ?? new TokenCounter();
    this.getPermissionRules = options.getPermissionRules ?? (() => []);
    this.getWorktreePath = options.getWorktreePath ?? (() => process.cwd());
    this.getWslDistro = options.getWslDistro ?? (() => undefined);
    this.getProfileEnv = options.getProfileEnv;
    this.onEvent = options.onEvent;
    this.persistRun = options.persistRun;
    this.batchIntervalMs = options.batchIntervalMs ?? 16;
    this.now = options.now ?? Date.now;
    this.platform = options.platform ?? process.platform;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;
  }

  /** Returns the current working directory for `threadId` (falling back to the thread's worktree). */
  getThreadCwd(threadId: string): string {
    return this.threadCwds.get(threadId) ?? this.getWorktreePath(threadId) ?? process.cwd();
  }

  /** Explicitly sets the inline shell working directory for `threadId`. */
  setThreadCwd(threadId: string, cwd: string): void {
    this.threadCwds.set(threadId, cwd);
  }

  /** Returns the ephemeral FTS5 artifact store for `search_artifact` lookups. */
  getArtifactStore(): InlineShellArtifactStore {
    return this.artifactStore;
  }

  /** Searches a spilled inline shell artifact by `artifactId` using SQLite FTS5. */
  searchArtifact(
    artifactId: string,
    query: string,
    limit = 20,
  ): ReadonlyArray<{ readonly lineNo: number; readonly text: string }> {
    return this.artifactStore.searchArtifact(artifactId, query, limit);
  }

  /** Retrieves a recorded run by `runId`. */
  getRun(runId: string): InlineShellRun | null {
    return this.runsById.get(runId) ?? null;
  }

  /** Lists all recorded inline shell runs for `threadId` in chronological order. */
  listRuns(threadId: string): InlineShellRun[] {
    const ids = this.runOrderByThread.get(threadId) ?? [];
    const out: InlineShellRun[] = [];
    for (const id of ids) {
      const run = this.runsById.get(id);
      if (run) out.push(run);
    }
    return out;
  }

  /** Lists runs for `threadId` that are currently queued for injection into the next user prompt. */
  getPendingPromptRuns(threadId: string): InlineShellRun[] {
    return this.listRuns(threadId).filter(
      (run) =>
        run.includeInNextPrompt &&
        run.attachedToTurnId === null &&
        run.status !== 'pending_approval' &&
        run.status !== 'denied' &&
        run.status !== 'running',
    );
  }

  /** Toggles `includeInNextPrompt` for a recorded run (supports `shell:setIncludeInPrompt`). */
  setIncludeInPrompt(threadId: string, runId: string, includeInNextPrompt: boolean): boolean {
    const existing = this.runsById.get(runId);
    if (!existing || existing.threadId !== threadId) return false;
    if (existing.attachedToTurnId !== null) return false;
    this.runsById.set(runId, {
      ...existing,
      includeInNextPrompt,
    });
    return true;
  }

  /**
   * Consumes all pending `includeInNextPrompt === true` runs for `threadId`, marking them with
   * `attachedToTurnId = turnId` so they are never re-injected on subsequent turns.
   */
  consumePendingPromptRuns(
    threadId: string,
    turnId: string,
  ): {
    readonly runs: readonly InlineShellRun[];
    readonly envelopeInputs: readonly UserTerminalRunEnvelopeInput[];
  } {
    const pending = this.getPendingPromptRuns(threadId);
    const consumed: InlineShellRun[] = [];
    const envelopeInputs: UserTerminalRunEnvelopeInput[] = [];

    for (const run of pending) {
      const updated: InlineShellRun = {
        ...run,
        attachedToTurnId: turnId,
      };
      this.runsById.set(run.runId, updated);
      consumed.push(updated);
      envelopeInputs.push({
        command: updated.command,
        cwd: updated.cwd,
        exitCode: updated.exitCode,
        output: updated.output,
        ...(updated.llmExcerpt !== undefined ? { llmExcerpt: updated.llmExcerpt } : {}),
        ...(updated.spilledArtifactId ? { spilledArtifactId: updated.spilledArtifactId } : {}),
      });
    }

    return { runs: consumed, envelopeInputs };
  }

  /**
   * Marks exactly `runIds` (runs a caller already serialized into a started turn) as attached to
   * `turnId`, so a run that finished in between is not consumed without being sent. Unknown, foreign
   * or already-attached runs are skipped.
   */
  markRunsAttached(threadId: string, runIds: readonly string[], turnId: string): void {
    for (const runId of runIds) {
      const existing = this.runsById.get(runId);
      if (!existing || existing.threadId !== threadId || existing.attachedToTurnId !== null)
        continue;
      this.runsById.set(runId, { ...existing, attachedToTurnId: turnId });
    }
  }

  /**
   * Prompt-cache-safe user turn envelope builder: serializes all pending `includeInNextPrompt`
   * runs into `<user_terminal_run>` blocks inside the USER turn envelope (never mutating the
   * static system prompt prefix) and marks them consumed by `turnId`.
   */
  compileUserTurnEnvelope(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly prompt: string;
    readonly pills?: readonly EnvelopePillInput[];
  }): {
    readonly text: string;
    readonly attachedRuns: readonly InlineShellRun[];
  } {
    const { runs, envelopeInputs } = this.consumePendingPromptRuns(input.threadId, input.turnId);
    const text = serializeUserTurnEnvelope({
      prompt: input.prompt,
      pills: input.pills ?? [],
      terminalRuns: envelopeInputs,
    });
    return { text, attachedRuns: runs };
  }

  /**
   * Aborts a currently running inline shell command within the `<250 ms` process-tree abort SLA.
   * Resolves `true` only when the process tree is confirmed gone; `false` when no such run is
   * active for `threadId`, or a survivor outlived the kill.
   */
  async abortInline(threadId: string, runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active || active.threadId !== threadId) return false;
    active.aborted = true;
    const { exited } = await active.handle.requestStop();
    return exited;
  }

  /** Resolves the shell target (`powershell` / `wsl` / `bash` / `sh`) that will run a command for `threadId`. */
  getShellTarget(threadId: string, cwd?: string, distro?: string): InlineShellTarget {
    const effectiveCwd = cwd && isAbsoluteCwd(cwd) ? cwd : this.getThreadCwd(threadId);
    const effectiveDistro = distro ?? this.getWslDistro(threadId);
    return resolveShellInvocation('', effectiveCwd, this.platform, effectiveDistro).shellTarget;
  }

  /**
   * Executes a shell command directly via `ProcessRunner` with 0 LLM calls, resolving once the
   * command completes. Shared entry point for `PsychoscriptVm` `sh` binding, `/macro:<name>`,
   * and `AutoVerify`.
   */
  async runInline(input: RunInlineShellInput): Promise<InlineShellRun> {
    return this.startInline(input).completion;
  }

  /**
   * Starts an inline shell command and returns immediately after validation/spawn with the
   * initial `InlineShellRun` (`running`, `pending_approval`, `denied`, or a synchronous `cd` /
   * spawn-error result) plus a `completion` promise that settles with the final record.
   * Used by `InlineShellService` so `shell:runInline` never blocks the engine request pipe.
   */
  startInline(input: RunInlineShellInput): {
    readonly initial: InlineShellRun;
    readonly completion: Promise<InlineShellRun>;
  } {
    const runId = input.runId ?? `sh_${randomUUID()}`;
    // A caller-chosen id must not collide with another thread's run or a live one: records,
    // prompt selection and Stop are all keyed by it. Reuse is only the approval continuation of
    // this thread's own `pending_approval` run.
    if (input.runId !== undefined) {
      if (this.activeRuns.has(runId)) {
        throw new Error(`Inline shell run "${runId}" is already running.`);
      }
      const existing = this.runsById.get(runId);
      if (
        existing &&
        (existing.threadId !== input.threadId || existing.status !== 'pending_approval')
      ) {
        throw new Error(`Inline shell run id "${runId}" is already in use.`);
      }
    }
    const command = input.command.trim();
    const maskedCommandResult = maskSecretsWithPlaceholders(command);
    const maskedCommand = maskedCommandResult.text;
    // A relative cwd (e.g. the composer's `.` placeholder) never overrides the tracked one.
    const cwd =
      input.cwd && isAbsoluteCwd(input.cwd) ? input.cwd : this.getThreadCwd(input.threadId);
    // The real cwd stays internal (spawning, thread tracking); every recorded, emitted or
    // prompt-bound copy is masked like the output, since a path can look like a secret.
    const shownCwd = maskSecretsWithPlaceholders(cwd).text;
    const distro = input.distro ?? this.getWslDistro(input.threadId);
    const startedAt = this.now();
    const invocation = resolveShellInvocation(command, cwd, this.platform, distro);

    // 1. Declarative allow / ask / deny wildcard rule evaluation (deny strictly wins).
    const rules = this.getPermissionRules(input.threadId);
    const verdict = evaluatePermissionRules(rules, {
      toolName: 'Bash',
      argument: command,
      worktreeRoot: cwd,
    });
    const effectiveDecision = verdict.decision ?? input.defaultDecision ?? null;

    if (effectiveDecision === 'deny') {
      const completedAt = this.now();
      const deniedRun: InlineShellRun = {
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd: shownCwd,
        shellTarget: invocation.shellTarget,
        status: 'denied',
        exitCode: null,
        output: '',
        outputTruncated: false,
        spilledArtifactId: null,
        tokenCount: 0,
        maskedSecretCount: maskedCommandResult.findings.length,
        includeInNextPrompt: false,
        attachedToTurnId: null,
        durationMs: Math.max(0, completedAt - startedAt),
        startedAt,
        completedAt,
        ruleDecision: 'deny',
        ...(verdict.rule?.matcher ? { ruleMatcher: verdict.rule.matcher } : {}),
        errorMessage: `Blocked by permission rule${verdict.rule ? ` (${verdict.rule.matcher})` : ''}.`,
      };
      this.recordFinalRun(deniedRun);
      this.emitCompleted(deniedRun);
      return { initial: deniedRun, completion: Promise.resolve(deniedRun) };
    }

    // `approved` only counts for the run the user was shown: same id, thread, command and cwd.
    const pendingApproval = this.pendingApprovals.get(runId);
    const approvalMatches =
      input.approved === true &&
      pendingApproval !== undefined &&
      pendingApproval.threadId === input.threadId &&
      pendingApproval.command === command &&
      pendingApproval.cwd === cwd;
    if (effectiveDecision === 'ask' && !approvalMatches) {
      if (input.recordPendingApproval !== false) {
        this.pendingApprovals.set(runId, { threadId: input.threadId, command, cwd });
      }
      const pausedRun: InlineShellRun = {
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd: shownCwd,
        shellTarget: invocation.shellTarget,
        status: 'pending_approval',
        exitCode: null,
        output: '',
        outputTruncated: false,
        spilledArtifactId: null,
        tokenCount: 0,
        maskedSecretCount: maskedCommandResult.findings.length,
        includeInNextPrompt: false,
        attachedToTurnId: null,
        durationMs: 0,
        startedAt,
        completedAt: null,
        ruleDecision: 'ask',
        ...(verdict.rule?.matcher ? { ruleMatcher: verdict.rule.matcher } : {}),
      };
      this.recordInMemoryRun(pausedRun);
      return { initial: pausedRun, completion: Promise.resolve(pausedRun) };
    }
    this.pendingApprovals.delete(runId);

    const env = buildSanitizedEnv(process.env, this.getProfileEnv?.(input.threadId), cwd, distro);

    // 2. Simple `cd <path>` per-thread working directory continuity.
    const cdTarget = parseSimpleCdCommand(command);
    const wsl = isWslPath(cwd, distro);
    if (cdTarget !== null && !wsl) {
      const cdRun = this.handleSimpleCd({
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd,
        cdTarget,
        env,
        shellTarget: invocation.shellTarget,
        startedAt,
        ruleDecision: verdict.decision ?? undefined,
        ruleMatcher: verdict.rule?.matcher,
      });
      return { initial: cdRun, completion: Promise.resolve(cdRun) };
    }

    // 3. Emit started event and execute via ProcessRunner with stdin: 'ignore'.
    this.onEvent?.({
      v: 1,
      kind: 'inline_shell_started',
      threadId: input.threadId,
      runId,
      command: maskedCommand,
      cwd: shownCwd,
      shellTarget: invocation.shellTarget,
      startedAt,
      includeInNextPrompt: true,
    });

    // In WSL the distro's own shell resolves `cd` (its $HOME, variables, symlinks); a trailing
    // `pwd` reports where it landed so the thread cwd follows it.
    const wslCdProbe = cdTarget !== null && wsl;
    const spawnArgs = wslCdProbe
      ? resolveShellInvocation(`${command} && pwd`, cwd, this.platform, distro).args
      : invocation.args;

    let handle: ManagedChildHandle;
    try {
      handle = this.processRunner.spawnManaged({
        worktreeRoot: cwd,
        command: invocation.executable,
        args: spawnArgs,
        env,
        distro,
        label: `inline-shell:${runId}`,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: this.platform !== 'win32',
      });
    } catch (err) {
      // Every started run settles: a spawn that throws still records and emits a failed run.
      const completedAt = this.now();
      const message = err instanceof Error ? err.message : String(err);
      const failedRun: InlineShellRun = {
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd: shownCwd,
        shellTarget: invocation.shellTarget,
        status: 'failed',
        exitCode: null,
        output: '',
        outputTruncated: false,
        spilledArtifactId: null,
        tokenCount: 0,
        maskedSecretCount: maskedCommandResult.findings.length,
        includeInNextPrompt: false,
        attachedToTurnId: null,
        durationMs: Math.max(0, completedAt - startedAt),
        startedAt,
        completedAt,
        ...(verdict.decision ? { ruleDecision: verdict.decision } : {}),
        ...(verdict.rule?.matcher ? { ruleMatcher: verdict.rule.matcher } : {}),
        errorMessage: `Failed to start command: ${maskSecretsWithPlaceholders(message).text}`.slice(
          0,
          1000,
        ),
      };
      this.recordFinalRun(failedRun);
      this.emitCompleted(failedRun);
      return { initial: failedRun, completion: Promise.resolve(failedRun) };
    }

    const active: ActiveInlineRun = {
      runId,
      threadId: input.threadId,
      handle,
      aborted: false,
    };
    this.activeRuns.set(runId, active);

    const runningRun: InlineShellRun = {
      runId,
      threadId: input.threadId,
      command: maskedCommand,
      cwd: shownCwd,
      shellTarget: invocation.shellTarget,
      status: 'running',
      exitCode: null,
      output: '',
      outputTruncated: false,
      spilledArtifactId: null,
      tokenCount: 0,
      maskedSecretCount: maskedCommandResult.findings.length,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      durationMs: 0,
      startedAt,
      completedAt: null,
      ...(verdict.decision ? { ruleDecision: verdict.decision } : {}),
      ...(verdict.rule?.matcher ? { ruleMatcher: verdict.rule.matcher } : {}),
    };
    this.recordInMemoryRun(runningRun);

    const completion = (async (): Promise<InlineShellRun> => {
      let chunkSeq = 0;
      const rawChunks: string[] = [];
      let capturedBytes = 0;
      let captureTruncated = false;

      const batcher = new DisplayBatchScheduler({
        intervalMs: this.batchIntervalMs,
        maxQueueBytes: INLINE_SHELL_MAX_UI_OUTPUT_BYTES,
        onBatch: (batch) => {
          for (const delta of batch.deltas) {
            const stream: 'stdout' | 'stderr' = delta.streamId.endsWith(':stderr')
              ? 'stderr'
              : 'stdout';
            const text = delta.text;
            if (!text) continue;
            // Emit in <= 16 KB slices to honor InlineShellChunkAgentEventSchema bounds.
            for (let offset = 0; offset < text.length; offset += 16_000) {
              this.onEvent?.({
                v: 1,
                kind: 'inline_shell_chunk',
                threadId: input.threadId,
                runId,
                seq: chunkSeq++,
                stream,
                chunk: text.slice(offset, offset + 16_000),
              });
            }
          }
        },
      });

      // One decoder per stream, so a code point split across reads decodes whole. The capture keeps
      // decoded, unstripped text; ANSI stripping and masking run on the joined text at the end.
      const decoders = {
        stdout: new StringDecoder('utf8'),
        stderr: new StringDecoder('utf8'),
      };
      const livePending = { stdout: '', stderr: '' };
      // The tail of what each stream already sent, so a value whose label went out earlier
      // (`Bearer` on the line before, `password: ` before a force-cut) is still masked.
      const liveContext = { stdout: '', stderr: '' };

      const capture = (text: string): void => {
        if (captureTruncated || !text) return;
        const bytes = Buffer.byteLength(text, 'utf8');
        if (capturedBytes + bytes <= MAX_CAPTURE_BYTES) {
          rawChunks.push(text);
          capturedBytes += bytes;
          return;
        }
        const room = MAX_CAPTURE_BYTES - capturedBytes;
        if (room > 0) rawChunks.push(truncateToUtf8Bytes(text, room).text);
        capturedBytes = MAX_CAPTURE_BYTES;
        captureTruncated = true;
        // Nothing more can be kept, so the command is stopped instead of running to its timeout.
        void handle.requestStop();
      };

      const liveInPrivateKey = { stdout: false, stderr: false };
      // Base64 lines seen outside a BEGIN…END block are held back: if an END line follows (a key
      // tail printed without its BEGIN, e.g. `tail` of a key file), they were key body and never
      // stream; any other line releases them as ordinary output.
      const liveHeldBody = { stdout: '', stderr: '' };

      // Masks `clean` as the whole stream would: with the stream's already-sent context in front,
      // dropping the context's own (already sent) masked form. If the context's masking changed
      // once the new text joined it, a secret spans the boundary, so the new text is redacted.
      const maskWithContext = (stream: 'stdout' | 'stderr', clean: string): string => {
        const context = liveContext[stream];
        const maskedContext = maskSecretsWithPlaceholders(context).text;
        const maskedJoined = maskSecretsWithPlaceholders(context + clean).text;
        const out = maskedJoined.startsWith(maskedContext)
          ? maskedJoined.slice(maskedContext.length)
          : clean.replace(/[^\r\n]+/g, '[REDACTED]');
        const combined = context + clean;
        let start = Math.max(0, combined.length - LIVE_CONTEXT_CHARS);
        if (start > 0) {
          // Begin the kept context on a token boundary so it never starts mid-secret.
          const ws = combined.slice(start).search(/\s/);
          start = ws >= 0 ? start + ws + 1 : start;
        }
        liveContext[stream] = combined.slice(start);
        return out;
      };

      const emitLive = (stream: 'stdout' | 'stderr', text: string, final: boolean): void => {
        const clean = stripAnsi(text);
        let out = '';
        let plain = '';
        const flushPlain = (): void => {
          if (plain) out += maskWithContext(stream, plain);
          plain = '';
        };
        const releaseHeld = (): void => {
          plain += liveHeldBody[stream];
          liveHeldBody[stream] = '';
        };
        // A private-key block can outrun any context window, so it is tracked explicitly: from its
        // BEGIN line through its END line nothing of it streams live but one marker line.
        for (const line of clean ? clean.split(/(?<=\n)/) : []) {
          if (liveInPrivateKey[stream]) {
            if (PRIVATE_KEY_END_RE.test(line)) {
              liveInPrivateKey[stream] = false;
              liveContext[stream] = '';
            }
            continue;
          }
          const begin = PRIVATE_KEY_BEGIN_RE.exec(line);
          if (begin) {
            releaseHeld();
            plain += line.slice(0, begin.index);
            flushPlain();
            out += '[REDACTED PRIVATE KEY]\n';
            liveInPrivateKey[stream] = !PRIVATE_KEY_END_RE.test(line.slice(begin.index));
            liveContext[stream] = '';
            continue;
          }
          const end = PRIVATE_KEY_END_RE.exec(line);
          if (end) {
            // A key tail without its BEGIN: the held body lines and the END line never stream.
            const before = line.slice(0, end.index);
            liveHeldBody[stream] = '';
            if (before && !PRIVATE_KEY_BODY_LINE_RE.test(before)) plain += before;
            flushPlain();
            out += '[REDACTED PRIVATE KEY]\n';
            liveContext[stream] = '';
            continue;
          }
          if (PRIVATE_KEY_BODY_LINE_RE.test(line)) {
            liveHeldBody[stream] += line;
            if (liveHeldBody[stream].length > LIVE_HELD_BODY_MAX_CHARS) releaseHeld();
            continue;
          }
          releaseHeld();
          plain += line;
        }
        if (final) releaseHeld();
        flushPlain();
        if (out) batcher.push(`${runId}:${stream}`, out);
      };

      // Live chunks leave on line boundaries, so the masker (and the ANSI stripper) see a secret or
      // an escape sequence whole even when the process wrote it across several reads.
      const pushLive = (stream: 'stdout' | 'stderr', text: string, final: boolean): void => {
        let pending = livePending[stream] + text;
        if (final) {
          livePending[stream] = '';
          emitLive(stream, pending, true);
          return;
        }
        // Only line breaks (`\n`, or the `\r` progress bars redraw with) release live text: any cut
        // inside a line can separate a value (a long or quoted `password=…`) from its label. A line
        // without a break waits for one or for close; the capture cap still bounds it.
        const cut = Math.max(pending.lastIndexOf('\n'), pending.lastIndexOf('\r')) + 1;
        if (cut > 0) {
          emitLive(stream, pending.slice(0, cut), false);
          pending = pending.slice(cut);
        }
        livePending[stream] = pending;
      };

      // The WSL `cd` probe reads its `pwd` from stdout alone, so stderr noise cannot displace it.
      let probeStdout = '';
      const pushStreamData = (stream: 'stdout' | 'stderr', buf: Buffer | string): void => {
        const decoded = typeof buf === 'string' ? buf : decoders[stream].write(buf);
        if (!decoded) return;
        if (wslCdProbe && stream === 'stdout' && probeStdout.length < 65_536)
          probeStdout += decoded;
        capture(decoded);
        // The WSL `cd` probe's stdout is only the internal `pwd`; it is reported as the run's
        // output once, not streamed.
        if (!(wslCdProbe && stream === 'stdout')) pushLive(stream, decoded, false);
      };

      handle.process.stdout?.on('data', (data: Buffer | string) => pushStreamData('stdout', data));
      handle.process.stderr?.on('data', (data: Buffer | string) => pushStreamData('stderr', data));

      const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;
      let timedOut = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          active.aborted = true;
          void handle.requestStop();
        }, timeoutMs);
      }

      let exitCode: number | null = null;
      let spawnError: string | undefined;

      await new Promise<void>((resolveDone) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolveDone();
        };
        handle.process.once('error', (err) => {
          spawnError = err.message;
          finish();
        });
        handle.process.once('close', (code) => {
          exitCode = typeof code === 'number' ? code : null;
          finish();
        });
      });

      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (this.activeRuns.get(runId) === active) this.activeRuns.delete(runId);
      for (const stream of ['stdout', 'stderr'] as const) {
        const tail = decoders[stream].end();
        if (wslCdProbe && stream === 'stdout') probeStdout += tail;
        capture(tail);
        if (!(wslCdProbe && stream === 'stdout')) pushLive(stream, tail, true);
      }
      batcher.flush();
      batcher.stop();

      const completedAt = this.now();
      const durationMs = Math.max(0, completedAt - startedAt);

      // 4. Final full-buffer ANSI strip + secret masking (catches secrets split across chunks).
      const fullStripped = stripAnsi(rawChunks.join(''));
      const maskedResult = maskSecretsWithPlaceholders(fullStripped);
      const maskedFull = maskedResult.text;
      const maskedSecretCount = maskedResult.findings.length;

      // 5. Token counting & >2,500-token FTS5 spill protection.
      const tokenCount = this.tokenCounter.countTokens(maskedFull);
      let spilledArtifactId: string | null = null;
      let llmExcerpt: string | undefined;

      if (tokenCount > INLINE_SHELL_SPILL_TOKEN_THRESHOLD) {
        spilledArtifactId = this.artifactStore.store({
          threadId: input.threadId,
          runId,
          command: maskedCommand,
          cwd: shownCwd,
          exitCode,
          tokenCount,
          content: maskedFull,
          createdAt: completedAt,
        });
        llmExcerpt = buildSpilledLlmExcerpt({
          maskedOutput: maskedFull,
          tokenCount,
          artifactId: spilledArtifactId,
          exitCode,
        });
      }

      let displayOutput = maskedFull;
      let runCwd = cwd;
      if (wslCdProbe && !active.aborted && spawnError === undefined && exitCode === 0) {
        // Read from the unmasked text (a directory can look like a secret to the masker); only the
        // trailing line break is dropped, since a directory name may end in spaces.
        const landed =
          stripAnsi(probeStdout)
            .replace(/(?:\r?\n)+$/, '')
            .split(/\r?\n/)
            .pop() ?? '';
        if (landed.startsWith('/')) {
          const nextCwd = WSL_UNC_RE.test(cwd) ? linuxPathUnderUncRoot(cwd, landed) : landed;
          if (nextCwd) {
            this.threadCwds.set(input.threadId, nextCwd);
            runCwd = nextCwd;
            displayOutput = maskSecretsWithPlaceholders(nextCwd).text;
          }
        }
      }

      const boundedUi = truncateToUtf8Bytes(displayOutput, INLINE_SHELL_MAX_UI_OUTPUT_BYTES);

      let status: InlineShellRun['status'];
      let errorMessage = spawnError;
      if (active.aborted) {
        status = 'aborted';
        if (timedOut) {
          errorMessage = `Command timed out after ${timeoutMs}ms.`;
        }
      } else if (spawnError !== undefined) {
        status = 'failed';
      } else if (captureTruncated) {
        status = 'failed';
        errorMessage = `Output exceeded the ${MAX_CAPTURE_BYTES / (1024 * 1024)} MiB capture limit; the command was stopped.`;
      } else if (exitCode === 0) {
        status = 'completed';
      } else {
        status = 'failed';
      }

      const finalRun: InlineShellRun = {
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd: maskSecretsWithPlaceholders(runCwd).text,
        shellTarget: invocation.shellTarget,
        status,
        exitCode,
        output: boundedUi.text,
        outputTruncated: boundedUi.truncated || captureTruncated,
        spilledArtifactId,
        ...(llmExcerpt !== undefined ? { llmExcerpt } : {}),
        tokenCount,
        maskedSecretCount: maskedSecretCount + maskedCommandResult.findings.length,
        includeInNextPrompt: status !== 'aborted',
        attachedToTurnId: null,
        durationMs,
        startedAt,
        completedAt,
        ...(verdict.decision ? { ruleDecision: verdict.decision } : {}),
        ...(verdict.rule?.matcher ? { ruleMatcher: verdict.rule.matcher } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      };

      // 6. Persist exactly 1 final committed row to EventStoreRouter & emit completion.
      this.recordFinalRun(finalRun);
      this.emitCompleted(finalRun);
      return finalRun;
    })();

    return { initial: runningRun, completion };
  }

  private handleSimpleCd(input: {
    readonly runId: string;
    readonly threadId: string;
    readonly command: string;
    readonly cwd: string;
    readonly cdTarget: string;
    readonly env: Readonly<Record<string, string>>;
    readonly shellTarget: InlineShellTarget;
    readonly startedAt: number;
    readonly ruleDecision?: 'allow' | 'ask' | 'deny';
    readonly ruleMatcher?: string;
  }): InlineShellRun {
    this.onEvent?.({
      v: 1,
      kind: 'inline_shell_started',
      threadId: input.threadId,
      runId: input.runId,
      command: input.command,
      cwd: maskSecretsWithPlaceholders(input.cwd).text,
      shellTarget: input.shellTarget,
      startedAt: input.startedAt,
      includeInNextPrompt: true,
    });

    const expanded = expandCdTarget(input.cdTarget, input.env, input.shellTarget);
    let ok = false;
    let errorMessage: string | undefined;
    let nextPath = input.cwd;
    if ('error' in expanded) {
      errorMessage = expanded.error;
    } else {
      nextPath = isAbsolute(expanded.path)
        ? resolve(expanded.path)
        : resolve(input.cwd, expanded.path);
      try {
        ok = statSync(nextPath).isDirectory();
        if (!ok) errorMessage = `cd: not a directory: ${input.cdTarget}`;
      } catch {
        errorMessage = `cd: no such file or directory: ${input.cdTarget}`;
      }
    }

    if (ok) {
      this.threadCwds.set(input.threadId, nextPath);
    }

    const completedAt = this.now();
    // The real path only feeds thread tracking; the recorded output and error are masked like
    // any other output, since a path or `cd` target can look like a secret.
    const shownError = errorMessage ? maskSecretsWithPlaceholders(errorMessage).text : undefined;
    const output = ok ? maskSecretsWithPlaceholders(nextPath).text : (shownError ?? 'cd failed');
    const tokenCount = this.tokenCounter.countTokens(output);

    const run: InlineShellRun = {
      runId: input.runId,
      threadId: input.threadId,
      command: input.command,
      cwd: maskSecretsWithPlaceholders(ok ? nextPath : input.cwd).text,
      shellTarget: input.shellTarget,
      status: ok ? 'completed' : 'failed',
      exitCode: ok ? 0 : 1,
      output,
      outputTruncated: false,
      spilledArtifactId: null,
      tokenCount,
      maskedSecretCount: 0,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      durationMs: Math.max(0, completedAt - input.startedAt),
      startedAt: input.startedAt,
      completedAt,
      ...(input.ruleDecision ? { ruleDecision: input.ruleDecision } : {}),
      ...(input.ruleMatcher ? { ruleMatcher: input.ruleMatcher } : {}),
      ...(shownError ? { errorMessage: shownError } : {}),
    };

    this.recordFinalRun(run);
    this.emitCompleted(run);
    return run;
  }

  private recordInMemoryRun(run: InlineShellRun): void {
    const existed = this.runsById.has(run.runId);
    this.runsById.set(run.runId, run);
    if (!existed) {
      const order = this.runOrderByThread.get(run.threadId) ?? [];
      order.push(run.runId);
      this.runOrderByThread.set(run.threadId, order);
    }
  }

  private recordFinalRun(run: InlineShellRun): void {
    this.recordInMemoryRun(run);
    if (this.eventStoreRouter && this.eventStoreRouter.resolveThreadOwner(run.threadId)) {
      this.eventStoreRouter.appendEvent({
        eventId: run.runId,
        threadId: run.threadId,
        kind: 'inline_shell_run',
        payload: { ...run },
      });
    }
    if (this.persistRun) {
      const logPersistFailure = (error: unknown): void => {
        console.error(
          `usagii-engine: inline shell run "${run.runId}" could not be persisted: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      };
      try {
        void Promise.resolve(this.persistRun(run)).catch(logPersistFailure);
      } catch (error) {
        // Persistence never fails a run, but a dropped run must not be silent.
        logPersistFailure(error);
      }
    }
  }

  private emitCompleted(run: InlineShellRun): void {
    this.onEvent?.({
      v: 1,
      kind: 'inline_shell_completed',
      threadId: run.threadId,
      runId: run.runId,
      status: run.status,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      tokenCount: run.tokenCount,
      maskedSecretCount: run.maskedSecretCount,
      outputTruncated: run.outputTruncated,
      spilledArtifactId: run.spilledArtifactId,
      includeInNextPrompt: run.includeInNextPrompt,
      completedAt: run.completedAt ?? this.now(),
      output: run.output,
      ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    });
  }

  /** Chats with a command of the user still running. */
  activeThreadIds(): string[] {
    return [...this.activeRuns.keys()].flatMap((runId) => this.runsById.get(runId)?.threadId ?? []);
  }

  dispose(): void {
    for (const active of this.activeRuns.values()) {
      active.aborted = true;
      void active.handle.requestStop();
    }
    this.activeRuns.clear();
    this.pendingApprovals.clear();
    if (this.ownsArtifactStore) {
      this.artifactStore.close();
    }
  }
}
