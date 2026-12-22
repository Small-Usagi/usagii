/** Lines of unchanged context around every hunk (`-U3`). */
const CONTEXT_LINES = 3;
/** Edit distance (inserted + deleted lines) past which the search stops and callers send full text. */
const MAX_EDIT_DISTANCE = 400;
export const LINE_DIFF_MAX_LINES = 4_000;
const NO_EOF_NEWLINE = '\n\\ No newline at end of file';

interface EditOp {
  readonly kind: ' ' | '-' | '+';
  readonly line: string;
}

/**
 * Splits into lines without their `\n`. For whole files, a last line without a trailing newline
 * carries git's marker, so adding or removing only that newline is still a visible change.
 */
function toLines(text: string, markMissingEofNewline: boolean): string[] {
  if (text.length === 0) return [];
  const lines = text.split('\n');
  if (!markMissingEofNewline) return lines;
  if (lines.at(-1) === '') lines.pop();
  else lines.push(`${lines.pop() ?? ''}${NO_EOF_NEWLINE}`);
  return lines;
}

/** Greedy Myers shortest edit script; `null` once the distance exceeds the cap. */
function shortestEdit(a: readonly string[], b: readonly string[]): EditOp[] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ kind: '+', line }));
  if (m === 0) return a.map((line) => ({ kind: '-', line }));
  if (Math.abs(n - m) > MAX_EDIT_DISTANCE) return null;

  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  /** `trace[d]` holds diagonals `-d..d` as they were before step `d`. */
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down =
        k === -d || (k !== d && (v[offset + k - 1] as number) < (v[offset + k + 1] as number));
      let x = down ? (v[offset + k + 1] as number) : (v[offset + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;

  const ops: EditOp[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const row = trace[d] as Int32Array;
    const at = (diagonal: number): number => row[diagonal + d + 1] as number;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ kind: ' ', line: a[x] as string });
    }
    if (down) {
      y -= 1;
      ops.push({ kind: '+', line: b[y] as string });
    } else {
      x -= 1;
      ops.push({ kind: '-', line: a[x] as string });
    }
  }
  while (x > 0) {
    x -= 1;
    ops.push({ kind: ' ', line: a[x] as string });
  }
  return ops.reverse();
}

/**
 * @primitive buildUnifiedLineDiff (`packages/engine/src/tools/line-diff.ts`)
 * @invariants
 * - Pure in-process TypeScript: no subprocess, no Git, no I/O, so untracked files, dirty worktrees,
 *   Windows and WSL2 behave the same.
 * - Emits a `-U3` unified diff with one hunk per separate change. `firstLine` shifts hunk line
 *   numbers so a ranged read reports file line numbers.
 * - Bounded: returns `null` (send the full text) past `LINE_DIFF_MAX_LINES` lines on either side or
 *   an edit distance of 400 lines.
 * - Whole files carry git's `\ No newline at end of file` marker; ranged slices never do.
 * @consumers `SessionReadHashTracker`, `packages/engine/test/read-hashes.test.ts`
 */
export function buildUnifiedLineDiff(input: {
  readonly previous: string;
  readonly next: string;
  readonly path: string;
  /** Set for a ranged read: the 1-based file line the slice starts at. */
  readonly firstLine?: number;
}): string | null {
  const wholeFile = input.firstLine === undefined;
  const a = toLines(input.previous, wholeFile);
  const b = toLines(input.next, wholeFile);
  if (a.length > LINE_DIFF_MAX_LINES || b.length > LINE_DIFF_MAX_LINES) return null;

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const middle = shortestEdit(
    a.slice(prefix, a.length - suffix),
    b.slice(prefix, b.length - suffix),
  );
  if (!middle) return null;

  // Only the context next to the changed middle can appear in a hunk.
  const lead = Math.min(prefix, CONTEXT_LINES);
  const tail = Math.min(suffix, CONTEXT_LINES);
  const context = (line: string): EditOp => ({ kind: ' ', line });
  const ops: EditOp[] = [
    ...a.slice(prefix - lead, prefix).map(context),
    ...middle,
    ...a.slice(a.length - suffix, a.length - suffix + tail).map(context),
  ];

  const base = (input.firstLine ?? 1) - 1;
  const out = [`--- a/${input.path}`, `+++ b/${input.path}`];
  let oldPos = base + prefix - lead;
  let newPos = oldPos;
  let i = 0;
  while (i < ops.length) {
    if (ops[i]?.kind === ' ') {
      oldPos += 1;
      newPos += 1;
      i += 1;
      continue;
    }
    const start = Math.max(0, i - CONTEXT_LINES);
    let lastChange = i;
    for (let j = i; j < ops.length && j - lastChange <= 2 * CONTEXT_LINES; j += 1) {
      if (ops[j]?.kind !== ' ') lastChange = j;
    }
    const end = Math.min(ops.length, lastChange + CONTEXT_LINES + 1);
    const hunk = ops.slice(start, end);
    const oldStart = oldPos - (i - start);
    const newStart = newPos - (i - start);
    const oldCount = hunk.filter((op) => op.kind !== '+').length;
    const newCount = hunk.filter((op) => op.kind !== '-').length;
    // Unified-diff convention: an empty side names the line before the hunk.
    const at = (pos: number, count: number): string => `${count === 0 ? pos : pos + 1},${count}`;
    out.push(`@@ -${at(oldStart, oldCount)} +${at(newStart, newCount)} @@`);
    for (const op of hunk) out.push(`${op.kind}${op.line}`);
    oldPos = oldStart + oldCount;
    newPos = newStart + newCount;
    i = end;
  }
  return out.length > 2 ? out.join('\n') : null;
}
