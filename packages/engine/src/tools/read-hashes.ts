import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { TokenCounter } from '../context/tokenizer';
import { canonicalWorktreeKey } from '../git/worktree-key';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import { buildUnifiedLineDiff } from './line-diff';

export const READ_HASH_MAX_BYTES_PER_THREAD = 2 * 1024 * 1024;
export const READ_HASH_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const READ_HASH_MAX_SINGLE_FILE_BYTES = 256 * 1024;
const MIN_DELTA_FULL_TOKENS = 120;
const MAX_DELTA_TOKEN_RATIO = 0.65;
/** Bookkeeping charge per entry, so hash-only entries also count toward the ceilings. */
const ENTRY_OVERHEAD_BYTES = 256;

export type ReadInvalidationReason = 'compacted' | 'harness_switch' | 'rewind' | 'closed';

/** 1-based inclusive lines; an omitted `endLine` runs to the end of the file. */
export interface ReadLineRange {
  readonly startLine: number;
  readonly endLine?: number;
}

export interface TrackedReadInput {
  readonly threadId: string;
  /** Absolute, or relative to `worktreeRoot`. */
  readonly filePath: string;
  readonly worktreeRoot?: string;
  /** Text of the *whole* file (masked here), also for a ranged read. */
  readonly content: string;
  /** 1-based number of the turn this read is delivered in. */
  readonly turnId: number;
  readonly range?: ReadLineRange;
  /** Skip deduplication, return the text verbatim (masked) and refresh the baseline. */
  readonly forceFull?: boolean;
}

export interface TrackedReadResult {
  readonly mode: 'full' | 'unchanged' | 'delta';
  readonly text: string;
  readonly savedTokens: number;
}

export interface StagedRead extends TrackedReadResult {
  /**
   * Records the read as delivered to the model (baseline + stats). Call it only once `text` really
   * reached the model. Returns `false`, changing nothing, when the epoch moved on meanwhile or the
   * read was already committed.
   */
  commit(): boolean;
}

export interface ReadHashStats {
  readonly hitsUnchanged: number;
  readonly hitsDelta: number;
  readonly missesFull: number;
  readonly tokensSavedEst: number;
}

export interface SessionReadHashTrackerOptions {
  readonly tokenCounter?: Pick<TokenCounter, 'countTokens'>;
  readonly hashFn?: (content: string) => bigint;
  readonly maxBytesPerThread?: number;
  readonly maxTotalBytes?: number;
  readonly maxSingleFileBytes?: number;
}

interface Snapshot {
  readonly hash: bigint;
  readonly turnId: number;
  readonly byteLength: number;
  /** `null` = hash-only (over the single-file ceiling): receipts work, deltas do not. */
  readonly content: string | null;
}

interface Entry extends Snapshot {
  readonly lruKey: string;
  readonly threadId: string;
  readonly cost: number;
}

interface ThreadState {
  readonly epoch: number;
  /** Agent session whose context the baselines describe (see `bindContext`). */
  contextId: string | null;
  /** `full` and `start:end` snapshots, least recently used first. */
  readonly entries: Map<string, Entry>;
  bytes: number;
  stats: ReadHashStats;
}

const EMPTY_STATS: ReadHashStats = Object.freeze({
  hitsUnchanged: 0,
  hitsDelta: 0,
  missesFull: 0,
  tokensSavedEst: 0,
});

function addStats(stats: ReadHashStats, read: TrackedReadResult): ReadHashStats {
  return {
    hitsUnchanged: stats.hitsUnchanged + (read.mode === 'unchanged' ? 1 : 0),
    hitsDelta: stats.hitsDelta + (read.mode === 'delta' ? 1 : 0),
    missesFull: stats.missesFull + (read.mode === 'full' ? 1 : 0),
    tokensSavedEst: stats.tokensSavedEst + read.savedTokens,
  };
}

/** `Bun.hash()` digest, or a 64-bit SHA-256 prefix when `Bun` is unavailable. */
export function hashContent(
  content: string,
  bunRuntime: { hash?: (data: string) => number | bigint } | null | undefined = (
    globalThis as { Bun?: { hash?: (data: string) => number | bigint } }
  ).Bun,
): bigint {
  if (bunRuntime && typeof bunRuntime.hash === 'function') {
    return BigInt(bunRuntime.hash(content));
  }
  return createHash('sha256').update(content).digest().readBigUInt64BE(0);
}

const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g;

/**
 * Masks a whole file. A private-key block collapses to one placeholder, so it is padded back to its
 * line count: line numbers stay true and a range cut afterwards never exposes part of a key.
 */
export function maskFileText(raw: string): string {
  const padded = raw.replace(PRIVATE_KEY_BLOCK_RE, (block) => {
    const masked = maskSecretsWithPlaceholders(block).text;
    const lost = block.split('\n').length - masked.split('\n').length;
    return `${masked}${'\n'.repeat(Math.max(0, lost))}`;
  });
  return maskSecretsWithPlaceholders(padded).text;
}

export function sliceLineRange(text: string, range: ReadLineRange): string {
  return text
    .split(/\r?\n/)
    .slice(Math.max(0, range.startLine - 1), range.endLine)
    .join('\n');
}

/**
 * One key per file: slashes and `.`/`..` normalized; case folded only for Windows and UNC paths
 * (`canonicalWorktreeKey`), since two POSIX or WSL files may differ only by case.
 */
function normalizeWslDrivePath(filePath: string): string {
  const mnt = /^\/mnt\/([A-Za-z])(\/.*)?$/.exec(filePath);
  if (!mnt) return filePath;
  return `${mnt[1]?.toLowerCase()}:${mnt[2] ?? '/'}`;
}

function canonicalReadPath(filePath: string, worktreeRoot: string | undefined): string {
  const slashed = normalizeWslDrivePath(filePath.replaceAll('\\', '/'));
  const absolute = slashed.startsWith('/') || /^[A-Za-z]:\//.test(slashed);
  if (absolute || worktreeRoot === undefined) {
    return absolute ? canonicalWorktreeKey(slashed) : posix.normalize(slashed);
  }
  const relative = posix.normalize(slashed);
  const normalizedRoot = normalizeWslDrivePath(worktreeRoot.replaceAll('\\', '/')).replace(
    /\/+$/,
    '',
  );
  return canonicalWorktreeKey(`${normalizedRoot}/${relative}`);
}

/**
 * @primitive SessionReadHashTracker
 * @invariants
 * - Baselines belong to `(threadId, contextEpoch)`. `invalidateThread` with `compacted`,
 *   `harness_switch` or `rewind` advances the epoch and drops the thread's baselines; `closed`
 *   removes the thread. Epochs are never reused, so a read staged before an invalidation can never
 *   commit after it. `bindContext` also invalidates when the agent session changed or did not resume.
 * - A baseline means "the model received this text". `stageRead` records nothing until `commit()`;
 *   callers commit only after delivery. `read` stages and commits in one step.
 * - `onContextItemPruned` drops only the baselines of the files a pruned item held.
 * - Coverage: an unchanged `full` baseline satisfies a full read and any range. A ranged baseline
 *   satisfies only the identical range, never a full read or another range.
 * - Files are masked (`maskFileText`) before slicing, hashing, diffing or storing.
 * - Token-dominant: a receipt must cost fewer tokens than the text; a delta needs a `>= 120`-token
 *   text and must cost `<= 65%` of it. `forceFull` always returns the text and refreshes the baseline.
 * - Diffs are in-process (`buildUnifiedLineDiff`): no subprocess, no Git, no disk writes.
 * - Memory: 2 MB per thread, 16 MB in total, LRU-evicted. Files over 256 KB keep only their hash.
 * - Stats are numbers only (no paths, no content), counted on commit.
 * - Never put a result where a program expects file bytes (ACP `fs/read_text_file`, `fs.read`): a
 *   read-modify-write there would save a receipt over the file.
 * @consumers `dedupeAttachedFiles` (`@file:` attachments on ACP turns), `createScriptHostBindings`
 *   (`fs.readDelta`), `DurableChatService` (invalidation), `packages/engine/test/read-hashes.test.ts`
 */
export class SessionReadHashTracker {
  private readonly threads = new Map<string, ThreadState>();
  /** Every entry of every thread, least recently used first. */
  private readonly lru = new Map<string, Entry>();
  private totalBytes = 0;
  private lastEpoch = 0;
  private totals: ReadHashStats = EMPTY_STATS;
  private readonly tokenCounter: Pick<TokenCounter, 'countTokens'>;
  private readonly hashFn: (content: string) => bigint;
  private readonly maxBytesPerThread: number;
  private readonly maxTotalBytes: number;
  private readonly maxSingleFileBytes: number;

  constructor(options: SessionReadHashTrackerOptions = {}) {
    this.tokenCounter = options.tokenCounter ?? new TokenCounter();
    this.hashFn = options.hashFn ?? ((content) => hashContent(content));
    this.maxBytesPerThread = options.maxBytesPerThread ?? READ_HASH_MAX_BYTES_PER_THREAD;
    this.maxTotalBytes = options.maxTotalBytes ?? READ_HASH_MAX_TOTAL_BYTES;
    this.maxSingleFileBytes = options.maxSingleFileBytes ?? READ_HASH_MAX_SINGLE_FILE_BYTES;
  }

  /** Stages and commits in one step, for callers whose result goes straight to the model. */
  read(input: TrackedReadInput): TrackedReadResult {
    const { commit, ...result } = this.stageRead(input);
    commit();
    return result;
  }

  stageRead(input: TrackedReadInput): StagedRead {
    const state = this.ensureThread(input.threadId);
    const path = canonicalReadPath(input.filePath, input.worktreeRoot);
    const fullKey = `${path}\0full`;
    const readKey = input.range
      ? `${path}\0${input.range.startLine}:${input.range.endLine ?? '$'}`
      : fullKey;
    const masked = maskFileText(input.content);
    const text = input.range ? sliceLineRange(masked, input.range) : masked;
    const snapshot = this.snapshot(text, input.turnId);

    if (!input.forceFull) {
      const full = state.entries.get(fullKey);
      const own = state.entries.get(readKey);
      const match =
        full && this.isSame(full, input.range ? this.snapshot(masked, input.turnId) : snapshot)
          ? full
          : own && this.isSame(own, snapshot)
            ? own
            : undefined;
      if (match) {
        const receipt = `[Unchanged since Turn ${match.turnId} — content already in context]`;
        const savedTokens =
          this.tokenCounter.countTokens(text) - this.tokenCounter.countTokens(receipt);
        if (savedTokens > 0) {
          // The model still holds the matched baseline: keep it (and its turn), only mark it used.
          return this.staged(state, input.threadId, 'unchanged', receipt, savedTokens, () =>
            this.touch(state, match),
          );
        }
      } else if (own) {
        const delta = this.buildDelta(own, snapshot, input);
        if (delta) {
          return this.staged(state, input.threadId, 'delta', delta.text, delta.savedTokens, () =>
            this.store(state, input.threadId, readKey, snapshot),
          );
        }
      }
    }
    return this.staged(state, input.threadId, 'full', text, 0, () =>
      this.store(state, input.threadId, readKey, snapshot),
    );
  }

  /**
   * Ties the thread's baselines to the agent session about to receive a prompt. Unless that session
   * resumed (`resumed`) and is the one the baselines were delivered to, they are dropped.
   */
  bindContext(threadId: string, contextId: string, resumed: boolean): void {
    const current = this.threads.get(threadId);
    if (current && (!resumed || current.contextId !== contextId)) {
      this.invalidateThread(threadId, 'harness_switch');
    }
    this.ensureThread(threadId).contextId = contextId;
  }

  invalidateThread(threadId: string, reason: ReadInvalidationReason): void {
    const state = this.threads.get(threadId);
    // Nothing recorded and nothing staged (staging creates the state): nothing can go stale.
    if (!state) return;
    for (const entry of [...state.entries.values()]) this.drop(state, entry);
    if (reason === 'closed') {
      this.threads.delete(threadId);
    } else {
      this.threads.set(threadId, this.newThread(state.stats));
    }
  }

  /**
   * The user pruned `eventId` from the conversation: files whose text it held (absolute
   * `affectedPaths`) are no longer in context, so their next read is delivered in full again.
   */
  onContextItemPruned(threadId: string, _eventId: string, affectedPaths: readonly string[]): void {
    const state = this.threads.get(threadId);
    if (!state) return;
    const gone = new Set(affectedPaths.map((path) => canonicalReadPath(path, undefined)));
    for (const [key, entry] of [...state.entries]) {
      if (gone.has(key.slice(0, key.indexOf('\0')))) this.drop(state, entry);
    }
  }

  /** Current epoch, or `null` for a thread with no state. */
  contextEpoch(threadId: string): number | null {
    return this.threads.get(threadId)?.epoch ?? null;
  }

  /** Counters of one open thread, or of every thread since start when `threadId` is omitted. */
  getStats(threadId?: string): ReadHashStats {
    if (threadId === undefined) return this.totals;
    return this.threads.get(threadId)?.stats ?? EMPTY_STATS;
  }

  /** Bytes currently charged against the ceilings. */
  trackedBytes(threadId?: string): number {
    return threadId === undefined ? this.totalBytes : (this.threads.get(threadId)?.bytes ?? 0);
  }

  private newThread(stats: ReadHashStats = EMPTY_STATS): ThreadState {
    this.lastEpoch += 1;
    return { epoch: this.lastEpoch, contextId: null, entries: new Map(), bytes: 0, stats };
  }

  private ensureThread(threadId: string): ThreadState {
    let state = this.threads.get(threadId);
    if (!state) {
      state = this.newThread();
      this.threads.set(threadId, state);
    }
    return state;
  }

  private snapshot(text: string, turnId: number): Snapshot {
    const byteLength = Buffer.byteLength(text, 'utf8');
    return {
      hash: this.hashFn(text),
      turnId,
      byteLength,
      content: byteLength > this.maxSingleFileBytes ? null : text,
    };
  }

  private isSame(baseline: Snapshot, current: Snapshot): boolean {
    return (
      baseline.hash === current.hash &&
      baseline.byteLength === current.byteLength &&
      baseline.content === current.content
    );
  }

  private buildDelta(
    baseline: Snapshot,
    current: Snapshot,
    input: TrackedReadInput,
  ): { readonly text: string; readonly savedTokens: number } | null {
    if (baseline.content === null || current.content === null) return null;
    const fullTokens = this.tokenCounter.countTokens(current.content);
    if (fullTokens < MIN_DELTA_FULL_TOKENS) return null;
    const diff = buildUnifiedLineDiff({
      previous: baseline.content,
      next: current.content,
      path: input.filePath.replaceAll('\\', '/'),
      ...(input.range ? { firstLine: input.range.startLine } : {}),
    });
    if (diff === null) return null;
    const text = `[Modified since Turn ${baseline.turnId} — unified diff against prior read]\n${diff}`;
    const deltaTokens = this.tokenCounter.countTokens(text);
    if (deltaTokens > Math.floor(fullTokens * MAX_DELTA_TOKEN_RATIO)) return null;
    return { text, savedTokens: fullTokens - deltaTokens };
  }

  private staged(
    state: ThreadState,
    threadId: string,
    mode: TrackedReadResult['mode'],
    text: string,
    savedTokens: number,
    apply: () => void,
  ): StagedRead {
    let committed = false;
    return {
      mode,
      text,
      savedTokens,
      commit: () => {
        // An invalidation replaces the state object, so identity is the epoch check.
        if (committed || this.threads.get(threadId) !== state) return false;
        committed = true;
        apply();
        state.stats = addStats(state.stats, { mode, text, savedTokens });
        this.totals = addStats(this.totals, { mode, text, savedTokens });
        return true;
      },
    };
  }

  private touch(state: ThreadState, entry: Entry): void {
    // Evicted or replaced since it was staged: leave the current state alone.
    if (this.lru.get(entry.lruKey) !== entry) return;
    const readKey = entry.lruKey.slice(entry.threadId.length + 1);
    state.entries.delete(readKey);
    state.entries.set(readKey, entry);
    this.lru.delete(entry.lruKey);
    this.lru.set(entry.lruKey, entry);
  }

  private store(state: ThreadState, threadId: string, readKey: string, snapshot: Snapshot): void {
    const lruKey = `${threadId}\0${readKey}`;
    const previous = this.lru.get(lruKey);
    if (previous) this.drop(state, previous);
    const cost =
      ENTRY_OVERHEAD_BYTES + lruKey.length + (snapshot.content === null ? 0 : snapshot.byteLength);
    const entry: Entry = { ...snapshot, lruKey, threadId, cost };
    state.entries.set(readKey, entry);
    this.lru.set(lruKey, entry);
    state.bytes += cost;
    this.totalBytes += cost;
    this.evict(state.entries, () => state.bytes > this.maxBytesPerThread);
    this.evict(this.lru, () => this.totalBytes > this.maxTotalBytes);
  }

  private evict(oldestFirst: ReadonlyMap<string, Entry>, over: () => boolean): void {
    while (over()) {
      const oldest = oldestFirst.values().next().value;
      const owner = oldest ? this.threads.get(oldest.threadId) : undefined;
      if (!oldest || !owner) return;
      this.drop(owner, oldest);
    }
  }

  private drop(state: ThreadState, entry: Entry): void {
    this.lru.delete(entry.lruKey);
    state.entries.delete(entry.lruKey.slice(entry.threadId.length + 1));
    state.bytes -= entry.cost;
    this.totalBytes -= entry.cost;
  }
}
