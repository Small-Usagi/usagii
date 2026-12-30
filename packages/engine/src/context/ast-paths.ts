import { readdir } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { ToolManager } from '../tools/tool-manager';

/**
 * @primitive ast-paths
 * @invariants
 * - All resolved paths are verified to remain inside `worktreeRoot` (no `..` or absolute escape).
 * - Directory walks skip `.git`, `node_modules`, and symlinks and bound traversal to 20,000 entries / depth 16.
 * @consumers `AstWorkingSetLedger`
 */

const FILE_EXT_PATH_RE =
  /(?:[A-Za-z]:\\|\/)?(?:[A-Za-z0-9_.-]+[\\/])*[A-Za-z0-9_.-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|rs|py|go|json|md|sql|css)\b/g;

export function extractCandidatePaths(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(FILE_EXT_PATH_RE)) {
    const raw = m[0]?.trim();
    if (raw) found.add(raw);
  }
  return [...found];
}

/** Bare file name, glob metacharacters included (`[id].tsx`); anything with a separator is not. */
const BARE_FILE_NAME_RE = /^[\w.\-*?[\]{}!]+$/;

/** Escapes glob metacharacters, and the backslash itself, so `rg --glob` matches the literal name, not a pattern. */
function escapeGlobLiteral(name: string): string {
  return name.replace(/[\\*?[\]{}!]/g, '\\$&');
}

export async function locateTouchedPath(root: string, path: string): Promise<string> {
  if (!BARE_FILE_NAME_RE.test(path) || (await Bun.file(resolve(root, path)).exists())) return path;

  try {
    let remaining = 20_000;
    const matches: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (matches.length > 1 || remaining-- <= 0 || depth > 16) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
      if (!entries) return;
      for (const entry of entries) {
        if (matches.length > 1 || remaining-- <= 0) return;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (entry.name === '.git' || entry.name === 'node_modules') continue;
          await walk(resolve(dir, entry.name), depth + 1);
        } else if (entry.isFile() && entry.name === path) {
          matches.push(relative(root, resolve(dir, entry.name)).replaceAll('\\', '/'));
        }
      }
    };
    await walk(resolve(root), 0);
    if (matches.length === 1) return matches[0] ?? path;
    if (matches.length > 1) return path;
  } catch {
    // Fall through to the existing ripgrep lookup.
  }

  const rg = ToolManager.resolveRipgrep();
  if (!rg) return path;
  try {
    const process = Bun.spawn(
      [rg, '--no-config', '--files', '--sort', 'path', '--glob', escapeGlobLiteral(path)],
      {
        cwd: root,
        stdout: 'pipe',
        stderr: 'ignore',
        signal: AbortSignal.timeout(350),
      },
    );
    const result = (await new Response(process.stdout).text()).trim().split(/\r?\n/);
    return (await process.exited) === 0 && result.length === 1 && result[0] ? result[0] : path;
  } catch {
    return path;
  }
}

export function resolveInsideWorktree(
  worktreeRoot: string,
  rawPath: string,
): { abs: string; rel: string } | null {
  const resolvedRoot = resolve(worktreeRoot);
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(resolvedRoot, rawPath);
  const rel = relative(resolvedRoot, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return null;
  }
  return { abs, rel: rel.replaceAll('\\', '/') };
}

export function extractToolPayloadPaths(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ['path', 'filePath', 'file_path', 'targetPath']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim()) out.push(val.trim());
  }
  for (const arrKey of ['paths', 'files', 'matchedFiles']) {
    const arr = payload[arrKey];
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (typeof entry === 'string' && entry.trim()) out.push(entry.trim());
      }
    }
  }
  if (Array.isArray(payload.matches)) {
    for (const entry of payload.matches) {
      if (typeof entry === 'object' && entry !== null) {
        const rec = entry as Record<string, unknown>;
        const p = rec.path ?? rec.filePath ?? rec.file;
        if (typeof p === 'string' && p.trim()) out.push(p.trim());
      }
    }
  }
  const textFields = [
    typeof payload.toolName === 'string' ? payload.toolName : '',
    typeof payload.title === 'string' ? payload.title : '',
    typeof payload.summary === 'string' ? payload.summary : '',
    typeof payload.patch === 'string' ? payload.patch : '',
  ].join(' ');
  out.push(...extractCandidatePaths(textFields));
  return [...new Set(out)];
}

/** Formats a single file's tracked symbol ranges for the working-set summary. */
export function formatSingleFileOutline(
  displayPath: string,
  symbols: readonly {
    readonly name: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly signature?: string;
  }[],
): string {
  if (symbols.length === 0) return `- ${displayPath}`;
  const preview = symbols
    .slice(0, 8)
    .map((s) => `${s.signature || s.name} [L${s.startLine}-${s.endLine}]`)
    .join(', ');
  const more = symbols.length > 8 ? ` (+${symbols.length - 8})` : '';
  return `- ${displayPath}: ${preview}${more}`;
}

/** Finds the narrowest symbol spanning `startLine` and formats its label. */
export function findBestHunkSymbol(
  symbols: readonly {
    readonly name: string;
    readonly startLine: number;
    readonly endLine: number;
  }[],
  startLine: number,
): string | null {
  let best: { readonly name: string; readonly startLine: number; readonly endLine: number } | null =
    null;
  for (const sym of symbols) {
    if (startLine >= sym.startLine && startLine <= sym.endLine) {
      if (!best || sym.endLine - sym.startLine < best.endLine - best.startLine) best = sym;
    }
  }
  return best ? `${best.name} [L${best.startLine}-${best.endLine}]` : null;
}
