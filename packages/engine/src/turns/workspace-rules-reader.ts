import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

/**
 * @primitive workspace-rules-reader
 * @invariants
 * - Reads bounded regular UTF-8 files contained inside their realpath root.
 * - `readGlobalRulesText` prefers `~/.usagii/<entry>` (even when oversized) before falling back
 *   to legacy `~/.uraura/<entry>`, and never throws.
 * @consumers `DurableChatService`, `packages/engine/test/global-rules-legacy.test.ts`
 */

/** Outcome of one bounded read: the text, a regular file over the cap, or no usable file. */
type BoundedTextResult =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'unavailable' };

export async function readBoundedText(
  root: string,
  entry: string,
  maxBytes: number,
): Promise<BoundedTextResult> {
  try {
    const directory = await realpath(root);
    const path = await realpath(join(directory, entry));
    const inside = relative(directory, path);
    if (
      !inside ||
      isAbsolute(inside) ||
      inside === '..' ||
      inside.startsWith('../') ||
      inside.startsWith('..\\')
    ) {
      return { kind: 'unavailable' };
    }
    const file = Bun.file(path);
    const info = await file.stat();
    if (!info.isFile()) return { kind: 'unavailable' };
    if (info.size > maxBytes) return { kind: 'oversized' };
    return { kind: 'text', text: await file.text() };
  } catch {
    return { kind: 'unavailable' };
  }
}

export async function boundedWorkspaceText(
  root: string,
  entry: string,
  maxBytes: number,
): Promise<string> {
  const result = await readBoundedText(root, entry, maxBytes);
  return result.kind === 'text' ? result.text : '';
}

/**
 * @primitive readGlobalRulesText
 * @invariants Reads the global rules file `entry` (relative, e.g. `AGENTS.md` or
 * `harnesses/<id>/AGENTS.md`) from `~/.usagii` in a single attempt (no exists-then-read race):
 * realpath-contained inside `~/.usagii`, a regular file, at most `maxBytes`. A regular `~/.usagii`
 * file over the cap still wins and yields `''` (the new location is authoritative). On any other
 * failure (missing, a directory, escaping the root, read error) it falls back to the pre-rename
 * `~/.uraura/<entry>` under the same rules. Never throws; yields `''` when neither is usable.
 * @consumers `DurableChatService` (global and per-harness AGENTS.md rules),
 * `packages/engine/test/global-rules-legacy.test.ts`
 */
export async function readGlobalRulesText(
  entry: string,
  maxBytes: number,
  home: string = homedir(),
): Promise<string> {
  const current = await readBoundedText(join(home, '.usagii'), entry, maxBytes);
  if (current.kind === 'text') return current.text;
  if (current.kind === 'oversized') return '';
  return boundedWorkspaceText(join(home, '.uraura'), entry, maxBytes);
}

export function parseContextWindow(value: string | number | null | undefined): number | undefined {
  if (typeof value === 'number') return value;
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)([KM])?$/i);
  if (!match) return undefined;
  const suffix = match[2]?.toUpperCase();
  return Math.floor(Number(match[1]) * (suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1));
}
