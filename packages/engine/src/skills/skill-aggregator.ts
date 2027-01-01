import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/**
 * @primitive SkillAggregator
 * @invariants
 * - Scans worktree and user `SKILL.md` roots (`.usagii/skills`, `.agents/skills`, `.claude/skills`,
 *   `.codex/skills`, `.opencode/skills`, `.cursor/skills`, `~/.usagii/skills`) with symlink-resolved containment and a
 *   256 KiB per-file read cap.
 * - Normalizes line endings (`\r\n` -> `\n`) and computes SHA-256 (`Bun.CryptoHasher('sha256')`)
 *   to deduplicate identical skills across harnesses into a single entry without 64-bit collision risk.
 * - `~/.uraura/skills` (pre-rename) is scanned right after `~/.usagii/skills`; a legacy skill whose
 *   name (case-insensitive) already exists in `~/.usagii/skills` is dropped, so it is never listed twice.
 * - Marks entries as `badge: 'Shared'` when merged across >= 2 distinct roots or sourced from
 *   canonical shared roots (`.usagii/skills`, `.agents/skills`, `~/.usagii/skills`, `~/.agents/skills`).
 * @consumers `HandoffCompiler`, `DurableChatService`, `SkillsImportService` (`skills.list`), Skills drawer/picker
 */

export type SkillHarnessOrigin = 'shared' | 'usagii' | 'claude' | 'codex' | 'opencode' | 'cursor';

export interface SkillRootSpec {
  readonly scope: 'worktree' | 'user';
  readonly origin: SkillHarnessOrigin;
  readonly rootDir: string;
}

export interface SkillSourceLocation {
  readonly path: string;
  readonly scope: 'worktree' | 'user';
  readonly origin: SkillHarnessOrigin;
  readonly rootDir: string;
}

export interface AggregatedSkill {
  readonly contentHash: string;
  readonly name: string;
  readonly description: string;
  /** `disable-model-invocation: true`: agents leave it alone until the user names it. */
  readonly manualOnly: boolean;
  readonly content: string;
  readonly primaryPath: string;
  readonly badge: 'Shared' | 'Local';
  readonly sources: readonly SkillSourceLocation[];
  readonly harnessOrigins: readonly SkillHarnessOrigin[];
}

export interface AggregateSkillsOptions {
  readonly worktreeRoot?: string;
  readonly userHomeDir?: string;
  readonly maxFileBytes?: number;
  readonly extraRoots?: readonly SkillRootSpec[];
}

const DEFAULT_MAX_SKILL_BYTES = 256 * 1024;

const WORKTREE_SKILL_DIRS: ReadonlyArray<readonly [string, SkillHarnessOrigin]> = [
  ['.usagii/skills', 'usagii'],
  ['.agents/skills', 'shared'],
  ['.claude/skills', 'claude'],
  ['.codex/skills', 'codex'],
  ['.opencode/skills', 'opencode'],
  ['.cursor/skills', 'cursor'],
];

/** Canonical user skills root (relative to the home dir). */
const CANONICAL_USER_SKILL_DIR = '.usagii/skills';
/** Pre-rename user skills root; a skill whose name already exists in the canonical root is dropped. */
const LEGACY_USER_SKILL_DIR = '.uraura/skills';

const USER_SKILL_DIRS: ReadonlyArray<readonly [string, SkillHarnessOrigin]> = [
  [CANONICAL_USER_SKILL_DIR, 'usagii'],
  [LEGACY_USER_SKILL_DIR, 'usagii'],
  ['.agents/skills', 'shared'],
  ['.claude/skills', 'claude'],
  ['.codex/skills', 'codex'],
  ['.opencode/skills', 'opencode'],
  ['.cursor/skills', 'cursor'],
];

function isContainedInRoot(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'));
}

function parseFrontmatter(
  content: string,
  fallbackName: string,
): {
  readonly name: string;
  readonly description: string;
  readonly manualOnly: boolean;
} {
  const match = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(content);
  if (!match?.[1]) {
    return { name: fallbackName, description: '', manualOnly: false };
  }
  let name = fallbackName;
  let description = '';
  let manualOnly = false;
  let block: string[] | null = null;
  let blockFolded = false;
  const flushBlock = (): void => {
    if (!block) return;
    const text = (blockFolded ? block.join(' ') : block.join('\n')).replace(/^\n+|\s+$/g, '');
    if (text) description = text;
    block = null;
    blockFolded = false;
  };
  for (const line of match[1].split('\n')) {
    if (block) {
      if (line.trim() === '') {
        block.push('');
        continue;
      }
      const indented = /^[ \t]+(.*)$/.exec(line);
      if (indented) {
        block.push(indented[1] ?? '');
        continue;
      }
      flushBlock();
    }
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const key = kv[1]?.toLowerCase();
    const rawValue = kv[2] ?? '';
    const marker = rawValue.trim();
    if (key === 'description' && (marker === '|' || marker === '>')) {
      block = [];
      blockFolded = marker === '>';
      continue;
    }
    const val = scalar(marker);
    if (key === 'name' && val) name = val;
    if (key === 'description' && val) description = val;
    if (key === 'disable-model-invocation') manualOnly = val.toLowerCase() === 'true';
  }
  flushBlock();
  return { name, description, manualOnly };
}

/** One YAML value on its own line: quoted ones lose their quotes and escapes. */
function scalar(raw: string): string {
  if (/^".*"$/.test(raw)) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return raw.slice(1, -1).replace(/\\(["\\])/g, '$1');
    }
  }
  if (/^'.*'$/.test(raw)) return raw.slice(1, -1).replaceAll("''", "'");
  return raw;
}

function collectSkillFiles(rootDir: string, maxDepth = 4): string[] {
  if (!existsSync(rootDir)) return [];
  let rootReal: string;
  try {
    rootReal = realpathSync(rootDir);
  } catch {
    return [];
  }

  const out: string[] = [];
  // Visit shallow paths first so an alias near the depth limit cannot hide descendants.
  const visited = new Set([rootReal]);
  const queue = [{ dir: rootReal, depth: 0 }];
  for (const { dir, depth } of queue) {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // A skill's own scripts and pictures: most of the files, and none of them is looked at.
      if (entry.isFile() && entry.name !== 'SKILL.md') continue;
      const candidate = join(dir, entry.name);
      // A plain folder is where it seems to be; only a link (also a junction) can lead elsewhere.
      if (entry.isDirectory()) {
        if (depth < maxDepth && !visited.has(candidate)) {
          visited.add(candidate);
          queue.push({ dir: candidate, depth: depth + 1 });
        }
        continue;
      }
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        continue;
      }
      if (!isContainedInRoot(rootReal, real)) {
        continue;
      }
      let targetStat: ReturnType<typeof statSync>;
      try {
        targetStat = statSync(real);
      } catch {
        continue;
      }
      if (targetStat.isDirectory()) {
        if (depth < maxDepth && !visited.has(real)) {
          visited.add(real);
          queue.push({ dir: real, depth: depth + 1 });
        }
      } else if (targetStat.isFile() && entry.name === 'SKILL.md') {
        out.push(real);
      }
    }
  }

  out.sort((a, b) => a.localeCompare(b));
  return out;
}

export function resolveSkillRoots(options: AggregateSkillsOptions = {}): SkillRootSpec[] {
  const roots: SkillRootSpec[] = [];
  const seen = new Set<string>();
  const push = (spec: SkillRootSpec): void => {
    const resolved = resolve(spec.rootDir);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    roots.push({ ...spec, rootDir: resolved });
  };

  if (options.worktreeRoot) {
    for (const [rel, origin] of WORKTREE_SKILL_DIRS) {
      push({ scope: 'worktree', origin, rootDir: join(options.worktreeRoot, rel) });
    }
  }
  const home = options.userHomeDir ?? homedir();
  for (const [rel, origin] of USER_SKILL_DIRS) {
    push({ scope: 'user', origin, rootDir: join(home, rel) });
  }
  for (const extra of options.extraRoots ?? []) {
    push(extra);
  }
  return roots;
}

/**
 * Scans configured worktree + user skill roots and deduplicates identical `SKILL.md` files
 * by `Bun.hash()` content digest.
 */
export function aggregateSkills(options: AggregateSkillsOptions = {}): AggregatedSkill[] {
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_SKILL_BYTES;
  const roots = resolveSkillRoots(options);
  const home = options.userHomeDir ?? homedir();
  const canonicalUserRoot = resolve(join(home, CANONICAL_USER_SKILL_DIR));
  const legacyUserRoot = resolve(join(home, LEGACY_USER_SKILL_DIR));
  /** Lower-cased skill names found under `~/.usagii/skills` (scanned before the legacy root). */
  const canonicalUserNames = new Set<string>();

  interface Bucket {
    readonly contentHash: string;
    readonly name: string;
    readonly description: string;
    readonly manualOnly: boolean;
    readonly content: string;
    readonly primaryPath: string;
    readonly sources: SkillSourceLocation[];
    readonly origins: Set<SkillHarnessOrigin>;
  }

  const byHash = new Map<string, Bucket>();

  for (const root of roots) {
    const files = collectSkillFiles(root.rootDir);
    for (const filePath of files) {
      try {
        const st = statSync(filePath);
        if (st.size > maxBytes) continue;
        const raw = readFileSync(filePath, 'utf8');
        if (Buffer.byteLength(raw, 'utf8') > maxBytes) continue;

        const normalized = raw.replace(/\r\n/g, '\n').trim();
        if (!normalized) continue;

        const fallbackName = basename(dirname(filePath)) || 'skill';
        const meta = parseFrontmatter(normalized, fallbackName);
        const nameKey = meta.name.toLowerCase();
        if (root.rootDir === canonicalUserRoot) canonicalUserNames.add(nameKey);
        // Same skill kept in both `~/.usagii/skills` and the pre-rename `~/.uraura/skills`:
        // the canonical copy wins and the legacy one is dropped (not listed, not a source).
        if (root.rootDir === legacyUserRoot && canonicalUserNames.has(nameKey)) continue;

        const contentHash = new Bun.CryptoHasher('sha256').update(normalized).digest('hex');
        const source: SkillSourceLocation = {
          path: filePath,
          scope: root.scope,
          origin: root.origin,
          rootDir: root.rootDir,
        };

        const existing = byHash.get(contentHash);
        if (existing) {
          existing.sources.push(source);
          existing.origins.add(root.origin);
          continue;
        }

        byHash.set(contentHash, {
          contentHash,
          name: meta.name,
          description: meta.description,
          manualOnly: meta.manualOnly,
          content: normalized,
          primaryPath: filePath,
          sources: [source],
          origins: new Set([root.origin]),
        });
      } catch {
        // Skip unreadable skill files without failing aggregation.
      }
    }
  }

  const out: AggregatedSkill[] = [];
  for (const bucket of byHash.values()) {
    const distinctRoots = new Set(bucket.sources.map((s) => s.rootDir)).size;
    const isShared =
      distinctRoots >= 2 || bucket.origins.has('shared') || bucket.origins.has('usagii');
    out.push({
      contentHash: bucket.contentHash,
      name: bucket.name,
      description: bucket.description,
      manualOnly: bucket.manualOnly,
      content: bucket.content,
      primaryPath: bucket.primaryPath,
      badge: isShared ? 'Shared' : 'Local',
      sources: bucket.sources,
      harnessOrigins: [...bucket.origins],
    });
  }

  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** One skill per name, the first of them: the only one `$name` can reach, whatever other folders hold. */
export function firstOfEachName<T extends { readonly name: string }>(skills: readonly T[]): T[] {
  const names = new Set<string>();
  return skills.filter(({ name }) => !names.has(name) && names.add(name));
}
