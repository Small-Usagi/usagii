import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseUserTurnEnvelope, type SessionRecap } from '@usagii/shared';
import type { ThreadProgressFacts } from '../db/thread-ops-store';
import { defaultGitExec, type GitExecFn } from '../git/service';
import { gitArgvFor } from '../git/which-git';
import { hostReadableRoot } from './worktree-files';

export const RECAP_IDLE_MS = 12 * 3_600_000;
const STATUS_TIMEOUT_MS = 300;
/** Editing a file does not touch `.git/index`, so an unchanged index is only trusted briefly. */
const STATUS_TTL_MS = 5_000;
const MAX_CACHED_ROOTS = 32;

export interface WorktreeStatus {
  readonly branch: string | null;
  readonly changedPaths: readonly string[];
  /** SHA-256 of the raw status output. */
  readonly hash: string;
}

const sha256 = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex');

/** Parses `git status --porcelain -b -z`. */
export function parseBranchStatus(raw: string): Omit<WorktreeStatus, 'hash'> {
  const records = raw.split('\0').filter(Boolean);
  let branch: string | null = null;
  const changedPaths: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i] ?? '';
    if (record.startsWith('## ')) {
      const name =
        record
          .slice(3)
          .replace(/^No commits yet on /, '')
          .split('...', 1)[0] ?? '';
      branch = name.startsWith('HEAD (no branch)') ? null : (name.split(' ', 1)[0] ?? null);
      continue;
    }
    changedPaths.push(record.slice(3));
    // A rename or copy is followed by its original path.
    if (/^[RC]|^.[RC]/.test(record)) i += 1;
  }
  return { branch, changedPaths };
}

async function indexMtime(hostRoot: string): Promise<number | null> {
  try {
    const dotGit = join(hostRoot, '.git');
    const info = await stat(dotGit);
    let gitDir = dotGit;
    if (info.isFile()) {
      // Linked worktree: `.git` is a pointer file.
      const target = /^gitdir: (.+)$/m.exec(await Bun.file(dotGit).text())?.[1]?.trim();
      if (!target) return null;
      gitDir = resolve(hostRoot, target);
    }
    return (await stat(join(gitDir, 'index'))).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * @primitive WorktreeStatusReader
 * @invariants
 * - Read-only (`--no-optional-locks`), capped at 300 ms; a slow, missing or failing Git answers
 *   `null` and never throws, so opening a thread cannot wait on it.
 * - Results are reused for up to 5 s while `.git/index` is unchanged; concurrent reads share one
 *   process.
 * @consumers `DurableChatService` (`recap.get`)
 */
export class WorktreeStatusReader {
  private readonly cache = new Map<
    string,
    { readonly mtime: number | null; readonly at: number; readonly value: WorktreeStatus }
  >();
  private readonly pending = new Map<string, Promise<WorktreeStatus | null>>();

  constructor(
    private readonly execGit: GitExecFn = defaultGitExec,
    private readonly now: () => number = Date.now,
  ) {}

  read(root: string, distro?: string): Promise<WorktreeStatus | null> {
    const key = `${root}\0${distro ?? ''}`;
    const running = this.pending.get(key);
    if (running) return running;
    const next = this.load(key, root, distro).finally(() => this.pending.delete(key));
    this.pending.set(key, next);
    return next;
  }

  private async load(
    key: string,
    root: string,
    distro: string | undefined,
  ): Promise<WorktreeStatus | null> {
    const mtime = await indexMtime(hostReadableRoot(root, distro));
    const hit = this.cache.get(key);
    if (hit && hit.mtime === mtime && this.now() - hit.at < STATUS_TTL_MS) return hit.value;
    try {
      const res = await this.execGit(
        [...gitArgvFor(root, distro), '--no-optional-locks', 'status', '--porcelain', '-b', '-z'],
        { timeoutMs: STATUS_TIMEOUT_MS },
      );
      if (res.exitCode !== 0) return null;
      const value = { ...parseBranchStatus(res.stdout), hash: sha256(res.stdout) };
      this.cache.delete(key);
      this.cache.set(key, { mtime, at: this.now(), value });
      if (this.cache.size > MAX_CACHED_ROOTS) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      return value;
    } catch {
      return null;
    }
  }
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  // Never leave half a surrogate pair behind.
  return `${flat.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

/**
 * @primitive SessionRecap (`buildSessionRecap`)
 * @invariants
 * - Pure: composed only from journal facts (the last turn's plan or checklist included) and Git status. No model call.
 * - `null` while a turn is open, before the first turn, when there is nothing to pick up (no next
 *   step and nothing changed on disk), when neither trigger applies (idle for 12 h, or uncommitted
 *   changes), and once this exact state was dismissed.
 * @consumers `DurableChatService` (`recap.get`), `<WhereYouLeftOffMarker />`
 */
export function buildSessionRecap(input: {
  readonly profileId: string;
  readonly threadId: string;
  readonly facts: ThreadProgressFacts;
  readonly status: WorktreeStatus | null;
  readonly now: number;
}): SessionRecap | null {
  const { facts, status } = input;
  const last = facts.lastTurn;
  if (!last || last.status === 'open') return null;
  const idle = input.now - last.at >= RECAP_IDLE_MS;
  const changed = status?.changedPaths.length ?? 0;
  const nextStep = facts.nextStep ? oneLine(facts.nextStep, 280) || null : null;
  // Nothing to pick up: no open step and nothing changed on disk.
  if (!nextStep && changed === 0) return null;
  if (!idle && changed === 0) return null;
  const fingerprint = sha256(
    JSON.stringify([input.profileId, input.threadId, last.turnId, status?.hash ?? null]),
  );
  if (facts.dismissedRecap === fingerprint) return null;
  const asked = parseUserTurnEnvelope(last.prompt).prompt || last.prompt;
  return {
    threadId: input.threadId,
    fingerprint,
    reason: idle ? 'idle' : 'dirty_worktree',
    lastTurnAt: last.at,
    lastTurnStatus: last.needsReview
      ? 'needs_review'
      : last.status === 'stopped'
        ? 'stopped'
        : 'completed',
    lastActivity: oneLine(asked, 280) || '…',
    workingTree: {
      available: status !== null,
      branch: status?.branch?.slice(0, 256) ?? null,
      changedFiles: changed,
      samplePaths: (status?.changedPaths ?? []).slice(0, 3).map((path) => path.slice(0, 1024)),
    },
    nextStep,
  };
}
