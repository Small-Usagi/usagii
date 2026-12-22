import type {
  ChecklistItem,
  ChecklistSyncProposal,
  ChecklistSyncStatus,
  ChecklistVerification,
} from '@usagii/shared';
import { extractFileOutline } from '../context/ast-ledger';
import { hostReadableRoot, readWorktreeFile } from '../context/worktree-files';
import { parseUnifiedDiff } from './diff-parser';
import { defaultGitExec, type GitExecFn, parseNumstatDiff } from './service';
import { gitArgvFor } from './which-git';

const GIT_TIMEOUT_MS = 2_500;
const DIFF_MAX_BYTES = 1024 * 1024;
const MAX_OUTLINED_FILES = 32;
const PRIMITIVES_DOC = 'docs/PRIMITIVES.md';
/** Folders whose new files AGENTS.md rule 5 requires in `docs/PRIMITIVES.md`. */
const DOCUMENTED_FOLDERS_RE =
  /^packages\/(?:ui\/src\/(?:primitives|registries)|engine\/src|shared\/src)\/.+\.tsx?$/;
/** File names too common to link a step to a file on their own. */
const GENERIC_STEMS = new Set(
  'index main app utils util types type helpers helper test tests spec mod lib readme package config styles constants common'.split(
    ' ',
  ),
);

export interface TouchedFile {
  readonly path: string;
  readonly isNew: boolean;
  /** Exported (or top-level, for languages without `export`) symbols the change overlaps. */
  readonly symbols: readonly string[];
}

const tokens = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

function containsRun(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0) return false;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((token, j) => haystack[i + j] === token)) return true;
  }
  return false;
}

type MatchStrength = 'strong' | 'weak' | null;

/** How clearly `label` names `file`: by path, file name or symbol, or only by a common word. */
function matchFile(
  label: string,
  file: TouchedFile,
): { readonly strength: MatchStrength; readonly evidence: string } {
  const name = file.path.split('/').at(-1) ?? file.path;
  const lower = label.toLowerCase();
  if (lower.includes(name.toLowerCase())) return { strength: 'strong', evidence: file.path };
  const identifiers = new Set(label.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []);
  const symbol = file.symbols.find((s) => s.length >= 4 && identifiers.has(s));
  if (symbol) return { strength: 'strong', evidence: `${symbol} (${file.path})` };
  const stem = tokens(name.replace(/\.[^.]+$/, '')).filter((t) => t !== 'test' && t !== 'spec');
  if (!containsRun(tokens(label), stem)) return { strength: null, evidence: '' };
  if (stem.length >= 2) return { strength: 'strong', evidence: file.path };
  const only = stem[0] ?? '';
  const usable = only.length >= 4 && !GENERIC_STEMS.has(only);
  return { strength: usable ? 'weak' : null, evidence: file.path };
}

/**
 * Compares unchecked checklist items with what changed. Pure. An item is `likely_completed` only
 * with a clear file or symbol match AND no failed verification; every other match asks for review.
 */
export function analyzeChecklistSync(input: {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly checklist: readonly ChecklistItem[];
  readonly files: readonly TouchedFile[];
  readonly verification: ChecklistVerification;
  /** Text of `docs/PRIMITIVES.md`, or `null` when the project has none. */
  readonly primitivesDoc: string | null;
}): ChecklistSyncProposal {
  const accounted = new Set<string>();
  const items = input.checklist.flatMap((item) => {
    const evidence: string[] = [];
    let strong = false;
    for (const file of input.files) {
      const match = matchFile(item.label, file);
      if (!match.strength) continue;
      accounted.add(file.path);
      strong ||= match.strength === 'strong';
      evidence.push(match.evidence.slice(0, 256));
    }
    // Finished items only account for their files.
    if (item.checked) return [];
    let status: ChecklistSyncStatus = 'still_pending';
    if (evidence.length > 0) {
      status =
        strong && input.verification !== 'failed' ? 'likely_completed' : 'touched_needs_review';
    }
    return [
      {
        itemId: item.itemId,
        label: item.label,
        revision: item.revision,
        status,
        evidence: evidence.slice(0, 4),
      },
    ];
  });
  const { primitivesDoc } = input;
  return {
    threadId: input.threadId,
    turnId: input.turnId,
    verification: input.verification,
    items: items.slice(0, 128),
    untrackedChanges: input.files
      .map((file) => file.path)
      .filter((path) => !accounted.has(path))
      .slice(0, 32),
    docDriftHints:
      primitivesDoc === null
        ? []
        : input.files
            .filter((file) => file.isNew && DOCUMENTED_FOLDERS_RE.test(file.path))
            .map((file) => file.path)
            .filter((path) => !primitivesDoc.includes(path))
            .slice(0, 16),
  };
}

/** Uncommitted changes (staged, unstaged, untracked) with the symbols they overlap. */
export async function readTouchedFiles(
  root: string,
  distro?: string,
  execGit: GitExecFn = defaultGitExec,
): Promise<TouchedFile[]> {
  const git = async (args: readonly string[], truncateOverflow = false): Promise<string> => {
    const res = await execGit([...gitArgvFor(root, distro), '--no-optional-locks', ...args], {
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: DIFF_MAX_BYTES,
      truncateOverflow,
    });
    return res.exitCode === 0 ? res.stdout : '';
  };
  const flags = ['--no-color', '--no-ext-diff', '--no-textconv'];
  const [stat, patch, untracked, added] = await Promise.all([
    git(['diff', '--numstat', '-z', ...flags, 'HEAD', '--']),
    git(['diff', '-U0', ...flags, 'HEAD', '--'], true),
    git(['ls-files', '--others', '--exclude-standard', '-z']),
    git(['diff', '--name-only', '--diff-filter=A', '-z', ...flags, 'HEAD', '--']),
  ]);
  const newPaths = new Set([...untracked.split('\0'), ...added.split('\0')].filter(Boolean));
  const paths = [
    ...new Set([
      ...parseNumstatDiff(stat).map((file) => file.newPath),
      ...untracked.split('\0').filter(Boolean),
    ]),
  ];
  const hunks = new Map(parseUnifiedDiff(patch).map((file) => [file.newPath, file.hunks]));
  const hostRoot = hostReadableRoot(root, distro);
  return Promise.all(
    paths.map(async (path, index): Promise<TouchedFile> => {
      const isNew = newPaths.has(path);
      const none = { path, isNew, symbols: [] };
      if (index >= MAX_OUTLINED_FILES) return none;
      const text = await readWorktreeFile(hostRoot, path);
      if (text === null) return none;
      const lines = text.split(/\r?\n/);
      const outline = await extractFileOutline(path, text, { includeFunctionBindings: true }).catch(
        () => [],
      );
      const usesExport = /\.[cm]?[jt]sx?$/i.test(path);
      const ranges = hunks.get(path) ?? [];
      const symbols = outline
        .filter((s) => !usesExport || /^\s*export\b/.test(lines[s.startLine - 1] ?? ''))
        .filter(
          (s) =>
            isNew ||
            ranges.some(
              (h) => h.newStart <= s.endLine && h.newStart + Math.max(1, h.newLines) > s.startLine,
            ),
        )
        .map((s) => s.name);
      return { path, isNew, symbols: [...new Set(symbols)] };
    }),
  );
}

/**
 * @primitive ChecklistDiffSync (`proposeChecklistSync`)
 * @invariants
 * - Read-only: it returns a proposal and never writes `checklist_item`. Items are only checked by
 *   `checklist.applySyncProposal`, one by one, at the revision the person saw.
 * - Corroborating evidence: `likely_completed` needs a clear file or symbol match and no failed
 *   verification.
 * - Deterministic, no model call; Git commands are bounded in time and output.
 * @consumers `DurableChatService` (`checklist.syncToDiff`), `<ChecklistSyncCard />`
 */
export async function proposeChecklistSync(input: {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly checklist: readonly ChecklistItem[];
  readonly verification: ChecklistVerification;
  readonly root: string | null;
  readonly distro?: string;
  readonly execGit?: GitExecFn;
}): Promise<ChecklistSyncProposal> {
  const { root, distro } = input;
  const [files, primitivesDoc] = root
    ? await Promise.all([
        readTouchedFiles(root, distro, input.execGit),
        readWorktreeFile(hostReadableRoot(root, distro), PRIMITIVES_DOC, 4 * 1024 * 1024),
      ])
    : [[], null];
  return analyzeChecklistSync({ ...input, files, primitivesDoc });
}
