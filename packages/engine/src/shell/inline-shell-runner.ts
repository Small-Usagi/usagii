import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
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
 * - Strips ANSI sequences via `Bun.stripANSI()`, masks secrets via `maskSecretsWithPlaceholders`,
 *   streams chunks over the 16 ms `DisplayBatchScheduler` (`inline_shell_chunk`), and persists
 *   exactly ONE final committed `inline_shell_run` event row to `EventStoreRouter` on completion
 *   (honoring `global.db` vs. active `profile.db` thread ownership).
 * - Spills outputs exceeding `INLINE_SHELL_SPILL_TOKEN_THRESHOLD` (2,500 tokens via `gpt-tokenizer`)
 *   into ephemeral FTS5 `InlineShellArtifactStore`, retaining a UI-safe `<= 256 KB` output view and
 *   building a compact head+tail+pointer `llmExcerpt` for prompt-cache-safe user-turn injection.
 * - Pending `includeInNextPrompt === true` runs serialize exclusively into `<user_terminal_run>`
 *   blocks in the user turn envelope (never mutating the frozen static system prompt prefix) and
 *   are marked `attachedToTurnId` upon consumption so they are never re-injected.
 * @consumers `EnginePipeServer` (`shell:runInline`, `shell:abortInline`, `shell:setIncludeInPrompt`),
 *   `DurableChatService`, `HandoffCompiler`, future `PsychoscriptVm` `sh` binding, `/macro:<name>`,
 *   `AutoVerify`, `packages/engine/test/inline-shell.test.ts`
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
}

const SENSITIVE_ENV_KEY_RE =
  /(?:_API_KEY|_SECRET|_TOKEN|_PASSWORD|PRIVATE_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY)$/i;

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
  profileEnv?: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEY_RE.test(key)) continue;
    env[key] = value;
  }
  env.TERM = 'dumb';
  env.NO_COLOR = '1';
  if (profileEnv) {
    for (const [key, value] of Object.entries(profileEnv)) {
      env[key] = value;
    }
  }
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
      args: ['-lc', command],
      shellTarget: 'wsl2',
    };
  }
  if (platform === 'win32') {
    return {
      executable: 'powershell.exe',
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
  const head = lines.slice(0, headCount).join('\n');
  const tail = tailCount > 0 ? lines.slice(lines.length - tailCount).join('\n') : '';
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
  private readonly batchIntervalMs: number;
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private readonly defaultTimeoutMs: number;

  private readonly threadCwds = new Map<string, string>();
  private readonly runsById = new Map<string, InlineShellRun>();
  private readonly runOrderByThread = new Map<string, string[]>();
  private readonly activeRuns = new Map<string, ActiveInlineRun>();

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

  /** Aborts a currently running inline shell command within the `<250 ms` process-tree abort SLA. */
  async abortInline(threadId: string, runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active || active.threadId !== threadId) return false;
    active.aborted = true;
    await active.handle.requestStop();
    return true;
  }

  /**
   * Executes a shell command directly via `ProcessRunner` with 0 LLM calls.
   * Shared entry point for the Inline Shell Box, `PsychoscriptVm` `sh` binding, `/macro:<name>`,
   * and `AutoVerify`.
   */
  async runInline(input: RunInlineShellInput): Promise<InlineShellRun> {
    const runId = input.runId ?? `sh_${randomUUID()}`;
    const command = input.command.trim();
    const maskedCommandResult = maskSecretsWithPlaceholders(command);
    const maskedCommand = maskedCommandResult.text;
    const cwd = input.cwd ?? this.getThreadCwd(input.threadId);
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

    if (verdict.decision === 'deny') {
      const completedAt = this.now();
      const deniedRun: InlineShellRun = {
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd,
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
      return deniedRun;
    }

    if (verdict.decision === 'ask' && !input.approved) {
      const pausedRun: InlineShellRun = {
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd,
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
      return pausedRun;
    }

    // 2. Simple `cd <path>` per-thread working directory continuity.
    const cdTarget = parseSimpleCdCommand(command);
    if (cdTarget !== null && !isWslPath(cwd, distro)) {
      return this.handleSimpleCd({
        runId,
        threadId: input.threadId,
        command: maskedCommand,
        cwd,
        cdTarget,
        shellTarget: invocation.shellTarget,
        startedAt,
        ruleDecision: verdict.decision ?? undefined,
        ruleMatcher: verdict.rule?.matcher,
      });
    }

    // 3. Emit started event and execute via ProcessRunner with stdin: 'ignore'.
    this.onEvent?.({
      v: 1,
      kind: 'inline_shell_started',
      threadId: input.threadId,
      runId,
      command: maskedCommand,
      cwd,
      shellTarget: invocation.shellTarget,
      startedAt,
      includeInNextPrompt: true,
    });

    const env = buildSanitizedEnv(process.env, this.getProfileEnv?.(input.threadId));
    const handle = this.processRunner.spawnManaged({
      worktreeRoot: cwd,
      command: invocation.executable,
      args: invocation.args,
      env,
      distro,
      label: `inline-shell:${runId}`,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: this.platform !== 'win32',
    });

    const active: ActiveInlineRun = {
      runId,
      threadId: input.threadId,
      handle,
      aborted: false,
    };
    this.activeRuns.set(runId, active);

    let chunkSeq = 0;
    const rawChunks: string[] = [];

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

    const pushStreamData = (stream: 'stdout' | 'stderr', buf: Buffer | string): void => {
      const decoded = typeof buf === 'string' ? buf : buf.toString('utf8');
      const stripped = stripAnsi(decoded);
      rawChunks.push(stripped);
      // Mask per-chunk before streaming over IPC so live chunks never leak secrets.
      const maskedChunk = maskSecretsWithPlaceholders(stripped).text;
      batcher.push(`${runId}:${stream}`, maskedChunk);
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
    this.activeRuns.delete(runId);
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
        cwd,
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

    const boundedUi = truncateToUtf8Bytes(maskedFull, INLINE_SHELL_MAX_UI_OUTPUT_BYTES);

    let status: InlineShellRun['status'];
    let errorMessage = spawnError;
    if (active.aborted) {
      status = 'aborted';
      if (timedOut) {
        errorMessage = `Command timed out after ${timeoutMs}ms.`;
      }
    } else if (spawnError !== undefined) {
      status = 'failed';
    } else if (exitCode === 0) {
      status = 'completed';
    } else {
      status = 'failed';
    }

    const finalRun: InlineShellRun = {
      runId,
      threadId: input.threadId,
      command: maskedCommand,
      cwd,
      shellTarget: invocation.shellTarget,
      status,
      exitCode,
      output: boundedUi.text,
      outputTruncated: boundedUi.truncated,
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
  }

  private handleSimpleCd(input: {
    readonly runId: string;
    readonly threadId: string;
    readonly command: string;
    readonly cwd: string;
    readonly cdTarget: string;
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
      cwd: input.cwd,
      shellTarget: input.shellTarget,
      startedAt: input.startedAt,
      includeInNextPrompt: true,
    });

    const rawTarget = input.cdTarget === '' || input.cdTarget === '~' ? homedir() : input.cdTarget;
    const expanded = rawTarget.startsWith('~/')
      ? resolve(homedir(), rawTarget.slice(2))
      : rawTarget;
    const nextPath = isAbsolute(expanded) ? resolve(expanded) : resolve(input.cwd, expanded);

    let ok = false;
    let errorMessage: string | undefined;
    try {
      ok = statSync(nextPath).isDirectory();
      if (!ok) errorMessage = `cd: not a directory: ${input.cdTarget}`;
    } catch {
      errorMessage = `cd: no such file or directory: ${input.cdTarget}`;
    }

    if (ok) {
      this.threadCwds.set(input.threadId, nextPath);
    }

    const completedAt = this.now();
    const output = ok ? nextPath : (errorMessage ?? 'cd failed');
    const tokenCount = this.tokenCounter.countTokens(output);

    const run: InlineShellRun = {
      runId: input.runId,
      threadId: input.threadId,
      command: input.command,
      cwd: ok ? nextPath : input.cwd,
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
      ...(errorMessage ? { errorMessage } : {}),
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
      ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    });
  }

  dispose(): void {
    for (const active of this.activeRuns.values()) {
      active.aborted = true;
      void active.handle.requestStop();
    }
    this.activeRuns.clear();
    if (this.ownsArtifactStore) {
      this.artifactStore.close();
    }
  }
}
