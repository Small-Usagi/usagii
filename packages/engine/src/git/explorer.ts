import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ExplorerEntry } from '@usagii/shared';
import { resolveContainedPath, WorktreeBrokerError } from '../acp/worktree-broker';
import { classifyPath } from '../wsl/paths';

const SKIPPED_DIRS = new Set(['.git', 'node_modules']);
const MAX_EXPLORER_ENTRIES = 500;
const MAX_LOOKAHEAD_DIRS = 64;
const MAX_PREVIEW_BYTES = 262_144;
/** Largest `.gitignore` the explorer reads; bigger files are skipped (no rules applied). */
export const MAX_GITIGNORE_BYTES = 1_048_576;
const WSL_SCAN_TIMEOUT_MS = 4_000;
const WSL_SCAN_MAX_BUFFER = 4 * 1024 * 1024;
/** Exit status the native WSL scan script uses when the target resolves outside the root. */
const WSL_SCAN_ESCAPED_STATUS = 5;

export interface ExplorerListResultData {
  readonly entries: ExplorerEntry[];
  readonly childrenByDir?: Record<string, ExplorerEntry[]>;
}

/** Arguments for one native WSL2 scan (all Linux paths are lexical; the script canonicalizes them). */
export interface WslScanRequest {
  readonly distro: string;
  readonly linuxRoot: string;
  readonly linuxTarget: string;
  readonly depth: 1 | 2;
  /** Worktree-relative ancestors of the target (excluding root), whose `.gitignore` files apply. */
  readonly ancestorRels: readonly string[];
}

/** Runs the scan and returns raw NUL-separated records; throws when the command fails. */
export type WslScanExec = (request: WslScanRequest) => string;

export interface ListWorktreeOptions {
  readonly depth?: 1 | 2;
  readonly includeIgnored?: boolean;
  /** Injectable WSL2 scan executor for deterministic tests. */
  readonly wslExec?: WslScanExec;
}

function toForwardRel(baseRel: string, name: string): string {
  return baseRel ? `${baseRel.replace(/\\/g, '/').replace(/\/+$/, '')}/${name}` : name;
}

function compareEntriesNatural(a: ExplorerEntry, b: ExplorerEntry): number {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

// ---------------------------------------------------------------------------------------------
// .gitignore rules
// ---------------------------------------------------------------------------------------------

/** One parsed `.gitignore` line, scoped to the worktree-relative directory that holds the file. */
export interface GitignoreRule {
  /** Worktree-relative directory of the `.gitignore` (`''` for the root). */
  readonly base: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  /** A pattern containing `/` matches the path relative to `base`; otherwise the basename. */
  readonly anchored: boolean;
  readonly regex: RegExp;
}

function globToRegexSource(pattern: string): string {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i] ?? '';
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        const atStart = i === 0 || pattern[i - 1] === '/';
        const next = pattern[i + 2];
        if (atStart && next === '/') {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        if (atStart && next === undefined) {
          out += '.*';
          i += 2;
          continue;
        }
        out += '[^/]*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const close = pattern.indexOf(']', i + 2);
      if (close > i) {
        let body = pattern.slice(i + 1, close);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        out += `[${body.replace(/\\/g, '\\\\')}]`;
        i = close + 1;
        continue;
      }
    }
    if (ch === '\\' && i + 1 < pattern.length) {
      out += (pattern[i + 1] ?? '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      i += 2;
      continue;
    }
    out += ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    i += 1;
  }
  return out;
}

/**
 * Parses `.gitignore` content into ordered rules (negations kept, applied last-match-wins).
 * Blank lines and comments are dropped; `\#` / `\!` escapes and trailing-space rules follow Git.
 */
export function parseGitignore(content: string, base: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine;
    // Trailing spaces are dropped unless escaped with a backslash.
    while (line.endsWith(' ') && !line.endsWith('\\ ')) line = line.slice(0, -1);
    if (!line || line.startsWith('#')) continue;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.replace(/\/+$/, '');
    }
    if (!line) continue;
    const anchored = line.includes('/');
    const pat = line.replace(/^\/+/, '');
    if (!pat) continue;
    let regex: RegExp;
    try {
      regex = new RegExp(`^${globToRegexSource(pat)}$`);
    } catch {
      continue;
    }
    rules.push({ base, negated, dirOnly, anchored, regex });
  }
  return rules;
}

/** Applies `rules` in order (last match wins, so `!keep.log` re-includes after `*.log`). */
export function isIgnoredByRules(
  relPath: string,
  isDir: boolean,
  rules: readonly GitignoreRule[],
): boolean {
  let ignored = false;
  const name = relPath.slice(relPath.lastIndexOf('/') + 1);
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let candidate: string;
    if (rule.base === '') {
      candidate = relPath;
    } else if (relPath.startsWith(`${rule.base}/`)) {
      candidate = relPath.slice(rule.base.length + 1);
    } else {
      continue;
    }
    const subject = rule.anchored ? candidate : name;
    if (rule.regex.test(subject)) ignored = !rule.negated;
  }
  return ignored;
}

/**
 * Reads `<dirAbs>/.gitignore` only when it is a regular file (never a link: Git does not follow
 * in-tree `.gitignore` links either) of at most `MAX_GITIGNORE_BYTES`, with a bounded read.
 */
function readLocalGitignore(dirAbs: string): string | null {
  const ignorePath = join(dirAbs, '.gitignore');
  let size: number;
  try {
    const st = lstatSync(ignorePath);
    if (!st.isFile() || st.size > MAX_GITIGNORE_BYTES) return null;
    size = st.size;
  } catch {
    return null;
  }
  let fd: number | null = null;
  try {
    fd = openSync(ignorePath, 'r');
    const buf = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const n = readSync(fd, buf, offset, size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return buf.subarray(0, offset).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function loadLocalRules(rootPath: string, dirRel: string): GitignoreRule[] {
  let dirAbs: string;
  try {
    dirAbs = resolveContainedPath(rootPath, dirRel || '.', { exact: true });
  } catch {
    return [];
  }
  const content = readLocalGitignore(dirAbs);
  return content ? parseGitignore(content, dirRel) : [];
}

/** Worktree-relative ancestors of `rel` from the root down to its parent: `a/b/c` -> `['', 'a', 'a/b']`. */
function ancestorRelsOf(rel: string): string[] {
  if (!rel) return [];
  const out = [''];
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i += 1) out.push(parts.slice(0, i).join('/'));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Local scan
// ---------------------------------------------------------------------------------------------

function scanSingleLocalDir(
  rootPath: string,
  targetAbs: string,
  baseRel: string,
  includeIgnored: boolean,
  inheritedRules: readonly GitignoreRule[],
): { readonly entries: ExplorerEntry[]; readonly rules: readonly GitignoreRule[] } {
  const localRules = includeIgnored ? [] : loadLocalRules(rootPath, baseRel);
  const rules = localRules.length > 0 ? [...inheritedRules, ...localRules] : inheritedRules;
  const rawEntries = readdirSync(targetAbs, { withFileTypes: true });
  const mapped: ExplorerEntry[] = [];

  for (const entry of rawEntries) {
    if (!includeIgnored && SKIPPED_DIRS.has(entry.name)) continue;
    const childRel = toForwardRel(baseRel, entry.name);
    let isDir = false;
    let sizeBytes = 0;
    if (entry.isSymbolicLink()) {
      // A link counts as a folder only when its real target stays inside the worktree.
      try {
        const st = statSync(resolveContainedPath(rootPath, childRel, { exact: true }));
        isDir = st.isDirectory();
        sizeBytes = isDir ? 0 : st.size;
      } catch {
        isDir = false;
        sizeBytes = 0;
      }
    } else {
      try {
        const st = statSync(join(targetAbs, entry.name));
        isDir = st.isDirectory();
        sizeBytes = isDir ? 0 : st.size;
      } catch {
        continue;
      }
    }
    if (!includeIgnored && isIgnoredByRules(childRel, isDir, rules)) continue;
    mapped.push({ name: entry.name, relPath: childRel, isDir, sizeBytes });
  }

  mapped.sort(compareEntriesNatural);
  return { entries: mapped.slice(0, MAX_EXPLORER_ENTRIES), rules };
}

// ---------------------------------------------------------------------------------------------
// Native WSL2 scan
// ---------------------------------------------------------------------------------------------

/**
 * POSIX `sh` script run inside WSL2 (`$1` root, `$2` target, `$3` depth, `$4..` ancestor rels).
 * It canonicalizes root and target with `realpath -e` and exits `5` when the target escapes the
 * root, then prints NUL-terminated records:
 * `R\t<rootReal>`, `T\t<targetReal>`, `G\t<rel>\t<base64>` (regular `.gitignore` files of root,
 * contained ancestors and target, at most 1 MiB), `C\t<child>/.gitignore\t<base64>` (depth 2),
 * `L\t<rel>\t<realpath>` (links to folders), `E\t<%y>\t<%Y>\t<%s>\t<%P>` (entries) and
 * `S\t<find status>` last.
 */
export const WSL_SCAN_SCRIPT = [
  'root=$(realpath -e -- "$1") || exit 3',
  'target=$(realpath -e -- "$2") || exit 4',
  '[ -d "$target" ] || exit 4',
  'depth=$3',
  'shift 3',
  'inside() { [ "$root" = / ] && return 0; case "$1" in "$root"|"$root"/*) return 0 ;; esac; return 1; }',
  `inside "$target" || exit ${WSL_SCAN_ESCAPED_STATUS}`,
  `emit() { f="$2/.gitignore"; if [ -f "$f" ] && [ ! -L "$f" ] && [ "$(stat -c %s -- "$f")" -le ${MAX_GITIGNORE_BYTES} ]; then printf 'G\\t%s\\t' "$1"; base64 -w0 -- "$f"; printf '\\000'; fi; }`,
  `printf 'R\\t%s\\000T\\t%s\\000' "$root" "$target"`,
  'emit "" "$root"',
  'for rel in "$@"; do d=$(realpath -e -- "$root/$rel" 2>/dev/null) && inside "$d" && emit "$rel" "$d"; done',
  `if [ "$depth" = 2 ]; then find "$target" -mindepth 2 -maxdepth 2 \\( -name .git -o -name node_modules \\) -prune -o -type f -name .gitignore -size -${MAX_GITIGNORE_BYTES + 1}c -printf 'C\\t%P\\t' -exec base64 -w0 -- {} \\; -printf '\\000' 2>/dev/null; fi`,
  `find "$target" -mindepth 1 -maxdepth "$depth" \\( -name .git -o -name node_modules \\) -prune -o -type l -xtype d -printf 'L\\t%P\\t' -exec realpath -ez -- {} \\; 2>/dev/null`,
  `find "$target" -mindepth 1 -maxdepth "$depth" \\( -name .git -o -name node_modules \\) -prune -o -printf 'E\\t%y\\t%Y\\t%s\\t%P\\000' 2>/dev/null`,
  `printf 'S\\t%s\\000' "$?"`,
  // One line: the script travels as a single `wsl.exe --exec` argument.
].join('; ');

class WslScanEscapedError extends Error {}

/**
 * Runs {@link WSL_SCAN_SCRIPT} through `wsl.exe -d <distro> --exec sh -c` so Windows never walks
 * `\\wsl$\...` over 9P one `statSync` at a time. Paths are passed as positional arguments.
 */
function defaultWslScanExec(request: WslScanRequest): string {
  try {
    return execFileSync(
      'wsl.exe',
      [
        '-d',
        request.distro,
        '--exec',
        'sh',
        '-c',
        WSL_SCAN_SCRIPT,
        'usagii-explorer',
        request.linuxRoot,
        request.linuxTarget,
        String(request.depth),
        ...request.ancestorRels,
      ],
      {
        encoding: 'utf8',
        timeout: WSL_SCAN_TIMEOUT_MS,
        maxBuffer: WSL_SCAN_MAX_BUFFER,
        windowsHide: true,
      },
    );
  } catch (error) {
    if ((error as { status?: number }).status === WSL_SCAN_ESCAPED_STATUS) {
      throw new WslScanEscapedError('escaped');
    }
    throw error;
  }
}

function isInsideLinux(rootReal: string, candidate: string): boolean {
  if (rootReal === '/') return candidate.startsWith('/');
  return candidate === rootReal || candidate.startsWith(`${rootReal}/`);
}

function decodeBase64Utf8(value: string): string {
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

/** Parsed native WSL scan: listing plus the `find` exit status (non-zero means partial output). */
export interface WslScanParseResult extends ExplorerListResultData {
  readonly findStatus: number;
}

/**
 * Parses {@link WSL_SCAN_SCRIPT} output. Throws `path_denied` when the canonical target is not
 * inside the canonical root, and a plain error when the output is incomplete. Applies the same
 * `.gitignore` policy as the local scan, classifies links to folders as folders only when their
 * real target is inside the root, and never reports lookahead children for linked folders.
 */
export function parseWslScanOutput(
  output: string,
  baseRel: string,
  depth: 1 | 2,
  includeIgnored: boolean,
): WslScanParseResult {
  let rootReal: string | null = null;
  let targetReal: string | null = null;
  let findStatus: number | null = null;
  const ancestorIgnores: Array<{ rel: string; content: string }> = [];
  const childIgnores = new Map<string, string>();
  const linkTargets = new Map<string, string>();
  const rawEntries: Array<{ y: string; yTarget: string; size: number; sub: string }> = [];

  for (const record of output.split('\0')) {
    const rec = record.replace(/^\r?\n/, '');
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const tag = rec.slice(0, tab);
    const rest = rec.slice(tab + 1);
    if (tag === 'R') rootReal = rest;
    else if (tag === 'T') targetReal = rest;
    else if (tag === 'S') findStatus = Number.parseInt(rest, 10);
    else if (tag === 'G' || tag === 'C' || tag === 'L') {
      const sep = rest.lastIndexOf('\t');
      if (sep < 0) continue;
      const key = rest.slice(0, sep);
      const value = rest.slice(sep + 1);
      if (tag === 'G') ancestorIgnores.push({ rel: key, content: decodeBase64Utf8(value) });
      else if (tag === 'C') {
        const child = key.endsWith('/.gitignore') ? key.slice(0, -'/.gitignore'.length) : '';
        if (child && !child.includes('/')) childIgnores.set(child, decodeBase64Utf8(value));
      } else if (value.startsWith('/')) linkTargets.set(key, value);
    } else if (tag === 'E') {
      const parts = rest.split('\t');
      if (parts.length < 4) continue;
      rawEntries.push({
        y: parts[0] ?? '',
        yTarget: parts[1] ?? '',
        size: Number.parseInt(parts[2] ?? '0', 10),
        sub: parts.slice(3).join('\t'),
      });
    }
  }

  if (rootReal === null || targetReal === null) throw new Error('incomplete WSL scan');
  if (!isInsideLinux(rootReal, targetReal)) throw new WorktreeBrokerError('path_denied');
  if (findStatus === null || !Number.isFinite(findStatus)) throw new Error('incomplete WSL scan');

  const baseRules: GitignoreRule[] = [];
  if (!includeIgnored) {
    // Root first, then each contained ancestor down to the target, as Git applies them.
    const ordered = [...ancestorIgnores].sort(
      (a, b) => (a.rel ? a.rel.split('/').length : 0) - (b.rel ? b.rel.split('/').length : 0),
    );
    for (const { rel, content } of ordered) baseRules.push(...parseGitignore(content, rel));
  }

  const topEntries: ExplorerEntry[] = [];
  const childrenMap = new Map<string, ExplorerEntry[]>();
  const realDirs = new Set<string>();
  const ignoredTop = new Set<string>();

  const classify = (y: string, yTarget: string, sub: string): boolean => {
    if (y === 'd') return true;
    if (y !== 'l' || yTarget !== 'd') return false;
    const real = linkTargets.get(sub);
    return real !== undefined && isInsideLinux(rootReal ?? '/', real);
  };

  // Depth-1 entries first so parent ignore decisions are known before their children.
  const sorted = rawEntries
    .map((e) => ({ ...e, segments: e.sub.replace(/^\/+/, '').split('/').filter(Boolean) }))
    .filter((e) => e.segments.length > 0 && e.segments.length <= depth)
    .sort((a, b) => a.segments.length - b.segments.length);

  for (const raw of sorted) {
    const { segments } = raw;
    if (!includeIgnored && segments.some((seg) => SKIPPED_DIRS.has(seg))) continue;
    const name = segments[segments.length - 1] ?? '';
    const sub = segments.join('/');
    const isDir = classify(raw.y, raw.yTarget, sub);
    const isLink = raw.y === 'l';
    const fullRel = toForwardRel(baseRel, sub);
    const entry: ExplorerEntry = {
      name,
      relPath: fullRel,
      isDir,
      sizeBytes: isDir || isLink ? 0 : Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0,
    };

    if (segments.length === 1) {
      if (!includeIgnored && isIgnoredByRules(fullRel, isDir, baseRules)) {
        ignoredTop.add(name);
        continue;
      }
      if (isDir && raw.y === 'd') realDirs.add(name);
      topEntries.push(entry);
    } else if (depth >= 2 && segments.length === 2) {
      const parentName = segments[0] ?? '';
      if (ignoredTop.has(parentName)) continue;
      if (!includeIgnored) {
        const parentRel = toForwardRel(baseRel, parentName);
        const childContent = childIgnores.get(parentName);
        const rules = childContent
          ? [...baseRules, ...parseGitignore(childContent, parentRel)]
          : baseRules;
        if (isIgnoredByRules(fullRel, isDir, rules)) continue;
      }
      const parentRel = toForwardRel(baseRel, parentName);
      const bucket = childrenMap.get(parentRel) ?? [];
      bucket.push(entry);
      childrenMap.set(parentRel, bucket);
    }
  }

  topEntries.sort(compareEntriesNatural);
  const entries = topEntries.slice(0, MAX_EXPLORER_ENTRIES);
  if (depth < 2) {
    return { entries, findStatus };
  }

  const childrenByDir: Record<string, ExplorerEntry[]> = {};
  let lookaheadCount = 0;
  for (const entry of entries) {
    // Linked folders are not descended by `find`, so their children are fetched on demand.
    if (!entry.isDir || !realDirs.has(entry.name)) continue;
    if (lookaheadCount >= MAX_LOOKAHEAD_DIRS) break;
    lookaheadCount += 1;
    const childList = childrenMap.get(entry.relPath) ?? [];
    childList.sort(compareEntriesNatural);
    childrenByDir[entry.relPath] = childList.slice(0, MAX_EXPLORER_ENTRIES);
  }
  return { entries, childrenByDir, findStatus };
}

function listWslDirectory(
  classified: { readonly distro: string; readonly linuxPath: string },
  cleanRel: string,
  depth: 1 | 2,
  includeIgnored: boolean,
  execWsl: WslScanExec,
): ExplorerListResultData {
  const linuxRoot = classified.linuxPath.replace(/\/+$/, '') || '/';
  const linuxTarget = cleanRel ? `${linuxRoot === '/' ? '' : linuxRoot}/${cleanRel}` : linuxRoot;
  const ancestorRels = cleanRel ? [...ancestorRelsOf(cleanRel).slice(1), cleanRel] : [];

  const runOnce = (d: 1 | 2): WslScanParseResult => {
    let output: string;
    try {
      output = execWsl({
        distro: classified.distro,
        linuxRoot,
        linuxTarget,
        depth: d,
        ancestorRels,
      });
    } catch (error) {
      if (error instanceof WslScanEscapedError) throw new WorktreeBrokerError('path_denied');
      throw error;
    }
    return parseWslScanOutput(output, cleanRel, d, includeIgnored);
  };

  if (depth === 2) {
    try {
      const result = runOnce(2);
      if (result.findStatus === 0) {
        return { entries: result.entries, childrenByDir: result.childrenByDir ?? {} };
      }
    } catch (error) {
      if (error instanceof WorktreeBrokerError) throw error;
      // Lookahead failed (unreadable child, output cap, timeout): fall back to depth 1 below.
    }
  }
  const result = runOnce(1);
  if (result.findStatus !== 0) throw new Error('WSL scan failed');
  return { entries: result.entries };
}

/**
 * Lists a directory strictly contained inside `rootPath`, optionally performing a single-IPC
 * 2-level lookahead (`depth: 2`) that also returns immediate children of subdirectories so
 * expanding a collapsed folder is a 0ms cache hit.
 *
 * @primitive listWorktreeDirectoryWithLookahead
 * @invariants
 * - Strictly enforces real-path containment: local roots via `resolveContainedPath`; native WSL2
 *   scans canonicalize root and target with `realpath -e` inside the distro and refuse
 *   (`path_denied`) a target that resolves outside the root (e.g. through an intermediate link).
 * - Sorts directories first, then files, with natural numeric ordering (`localeCompare(..., { numeric: true })`).
 * - Skips `.git` and `node_modules` and applies `.gitignore` rules from the root, every ancestor
 *   and the listed folder in order (last match wins, so `!keep.log` re-includes), identically for
 *   direct and lookahead listings and for local and WSL2 scans, unless `includeIgnored` is set.
 * - Reads a `.gitignore` only when it is a regular file (never a link) of at most 1 MiB.
 * - Links to folders whose real target is inside the root are folders (expandable); links that
 *   leave the root are listed as size-0 non-folders.
 * - For WSL2 UNC workspaces (`\\wsl$\...` / `\\wsl.localhost\...`) on Windows (or injected `wslExec`),
 *   runs one native `wsl.exe -d <distro> --exec sh -c` scan; when the depth-2 scan fails (an
 *   unreadable child, the 4 MiB output cap, a timeout) it retries at depth 1 and returns the
 *   parent without lookahead instead of failing.
 * - Caps entries at `500` per directory and lookahead subdirectories at `64`.
 * @consumers `WorkspaceService` (`explorer.list`), `FileExplorerPane`
 */
export function listWorktreeDirectoryWithLookahead(
  rootPath: string,
  relPath = '',
  options: ListWorktreeOptions = {},
): ExplorerListResultData {
  const depth: 1 | 2 = options.depth === 2 ? 2 : 1;
  const includeIgnored = options.includeIgnored === true;
  // No trimming: names may legitimately end in spaces (`report.txt ` next to `report.txt`).
  const cleanRel = relPath.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');

  // Check WSL2 path classification first so Windows hosts scan natively inside WSL2.
  let classified: ReturnType<typeof classifyPath> | null = null;
  try {
    classified = classifyPath(rootPath);
  } catch {
    classified = null;
  }

  if (classified?.kind === 'wsl' && (process.platform === 'win32' || options.wslExec)) {
    if (cleanRel.split('/').some((seg) => seg === '..' || seg === '.')) {
      throw new WorktreeBrokerError('path_denied');
    }
    return listWslDirectory(
      classified,
      cleanRel,
      depth,
      includeIgnored,
      options.wslExec ?? defaultWslScanExec,
    );
  }

  const target = resolveContainedPath(rootPath, cleanRel || '.', { exact: true });
  const inherited: GitignoreRule[] = [];
  if (!includeIgnored) {
    for (const ancestor of ancestorRelsOf(cleanRel)) {
      inherited.push(...loadLocalRules(rootPath, ancestor));
    }
  }
  const { entries, rules } = scanSingleLocalDir(
    rootPath,
    target,
    cleanRel,
    includeIgnored,
    inherited,
  );

  if (depth < 2) {
    return { entries };
  }

  const childrenByDir: Record<string, ExplorerEntry[]> = {};
  let lookaheadCount = 0;
  for (const entry of entries) {
    if (!entry.isDir) continue;
    if (lookaheadCount >= MAX_LOOKAHEAD_DIRS) break;
    lookaheadCount += 1;
    try {
      const childTarget = resolveContainedPath(rootPath, entry.relPath, { exact: true });
      const { entries: childEntries } = scanSingleLocalDir(
        rootPath,
        childTarget,
        entry.relPath,
        includeIgnored,
        rules,
      );
      childrenByDir[entry.relPath] = childEntries;
    } catch {
      // Unreadable or symlink-escaped child directory: omit from lookahead so clicking retries cleanly.
    }
  }

  return { entries, childrenByDir };
}

/**
 * Lists one directory strictly contained inside `rootPath` (enforced via `resolveContainedPath`),
 * skipping `.git` / `node_modules` and capping at 500 entries.
 */
export function listWorktreeDirectory(rootPath: string, relPath = ''): ExplorerEntry[] {
  return listWorktreeDirectoryWithLookahead(rootPath, relPath, { depth: 1 }).entries;
}

/**
 * Reads a bounded UTF-8 file preview strictly inside `rootPath` (up to 256 KiB).
 * Binary files containing NUL bytes return `{ isBinary: true, content: '' }`.
 */
export function readWorktreeFilePreview(
  rootPath: string,
  relPath: string,
): {
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly content: string;
} {
  if (!relPath.trim()) {
    throw new WorktreeBrokerError('path_denied');
  }
  // Exact first, so `report.txt ` and `report.txt` stay distinct files; a hand-typed path with
  // stray surrounding whitespace that names nothing exactly still resolves trimmed.
  let resolved: string;
  try {
    resolved = resolveContainedPath(rootPath, relPath, { exact: true });
    statSync(resolved);
  } catch (error) {
    if (relPath === relPath.trim()) throw error;
    resolved = resolveContainedPath(rootPath, relPath);
  }
  const st = statSync(resolved);
  if (!st.isFile()) {
    throw new WorktreeBrokerError('path_denied');
  }
  const toRead = Math.min(st.size, MAX_PREVIEW_BYTES);
  const buf = Buffer.alloc(toRead);
  const fd = openSync(resolved, 'r');
  try {
    let offset = 0;
    while (offset < toRead) {
      const readNow = readSync(fd, buf, offset, toRead - offset, offset);
      if (readNow <= 0) break;
      offset += readNow;
    }
    const slice = buf.subarray(0, offset);
    if (slice.includes(0)) {
      return { isBinary: true, truncated: st.size > MAX_PREVIEW_BYTES, content: '' };
    }
    return {
      isBinary: false,
      truncated: st.size > MAX_PREVIEW_BYTES,
      content: slice.toString('utf8'),
    };
  } finally {
    closeSync(fd);
  }
}
