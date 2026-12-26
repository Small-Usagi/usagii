import { basename } from 'node:path';
import {
  CLIPBOARD_MAX_BYTES,
  type ClipboardErrorCandidate,
  type ClipboardErrorKind,
} from '@usagii/shared';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import { ToolManager } from '../tools/tool-manager';
import { extractFileOutline, type SymbolRange } from './ast-ledger';
import type { TokenCounter } from './tokenizer';
import { hostReadableRoot, readWorktreeFile } from './worktree-files';

const MIN_CHARS = 24;
const MAX_FILES = 5;
/** Longer lines are minified or data; no supported format needs them. */
const MAX_LINE_CHARS = 1_000;
const RG_TIMEOUT_MS = 250;
const FALLBACK_CONTEXT_LINES = 15;
const MAX_SYMBOL_LINES = 80;
/** Budgets keep the whole attachment well inside the 16 KB user turn. */
const EXCERPT_MAX_CHARS = 4_000;
const CONTENT_MAX_CHARS = 11_000;
const MAX_DISMISSED = 512;

const SOURCE_EXT_RE =
  /\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|swift|rb|php|cs|c|h|cpp|hpp|css|vue|svelte)$/i;

export interface ErrorFrame {
  readonly path: string;
  readonly line: number;
}

export interface ClassifiedError {
  readonly kind: ClipboardErrorKind;
  readonly errorName: string;
  /** Referenced files, most relevant first, one entry per file. */
  readonly frames: readonly ErrorFrame[];
}

const JS_HEAD_RE = /^(?:Uncaught )?(?:\(in promise\) )?([A-Z][A-Za-z]{0,48}(?:Error|Exception))\b/;
const JS_FRAME_RE =
  /^\s*at (?:.{0,400}\()?((?:file:\/\/\/?)?[^\s()][^()]{0,400}?):(\d{1,7}):(\d{1,7})\)?$/;
const RUST_PANIC_RE =
  /^thread '[^']{0,200}'(?: \(\d+\))? panicked at (?:'.{0,400}', )?([^\s:'][^:']{0,400}):(\d{1,7}):\d{1,7}:?$/;
const RUST_ERROR_RE = /^error(?:\[(E\d{4})\])?: \S/;
const RUST_ARROW_RE = /^\s*--> ([^\s:][^:]{0,400}|[A-Za-z]:[^:]{1,400}):(\d{1,7}):\d{1,7}$/;
const PY_HEAD = 'Traceback (most recent call last):';
const PY_FRAME_RE = /^\s*File "([^"]{1,400})", line (\d{1,7})/;
const PY_ERROR_RE = /^([A-Za-z_][\w.]{0,80})(?::|$)/;
const TS_PAREN_RE = /^(\S[^()]{0,400})\((\d{1,7}),\d{1,7}\): error (TS\d{3,5}):/;
const TS_PRETTY_RE = /^(\S[^:]{0,400}|[A-Za-z]:[^:]{1,400}):(\d{1,7}):\d{1,7} - error (TS\d{3,5}):/;
const BIOME_RE =
  /^(\S[^:]{0,400}|[A-Za-z]:[^:]{1,400}):(\d{1,7}):\d{1,7} ((?:lint|assist|suppressions|syntax|parse)(?:\/[A-Za-z]{1,60}){0,3})(?:\s|$)/;
const DIFF_HEAD_RE = /^diff --git a\/(\S{1,400}) b\/(\S{1,400})$/;
const DIFF_HUNK_RE = /^@@ -\d{1,7}(?:,\d{1,7})? \+(\d{1,7})(?:,\d{1,7})? @@/;

/** Runtime internals and dependencies: real frames, but not files worth attaching. */
const FOREIGN_PATH_RE =
  /^(?:node:|bun:|native\b|<|https?:|webpack)|[\\/]node_modules[\\/]|[\\/]site-packages[\\/]|[\\/]\.cargo[\\/]|^\/rustc\//;

function uniqueFrames(frames: readonly ErrorFrame[]): ErrorFrame[] {
  const seen = new Set<string>();
  return frames.filter((frame) => {
    if (seen.has(frame.path) || frame.line < 1 || FOREIGN_PATH_RE.test(frame.path)) return false;
    seen.add(frame.path);
    return true;
  });
}

const frameOf = (match: RegExpExecArray): ErrorFrame => ({
  path: (match[1] ?? '').replace(/^file:\/\/(?:\/(?=[A-Za-z]:))?/, ''),
  line: Number(match[2]),
});

/** Recognises one of the five supported developer formats; prose and plain code return `null`. */
export function classifyClipboardError(text: string): ClassifiedError | null {
  const lines = text
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter((line) => line.length <= MAX_LINE_CHARS);
  const collect = (re: RegExp): RegExpExecArray[] =>
    lines.flatMap((line) => {
      const match = re.exec(line);
      return match ? [match] : [];
    });

  // A diff first: its body may quote any of the other formats.
  if (lines.some((line) => DIFF_HEAD_RE.test(line))) {
    const frames: ErrorFrame[] = [];
    let path: string | null = null;
    for (const line of lines) {
      const head = DIFF_HEAD_RE.exec(line);
      if (head) path = head[2] ?? null;
      const hunk = path ? DIFF_HUNK_RE.exec(line) : null;
      if (hunk && path) frames.push({ path, line: Math.max(1, Number(hunk[1])) });
    }
    return { kind: 'git_diff', errorName: 'git diff', frames: uniqueFrames(frames) };
  }

  if (lines.some((line) => line.trim() === PY_HEAD)) {
    const frames = collect(PY_FRAME_RE).map(frameOf);
    if (frames.length > 0) {
      const last = lines.findLast((line) => /^[A-Za-z_]/.test(line) && PY_ERROR_RE.test(line));
      const name = last ? PY_ERROR_RE.exec(last)?.[1]?.split('.').at(-1) : undefined;
      // Python prints the innermost frame last.
      const inner = uniqueFrames(frames.reverse());
      return {
        kind: 'python_traceback',
        errorName: name && name !== 'Traceback' ? name.slice(0, 64) : 'Exception',
        frames: inner,
      };
    }
  }

  const panics = collect(RUST_PANIC_RE);
  if (panics.length > 0) {
    return { kind: 'rust', errorName: 'panic', frames: uniqueFrames(panics.map(frameOf)) };
  }
  const arrows = collect(RUST_ARROW_RE);
  const rustError = collect(RUST_ERROR_RE)[0];
  if (arrows.length > 0 && rustError) {
    return {
      kind: 'rust',
      errorName: rustError[1] ?? 'rustc error',
      frames: uniqueFrames(arrows.map(frameOf)),
    };
  }

  for (const re of [TS_PAREN_RE, TS_PRETTY_RE, BIOME_RE]) {
    const matches = collect(re);
    if (matches[0]) {
      return {
        kind: 'ts_diagnostic',
        errorName: (matches[0][3] ?? 'TS error').slice(-64),
        frames: uniqueFrames(matches.map(frameOf)),
      };
    }
  }

  const stack = collect(JS_FRAME_RE);
  const head = collect(JS_HEAD_RE)[0] ?? null;
  const plainHead = lines.some((line) => /^error: \S/.test(line));
  if (stack.length > 0 && (head || plainHead || stack.length > 1)) {
    return {
      kind: 'js_stack',
      errorName: head?.[1] ?? 'Error',
      frames: uniqueFrames(stack.map(frameOf)),
    };
  }
  return null;
}

/** Lists worktree files with one of `names` (honouring ignore files) within the time budget. */
export type FindFilesFn = (root: string, names: readonly string[]) => Promise<readonly string[]>;

/**
 * Filters by name here: ripgrep's `--glob` would override the ignore files. Finds nothing when
 * ripgrep takes longer than `timeoutMs`.
 */
export const findFilesWithRipgrep = async (
  root: string,
  names: readonly string[],
  timeoutMs = RG_TIMEOUT_MS,
): Promise<readonly string[]> => {
  const rg = ToolManager.resolveRipgrep();
  if (!rg) return [];
  try {
    const wanted = new Set(names.map((name) => name.toLowerCase()));
    const child = Bun.spawn([rg, '--no-config', '--files'], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const out = await new Response(child.stdout).text();
    if ((await child.exited) !== 0) return [];
    return out
      .split(/\r?\n/)
      .filter((path) => wanted.has(basename(slashes(path)).toLowerCase()))
      .slice(0, 2_000);
  } catch {
    return [];
  }
};

const slashes = (path: string): string => path.replaceAll('\\', '/').replace(/^\.\//, '');

/** Trailing path segments two paths share. */
function sharedSuffix(a: string, b: string): number {
  const x = a.split('/').reverse();
  const y = b.split('/').reverse();
  let n = 0;
  while (n < x.length && n < y.length && x[n]?.toLowerCase() === y[n]?.toLowerCase()) n += 1;
  return n;
}

function cutLines(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const end = text.lastIndexOf('\n', maxChars);
  return `${text.slice(0, end > 0 ? end : maxChars)}\n[… truncated]`;
}

export interface ClipboardErrorDetectorOptions {
  readonly tokenCounter: Pick<TokenCounter, 'countTokens'>;
  readonly findFiles?: FindFilesFn;
}

/**
 * @primitive ClipboardErrorDetector
 * @invariants
 * - Deterministic and local: five line-anchored formats, bounded quantifiers, lines over 1,000
 *   characters ignored, text over 64 KB or under 24 characters refused.
 * - Reads at most five source files, only inside the given worktree (symlinks resolved), and
 *   attaches the enclosing symbol or the line ± 15.
 * - Everything returned went through `maskSecretsWithPlaceholders`. Nothing is written to disk or
 *   SQLite; only hashes of dismissed text are kept, in memory, for this engine session.
 * @consumers `DurableChatService` (`clipboard.inspectError`, `clipboard.dismissError`)
 */
export class ClipboardErrorDetector {
  private readonly dismissed = new Set<string>();
  private readonly tokenCounter: ClipboardErrorDetectorOptions['tokenCounter'];
  private readonly findFiles: FindFilesFn;

  constructor(options: ClipboardErrorDetectorOptions) {
    this.tokenCounter = options.tokenCounter;
    this.findFiles = options.findFiles ?? findFilesWithRipgrep;
  }

  dismiss(hash: string): void {
    this.dismissed.add(hash);
    if (this.dismissed.size > MAX_DISMISSED) {
      const oldest = this.dismissed.values().next().value;
      if (oldest !== undefined) this.dismissed.delete(oldest);
    }
  }

  async inspect(input: {
    readonly text: string;
    readonly rootPath: string | null;
    readonly distro?: string;
  }): Promise<ClipboardErrorCandidate | null> {
    const text = input.text.trim();
    if (text.length < MIN_CHARS || Buffer.byteLength(text, 'utf8') > CLIPBOARD_MAX_BYTES) {
      return null;
    }
    const hash = Bun.hash(text).toString(16);
    if (this.dismissed.has(hash)) return null;
    const found = classifyClipboardError(text);
    if (!found) return null;

    const root = input.rootPath ? hostReadableRoot(input.rootPath, input.distro) : null;
    const files = root ? await this.resolveFrames(root, input.rootPath ?? root, found.frames) : [];

    const masked = maskSecretsWithPlaceholders(text);
    let maskedSecretCount = masked.findings.length;
    let content = cutLines(masked.text, EXCERPT_MAX_CHARS);
    const attached: ErrorFrame[] = [];
    for (const file of files) {
      const slice = await sliceAround(file.path, file.text, file.line);
      const safe = maskSecretsWithPlaceholders(slice.text);
      const block = `\n\n--- ${file.path}:${slice.start}-${slice.end}${slice.symbol ? ` (${slice.symbol})` : ''} ---\n${safe.text}`;
      if (content.length + block.length > CONTENT_MAX_CHARS) continue;
      content += block;
      maskedSecretCount += safe.findings.length;
      attached.push({ path: file.path, line: file.line });
    }

    const lead = attached[0] ?? found.frames[0];
    return {
      hash,
      kind: found.kind,
      errorName: found.errorName,
      location: lead ? `${basename(slashes(lead.path))}:${lead.line}`.slice(0, 256) : null,
      files: attached,
      tokenCount: this.tokenCounter.countTokens(content),
      maskedSecretCount,
      content,
    };
  }

  private async resolveFrames(
    root: string,
    originalRoot: string,
    frames: readonly ErrorFrame[],
  ): Promise<Array<ErrorFrame & { readonly text: string }>> {
    const wanted = frames.filter((frame) => SOURCE_EXT_RE.test(frame.path)).slice(0, MAX_FILES);
    const direct = await Promise.all(
      wanted.map(async (frame) => {
        const rel = relativeToRoot(slashes(frame.path), [root, originalRoot]);
        const text = rel ? await readWorktreeFile(root, rel) : null;
        return text !== null && rel ? { path: rel, line: frame.line, text } : null;
      }),
    );
    // Paths printed relative to another folder, or from another checkout: find them by name.
    const missing = wanted.filter((frame, i) => {
      return direct[i] === null && /^[\w@.+-]+$/.test(basename(slashes(frame.path)));
    });
    const listed =
      missing.length > 0
        ? (
            await this.findFiles(
              root,
              missing.map((frame) => basename(slashes(frame.path))),
            )
          ).map(slashes)
        : [];
    const out: Array<ErrorFrame & { readonly text: string }> = [];
    for (const [i, frame] of wanted.entries()) {
      let hit = direct[i] ?? null;
      if (!hit && missing.includes(frame)) {
        const ranked = listed
          .map((path) => ({ path, score: sharedSuffix(path, slashes(frame.path)) }))
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score);
        const best = ranked[0];
        // Two equally good matches: guessing could attach the wrong file.
        if (best && best.score !== ranked[1]?.score) {
          const text = await readWorktreeFile(root, best.path);
          if (text !== null) hit = { path: best.path, line: frame.line, text };
        }
      }
      if (hit && !out.some((file) => file.path === hit.path)) out.push(hit);
    }
    return out;
  }
}

function relativeToRoot(path: string, roots: readonly string[]): string | null {
  if (!/^(?:\/|[A-Za-z]:\/)/.test(path)) return path.split('/').includes('..') ? null : path;
  for (const root of roots) {
    const prefix = `${slashes(root).replace(/\/+$/, '')}/`;
    const same = /^[A-Za-z]:/.test(prefix)
      ? path.toLowerCase().startsWith(prefix.toLowerCase())
      : path.startsWith(prefix);
    if (same) return path.slice(prefix.length);
  }
  return null;
}

async function sliceAround(
  path: string,
  text: string,
  line: number,
): Promise<{
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly symbol: string | null;
}> {
  const lines = text.split(/\r?\n/);
  const at = Math.min(Math.max(1, line), lines.length);
  const symbols = await extractFileOutline(path, text, { includeFunctionBindings: true }).catch(
    (): SymbolRange[] => [],
  );
  const span = (s: SymbolRange): number => s.endLine - s.startLine;
  const enclosing = symbols
    .filter((s) => !s.extentUnknown && s.startLine <= at && s.endLine >= at)
    .sort((a, b) => span(a) - span(b))[0];
  const usable = enclosing && span(enclosing) < MAX_SYMBOL_LINES ? enclosing : null;
  const start = usable?.startLine ?? Math.max(1, at - FALLBACK_CONTEXT_LINES);
  const end = Math.min(lines.length, usable?.endLine ?? at + FALLBACK_CONTEXT_LINES);
  return {
    text: lines.slice(start - 1, end).join('\n'),
    start,
    end,
    symbol: enclosing?.name ?? null,
  };
}
