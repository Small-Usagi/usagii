import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ExplorerEntry } from '@usagii/shared';
import { resolveContainedPath, WorktreeBrokerError } from '../acp/worktree-broker';
import { classifyPath } from '../wsl/paths';

const SKIPPED_DIRS = new Set(['.git', 'node_modules']);
const MAX_EXPLORER_ENTRIES = 500;
const MAX_LOOKAHEAD_DIRS = 64;
const MAX_PREVIEW_BYTES = 262_144;
const WSL_SCAN_TIMEOUT_MS = 4_000;

export interface ExplorerListResultData {
  readonly entries: ExplorerEntry[];
  readonly childrenByDir?: Record<string, ExplorerEntry[]>;
}

export type WslScanExec = (distro: string, linuxTarget: string, depth: 1 | 2) => string;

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

function loadGitignorePatterns(dirAbsPath: string): readonly string[] {
  const ignorePath = join(dirAbsPath, '.gitignore');
  if (!existsSync(ignorePath)) return [];
  try {
    const raw = readFileSync(ignorePath, 'utf8');
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('!'));
  } catch {
    return [];
  }
}

function matchesSimpleIgnore(name: string, isDir: boolean, patterns: readonly string[]): boolean {
  for (const raw of patterns) {
    const dirOnly = raw.endsWith('/');
    if (dirOnly && !isDir) continue;
    const pat = (dirOnly ? raw.slice(0, -1) : raw).replace(/^\/+/, '');
    if (!pat || pat.includes('/')) continue;
    if (pat === name) return true;
    if (pat.startsWith('*.') && name.endsWith(pat.slice(1))) return true;
  }
  return false;
}

function scanSingleLocalDir(
  targetAbs: string,
  baseRel: string,
  includeIgnored: boolean,
  inheritedPatterns: readonly string[],
): { readonly entries: ExplorerEntry[]; readonly ignorePatterns: readonly string[] } {
  const localPatterns = includeIgnored ? [] : loadGitignorePatterns(targetAbs);
  const allPatterns =
    localPatterns.length > 0 ? [...inheritedPatterns, ...localPatterns] : inheritedPatterns;
  const rawEntries = readdirSync(targetAbs, { withFileTypes: true });
  const mapped: ExplorerEntry[] = [];

  for (const entry of rawEntries) {
    if (!includeIgnored && SKIPPED_DIRS.has(entry.name)) continue;
    const childRel = toForwardRel(baseRel, entry.name);
    const full = join(targetAbs, entry.name);
    let isDir = entry.isDirectory();
    let sizeBytes = 0;
    try {
      const st = statSync(full);
      isDir = st.isDirectory();
      sizeBytes = isDir ? 0 : st.size;
    } catch {
      continue;
    }
    if (!includeIgnored && matchesSimpleIgnore(entry.name, isDir, allPatterns)) continue;
    mapped.push({
      name: entry.name,
      relPath: childRel,
      isDir,
      sizeBytes,
    });
  }

  mapped.sort(compareEntriesNatural);
  return {
    entries: mapped.slice(0, MAX_EXPLORER_ENTRIES),
    ignorePatterns: allPatterns,
  };
}

/**
 * Runs a fast native directory scan inside WSL2 (`wsl.exe -d <distro> --exec find ...`) so
 * Windows never walks `\\wsl$\...` over 9P one `statSync` at a time.
 */
function defaultWslScanExec(distro: string, linuxTarget: string, depth: 1 | 2): string {
  const stdout = execFileSync(
    'wsl.exe',
    [
      '-d',
      distro,
      '--exec',
      'find',
      linuxTarget,
      '-mindepth',
      '1',
      '-maxdepth',
      String(depth),
      '-not',
      '-path',
      '*/.git',
      '-not',
      '-path',
      '*/.git/*',
      '-not',
      '-path',
      '*/node_modules',
      '-not',
      '-path',
      '*/node_modules/*',
      '-printf',
      '%y\\t%s\\t%P\\n',
    ],
    {
      encoding: 'utf8',
      timeout: WSL_SCAN_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return stdout;
}

function parseWslFindOutput(
  output: string,
  baseRel: string,
  depth: 1 | 2,
  includeIgnored: boolean,
): ExplorerListResultData {
  const topEntries: ExplorerEntry[] = [];
  const childrenMap = new Map<string, ExplorerEntry[]>();

  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const kindChar = parts[0];
    const sizeNum = Number.parseInt(parts[1] ?? '0', 10);
    const subRel = (parts.slice(2).join('\t') ?? '').replace(/^\/+/, '');
    if (!subRel) continue;
    const segments = subRel.split('/').filter(Boolean);
    if (segments.length === 0 || segments.length > depth) continue;
    const name = segments[segments.length - 1] ?? '';
    if (!includeIgnored && segments.some((seg) => SKIPPED_DIRS.has(seg))) continue;

    const isDir = kindChar === 'd';
    const fullRel = toForwardRel(baseRel, segments.join('/'));
    const entry: ExplorerEntry = {
      name,
      relPath: fullRel,
      isDir,
      sizeBytes: isDir ? 0 : Number.isFinite(sizeNum) && sizeNum >= 0 ? sizeNum : 0,
    };

    if (segments.length === 1) {
      topEntries.push(entry);
    } else if (depth >= 2 && segments.length === 2) {
      const parentRel = toForwardRel(baseRel, segments[0] ?? '');
      const bucket = childrenMap.get(parentRel) ?? [];
      bucket.push(entry);
      childrenMap.set(parentRel, bucket);
    }
  }

  topEntries.sort(compareEntriesNatural);
  const entries = topEntries.slice(0, MAX_EXPLORER_ENTRIES);
  if (depth < 2) {
    return { entries };
  }

  const childrenByDir: Record<string, ExplorerEntry[]> = {};
  let lookaheadCount = 0;
  for (const entry of entries) {
    if (!entry.isDir) continue;
    if (lookaheadCount >= MAX_LOOKAHEAD_DIRS) break;
    lookaheadCount += 1;
    const childList = childrenMap.get(entry.relPath) ?? [];
    childList.sort(compareEntriesNatural);
    childrenByDir[entry.relPath] = childList.slice(0, MAX_EXPLORER_ENTRIES);
  }
  return { entries, childrenByDir };
}

/**
 * Lists a directory strictly contained inside `rootPath` (enforced via `resolveContainedPath`),
 * optionally performing a single-IPC 2-level lookahead (`depth: 2`) that also returns immediate
 * children of subdirectories so expanding a collapsed folder is a 0ms cache hit.
 *
 * @primitive listWorktreeDirectoryWithLookahead
 * @invariants
 * - Strictly enforces `rootPath` containment via `resolveContainedPath` (never escapes worktree).
 * - Sorts directories first, then files, with natural numeric ordering (`localeCompare(..., { numeric: true })`).
 * - Skips `.git` and `node_modules` (plus simple `.gitignore` rules) unless `includeIgnored` is set.
 * - For WSL2 UNC workspaces (`\\wsl$\...` / `\\wsl.localhost\...`) on Windows (or injected `wslExec`),
 *   runs a native `wsl.exe -d <distro> --exec find` scan inside WSL2 instead of slow 9P walks.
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
  const cleanRel = relPath
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '');

  // Check WSL2 path classification first so Windows hosts scan natively inside WSL2.
  let classified: ReturnType<typeof classifyPath> | null = null;
  try {
    classified = classifyPath(rootPath);
  } catch {
    classified = null;
  }

  if (classified?.kind === 'wsl' && (process.platform === 'win32' || options.wslExec)) {
    if (cleanRel.split('/').some((seg) => seg === '..')) {
      throw new WorktreeBrokerError('path_denied');
    }
    const baseLinux = classified.linuxPath.replace(/\/+$/, '') || '/';
    const targetLinux = cleanRel ? `${baseLinux}/${cleanRel}` : baseLinux;
    const execWsl = options.wslExec ?? defaultWslScanExec;
    const output = execWsl(classified.distro, targetLinux, depth);
    return parseWslFindOutput(output, cleanRel, depth, includeIgnored);
  }

  const target = cleanRel
    ? resolveContainedPath(rootPath, cleanRel)
    : resolveContainedPath(rootPath, '.');
  const rootIgnore = includeIgnored
    ? []
    : loadGitignorePatterns(resolveContainedPath(rootPath, '.'));
  const { entries, ignorePatterns } = scanSingleLocalDir(
    target,
    cleanRel,
    includeIgnored,
    rootIgnore,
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
      const childTarget = resolveContainedPath(rootPath, entry.relPath);
      const { entries: childEntries } = scanSingleLocalDir(
        childTarget,
        entry.relPath,
        includeIgnored,
        ignorePatterns,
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
  const resolved = resolveContainedPath(rootPath, relPath);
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
