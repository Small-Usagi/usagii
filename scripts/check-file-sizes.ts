import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collectFiles, toPosixRelative } from './check-ui-tokens';

/**
 * File-size ratchet. A source file may have at most `MAX_LINES` lines. Files that were already larger are
 * listed in `file-size-baseline.json` with their ceiling, which may only go down:
 *   bun run check:file-sizes                     exit 1 when a file is over its limit
 *   bun run check:file-sizes --update-ratchet    lower or drop ceilings after a file shrank
 * Raising a ceiling or adding a file is a deliberate edit of the JSON, so it shows up in review.
 */
export const MAX_LINES = 500;

export type LineCounts = Readonly<Record<string, number>>;

export interface SizeReport {
  violations: string[];
  /** Baselined files now below their ceiling (or gone), which `--update-ratchet` would lock in. */
  shrunk: string[];
}

const BASELINE_PATH = 'scripts/file-size-baseline.json';
const CHECKED_RE = /^(?:packages\/[^/]+|src-tauri)\/src\/.+\.(?:tsx?|rs|css)$/;
const EXCLUDED_RE =
  /^packages\/ui\/src\/i18n\/locales\/|\/baml_client\/|\.generated\.|\/(?:__tests__|tests?|__fixtures__|fixtures)\/|\.(?:test|spec)\.|\/tests\.rs$/;

export function isCheckedFile(file: string): boolean {
  return CHECKED_RE.test(file) && !EXCLUDED_RE.test(file);
}

/** Lines in the file; in Rust, without top-level `#[cfg(test)] mod … { … }` blocks (rustfmt layout). */
export function countLines(file: string, content: string): number {
  if (content.length === 0) return 0;
  const lines = content.replace(/\n$/, '').split('\n');
  if (!file.endsWith('.rs')) return lines.length;
  let count = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (
      (lines[i] ?? '').startsWith('#[cfg(test)]') &&
      /^(?:pub(?:\([^)]*\))? )?mod \w+ \{/.test(lines[i + 1] ?? '')
    ) {
      const end = lines.findIndex((line, index) => index > i && line.startsWith('}'));
      if (end !== -1) {
        i = end;
        continue;
      }
    }
    count += 1;
  }
  return count;
}

export function checkSizes(sizes: LineCounts, baseline: LineCounts): SizeReport {
  const violations: string[] = [];
  const shrunk: string[] = [];
  for (const [file, lines] of Object.entries(sizes)) {
    const ceiling = baseline[file];
    if (ceiling === undefined) {
      if (lines > MAX_LINES) {
        violations.push(
          `${file} [max-file-lines] ${lines} lines; the limit is ${MAX_LINES}. Split it.`,
        );
      }
    } else if (lines > Math.max(ceiling, MAX_LINES)) {
      violations.push(
        `${file} [file-size-ratchet] ${lines} lines; its ceiling is ${ceiling}. Move code out instead of adding to it.`,
      );
    }
  }
  for (const [file, ceiling] of Object.entries(baseline)) {
    const lines = sizes[file];
    if (lines === undefined) shrunk.push(`${file} is gone`);
    else if (lines < ceiling) shrunk.push(`${file} ${ceiling} -> ${lines}`);
  }
  return { violations, shrunk };
}

/** The baseline with every ceiling lowered to the current size; never raises one and never adds a file. */
export function lowerBaseline(sizes: LineCounts, baseline: LineCounts): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [file, ceiling] of Object.entries(baseline)) {
    const lines = sizes[file];
    if (lines !== undefined && lines > MAX_LINES) next[file] = Math.min(lines, ceiling);
  }
  return next;
}

export function measureSizes(rootDir: string): Record<string, number> {
  const sizes: Record<string, number> = {};
  for (const dir of ['packages/engine/src', 'packages/shared/src', 'packages/ui/src']) {
    measureInto(sizes, rootDir, dir);
  }
  measureInto(sizes, rootDir, 'src-tauri/src');
  return sizes;
}

function measureInto(sizes: Record<string, number>, rootDir: string, dir: string): void {
  for (const path of collectFiles(join(rootDir, dir), ['.ts', '.tsx', '.rs', '.css'])) {
    const file = toPosixRelative(rootDir, path);
    if (isCheckedFile(file)) sizes[file] = countLines(file, readFileSync(path, 'utf8'));
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const rootFlag = args.indexOf('--root');
  const rootDir = resolve(rootFlag === -1 ? process.cwd() : (args[rootFlag + 1] ?? '.'));
  const baselinePath = join(rootDir, BASELINE_PATH);
  const baseline = existsSync(baselinePath)
    ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, number>)
    : {};
  const sizes = measureSizes(rootDir);
  const { violations, shrunk } = checkSizes(sizes, baseline);

  if (args.includes('--update-ratchet')) {
    writeFileSync(baselinePath, `${JSON.stringify(lowerBaseline(sizes, baseline), null, 2)}\n`);
    for (const line of shrunk) console.log(`locked in: ${line}`);
  } else if (shrunk.length > 0) {
    console.log('Smaller than the baseline; run `bun run check:file-sizes --update-ratchet`:');
    for (const line of shrunk) console.log(`  ${line}`);
  }
  for (const line of violations) console.error(line);
  process.exit(violations.length > 0 ? 1 : 0);
}
