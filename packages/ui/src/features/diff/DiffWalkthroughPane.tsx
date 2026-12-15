import type { JSX } from '@solidjs/web';
import {
  DIFF_COMMENT_BATCH_CAP,
  type DiffLineComment,
  type DiffSide,
  diffLineCommentSchema,
  type GitDiffFile,
  type GitDiffHunk,
  type GitDiffLine,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { Input, SegmentedControl } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { highlightCodeLineWithMarks } from '../../lib/markdown';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { IconButton } from '../../primitives/controls/IconButton';
import { PillButton } from '../../primitives/controls/PillButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { EmptyState } from '../../primitives/display';
import { ChevronRight, FileText, Plus, RotateCcw, Trash2 } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { DiffCommentBar } from './DiffCommentBar';
import { DiffHunkActions } from './DiffHunkActions';
import {
  buildSplitRowIndexes,
  type CharRange,
  hunkWordMarks,
  languageFromPath,
  splitNoteCode,
} from './diffRows';

export type DiffViewMode = 'unified' | 'split';

/** Changed function, method, class, or component candidate extracted from a file diff. */
export interface DiffSymbolCandidate {
  readonly filePath: string;
  readonly symbolName: string;
  readonly kind: string;
  readonly startLine: number;
}

export interface DraftLineAnchor {
  readonly filePath: string;
  readonly lineNumber: number;
  readonly side: DiffSide;
}

export interface DiffWalkthroughPaneProps {
  readonly onVisibleFile?: (file: GitDiffFile) => void;
  readonly failedFiles?: Readonly<Record<string, boolean>>;
  readonly loadedFiles?: Readonly<Record<string, GitDiffFile>>;
  readonly files: readonly GitDiffFile[];
  /** Header title, such as the turn the changes came from; defaults to "Diff Walkthrough". */
  readonly title?: string;
  /** Thread the pending review comments belong to; a change discards comments and the draft. */
  readonly activeThreadId?: string | null;
  /** Active turn id with a checkpoint, required for AST-scoped symbol revert. */
  readonly checkpointTurnId?: string | null;
  readonly busy?: boolean;
  /** Optional explicit symbol list; defaults to parsing hunk context headers. */
  readonly symbols?: readonly DiffSymbolCandidate[];
  readonly onRevertHunk?: (filePath: string, patch: string) => void | Promise<void>;
  readonly onAskFix?: (reference: string) => void;
  readonly onRevertSymbol?: (input: {
    readonly filePath: string;
    readonly symbolName: string;
    readonly kind?: string;
  }) => void | Promise<void>;
  readonly onSendReviewComments?: (comments: readonly DiffLineComment[]) => void;
}

interface StoredLineComment extends DiffLineComment {
  readonly id: string;
}

type LineAnchor = DraftLineAnchor;

/**
 * Note anchors for a unified-view line, the one a new note uses first. A context line also matches
 * notes left on its old side in the split view, so switching views never hides a note.
 */
function unifiedAnchors(filePath: string, line: GitDiffLine): readonly LineAnchor[] {
  const out: LineAnchor[] = [];
  if (line.kind === 'del') {
    if (line.oldLine) out.push({ filePath, side: 'deletions', lineNumber: line.oldLine });
    return out;
  }
  const newLine = line.newLine ?? line.oldLine;
  if (newLine) out.push({ filePath, side: 'additions', lineNumber: newLine });
  if (line.kind === 'context' && line.oldLine) {
    out.push({ filePath, side: 'deletions', lineNumber: line.oldLine });
  }
  return out;
}

/** Note anchor for one side of a split-view row. */
function splitAnchors(
  filePath: string,
  line: GitDiffLine,
  column: 'old' | 'new',
): readonly LineAnchor[] {
  const lineNumber = column === 'old' ? line.oldLine : (line.newLine ?? line.oldLine);
  if (!lineNumber) return [];
  return [{ filePath, side: column === 'old' ? 'deletions' : 'additions', lineNumber }];
}

const SYMBOL_HEADER_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly kind: string;
}> = [
  {
    regex: /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    kind: 'fn',
  },
  { regex: /\b(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { regex: /\b(?:export\s+)?const\s+([A-Z][\w$]*)\s*=/, kind: 'component' },
  { regex: /\b(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^({]+)?\{?$/, kind: 'method' },
];

/** Display kinds whose engine outline kind differs (`ast-ledger` emits `function` / `function_binding`). */
const ENGINE_SYMBOL_KIND: Readonly<Record<string, string>> = {
  fn: 'function',
  component: 'function_binding',
};

/** Maps a candidate's display kind to the outline kind the engine's `turn.rewind.symbol` matches. */
export function toEngineSymbolKind(kind: string): string {
  return ENGINE_SYMBOL_KIND[kind] ?? kind;
}

/** Strips pane-local fields so the batch matches the strict `diffLineCommentSchema`. */
export function toDiffLineComments(
  comments: readonly (DiffLineComment & { readonly id?: string })[],
): readonly DiffLineComment[] {
  return comments.map(({ filePath, lineNumber, side, body }) => ({
    filePath,
    lineNumber,
    side,
    body,
  }));
}

/** Extracts unique function/class/component candidates from unified diff hunk headers. */
export function extractDiffSymbols(files: readonly GitDiffFile[]): readonly DiffSymbolCandidate[] {
  const seen = new Set<string>();
  const out: DiffSymbolCandidate[] = [];
  for (const file of files) {
    const filePath = file.newPath || file.oldPath;
    if (!filePath) continue;
    for (const hunk of file.hunks) {
      const ctxMatch = /^@@[^@]*@@\s*(.+)$/.exec(hunk.header);
      const context = ctxMatch?.[1]?.trim();
      if (!context) continue;
      for (const pattern of SYMBOL_HEADER_PATTERNS) {
        const hit = pattern.regex.exec(context);
        const symbolName = hit?.[1];
        if (!symbolName) continue;
        const key = `${filePath}::${symbolName}`;
        if (seen.has(key)) break;
        seen.add(key);
        out.push({
          filePath,
          symbolName,
          kind: pattern.kind,
          startLine: Math.max(1, hunk.newStart || hunk.oldStart || 1),
        });
        break;
      }
    }
  }
  return out;
}

function splitFilePath(filePath: string): { readonly dir: string; readonly base: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: filePath };
  return { dir: filePath.slice(0, idx + 1), base: filePath.slice(idx + 1) };
}

/**
 * Diff Walkthrough pane (`kind: 'diff'` in `RightPaneRegistry`, hosted by `<RightSplitHost />`).
 * Each file is a collapsible card (header toggle + `<Collapse />`, open by default).
 * Each hunk has its own bar (full `@@` header + quiet `<DiffHunkActions />`) over its lines. Lines
 * use the app's code highlighter (`ura-tok-*`, so they follow the theme) with word-level marks, and
 * review notes open from a gutter `+` and sit inline under their line. Also offers
 * AST-scoped symbol revert via `<GlassPopover />`, and batched line comments via `<DiffCommentBar />`.
 */
export function DiffWalkthroughPane(props: DiffWalkthroughPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [viewMode, setViewMode] = createSignal<DiffViewMode>('unified');
  const [symbolMenuOpen, setSymbolMenuOpen] = createSignal(false);
  const [symbolTriggerEl, setSymbolTriggerEl] = createSignal<HTMLElement | undefined>(undefined);
  const [comments, setComments] = createSignal<readonly StoredLineComment[]>([]);
  const [draftAnchor, setDraftAnchor] = createSignal<DraftLineAnchor | null>(null);
  const [draftBody, setDraftBody] = createSignal('');
  const [draftError, setDraftError] = createSignal<string | null>(null);
  // Files the reader folded away; every file starts open so the walkthrough reads top to bottom.
  const [collapsedFiles, setCollapsedFiles] = createSignal<Readonly<Record<string, boolean>>>({});
  const isFileOpen = (filePath: string): boolean => !collapsedFiles()[filePath];
  const toggleFile = (filePath: string): void => {
    setCollapsedFiles((prev) => ({ ...prev, [filePath]: isFileOpen(filePath) }));
  };
  // Thread the pending comments were written for; a batch is only ever sent to that thread.
  let commentsThreadId: string | null = props.activeThreadId ?? null;

  const resetComments = (): void => {
    setComments([]);
    setDraftAnchor(null);
    setDraftBody('');
    setDraftError(null);
  };

  let initializedThread = false;
  createEffect(
    () => props.activeThreadId ?? null,
    (threadId) => {
      if (!initializedThread) {
        initializedThread = true;
        return;
      }
      commentsThreadId = threadId;
      resetComments();
    },
  );

  const pendingCards = new WeakMap<Element, GitDiffFile>();
  let visibility: IntersectionObserver | undefined;
  onCleanup(() => visibility?.disconnect());
  const observeCard = (card: Element, file: GitDiffFile) => {
    if (!props.onVisibleFile || file.isBinary || file.hunks.length) return;
    visibility ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const summary = pendingCards.get(entry.target);
        if (!entry.isIntersecting || !summary) continue;
        pendingCards.delete(entry.target);
        visibility?.unobserve(entry.target);
        props.onVisibleFile?.(summary);
      }
    });
    pendingCards.set(card, file);
    visibility.observe(card);
  };
  const totalAdded = createMemo(() => props.files.reduce((sum, file) => sum + file.addedCount, 0));
  const totalRemoved = createMemo(() =>
    props.files.reduce((sum, file) => sum + file.removedCount, 0),
  );
  const symbols = createMemo<readonly DiffSymbolCandidate[]>(
    () => props.symbols ?? extractDiffSymbols(props.files),
  );
  const canRevertSymbol = (): boolean =>
    Boolean(props.onRevertSymbol && props.checkpointTurnId && symbols().length > 0);

  const openDraftForLine = (anchor: DraftLineAnchor): void => {
    setDraftAnchor(anchor);
    setDraftBody('');
    setDraftError(null);
  };

  const commitDraftComment = (): void => {
    const anchor = draftAnchor();
    if (!anchor) return;
    if (comments().length >= DIFF_COMMENT_BATCH_CAP) {
      setDraftError(
        t('diff.walkthrough.commentLimitReached', { max: String(DIFF_COMMENT_BATCH_CAP) }),
      );
      return;
    }
    const candidate: DiffLineComment = {
      filePath: anchor.filePath,
      lineNumber: anchor.lineNumber,
      side: anchor.side,
      body: draftBody().trim(),
    };
    const parsed = diffLineCommentSchema.safeParse(candidate);
    if (!parsed.success) {
      setDraftError(t('diff.walkthrough.commentEmptyError'));
      return;
    }
    const id = `diff-c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setComments((prev) => [...prev, { ...parsed.data, id }]);
    setDraftAnchor(null);
    setDraftBody('');
    setDraftError(null);
  };

  const removeComment = (commentId: string): void => {
    setComments((prev) => prev.filter((item) => item.id !== commentId));
  };

  const handleSendBatch = (batch: readonly DiffLineComment[]): void => {
    if ((props.activeThreadId ?? null) === commentsThreadId) {
      props.onSendReviewComments?.(batch);
    }
    commentsThreadId = props.activeThreadId ?? null;
    resetComments();
  };

  const anchorsMatch = (
    filePath: string,
    side: DiffSide,
    lineNumber: number,
    anchors: readonly LineAnchor[],
  ): boolean =>
    anchors.some((a) => a.filePath === filePath && a.side === side && a.lineNumber === lineNumber);
  const notesAt = (anchors: readonly LineAnchor[]): readonly StoredLineComment[] =>
    comments().filter((c) => anchorsMatch(c.filePath, c.side, c.lineNumber, anchors));
  const draftAt = (anchors: readonly LineAnchor[]): DraftLineAnchor | null => {
    const current = draftAnchor();
    if (!current) return null;
    return anchorsMatch(current.filePath, current.side, current.lineNumber, anchors)
      ? current
      : null;
  };

  const cancelDraft = (): void => {
    setDraftAnchor(null);
    setDraftBody('');
    setDraftError(null);
  };

  const renderGutterButton = (anchors: readonly LineAnchor[]): JSX.Element => {
    const primary = anchors[0];
    if (!primary) return <span class="ura-diff-gutter-slot" />;
    const hasNote = (): boolean => notesAt(anchors).length > 0 || draftAt(anchors) !== null;
    const label = (): string => t('git.comment.add', { line: String(primary.lineNumber) });
    return (
      <span class="ura-diff-gutter-slot">
        <UnstyledButton
          variant="diff-gutter-comment"
          data-has-note={hasNote() ? 'true' : 'false'}
          aria-label={label()}
          title={label()}
          onClick={() => openDraftForLine(primary)}
        >
          <Plus class="stroke-icon" aria-hidden="true" />
        </UnstyledButton>
      </span>
    );
  };

  const renderNoteBody = (body: string): JSX.Element => (
    <For each={splitNoteCode(body)}>
      {(part) =>
        part.code ? <code class="ura-diff-note-code">{part.text}</code> : <span>{part.text}</span>
      }
    </For>
  );

  const renderNotes = (anchors: readonly LineAnchor[]): JSX.Element => (
    <>
      <For each={notesAt(anchors)}>
        {(note) => (
          <div class="ura-diff-note-row" data-diff-note={note.id}>
            <span class="ura-diff-note-rail" aria-hidden="true" />
            <div class="ura-diff-note-surface" data-comment-id={note.id}>
              <div class="ura-diff-note-top">
                <span class="ura-diff-note-meta">
                  <span class="ura-diff-note-title">{t('diff.walkthrough.reviewNote')}</span>
                  <span aria-hidden="true">·</span>
                  <span>{t('diff.walkthrough.noteLine', { line: String(note.lineNumber) })}</span>
                </span>
                <IconButton
                  ariaLabel={t('diff.walkthrough.removeComment')}
                  title={t('diff.walkthrough.removeComment')}
                  variant="ghost"
                  size="xs"
                  icon={<Trash2 class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  onClick={() => removeComment(note.id)}
                />
              </div>
              <div class="ura-diff-note-body">{renderNoteBody(note.body)}</div>
            </div>
          </div>
        )}
      </For>
      <Show when={draftAt(anchors)}>
        {(anchor) => (
          <div class="ura-diff-note-row" data-diff-draft-composer="true">
            <span class="ura-diff-note-rail" aria-hidden="true" />
            <div class="ura-diff-note-surface">
              <div class="ura-diff-note-top">
                <span class="ura-diff-note-meta">
                  <span class="ura-diff-note-title">{t('diff.walkthrough.reviewNote')}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('diff.walkthrough.noteLine', { line: String(anchor().lineNumber) })}
                  </span>
                </span>
              </div>
              <Input
                label={t('diff.walkthrough.reviewNote')}
                placeholder={t('diff.walkthrough.commentPlaceholder')}
                value={draftBody()}
                error={draftError() ?? undefined}
                onInput={(value) => {
                  setDraftBody(value);
                  if (draftError()) setDraftError(null);
                }}
              />
              <div class="ura-diff-draft-actions">
                <PillButton variant="ghost" size="xs" onClick={cancelDraft}>
                  <span>{t('diff.walkthrough.cancelComment')}</span>
                </PillButton>
                <PillButton
                  variant="primary"
                  size="xs"
                  disabled={!draftBody().trim()}
                  onClick={commitDraftComment}
                >
                  <span>{t('diff.walkthrough.addComment')}</span>
                </PillButton>
              </div>
            </div>
          </div>
        )}
      </Show>
    </>
  );

  const renderCode = (
    line: GitDiffLine,
    lang: string,
    marks: readonly CharRange[],
  ): JSX.Element => (
    <code class="ura-diff-code" innerHTML={highlightCodeLineWithMarks(line.text, lang, marks)} />
  );

  const renderUnifiedLines = (
    filePath: string,
    hunk: GitDiffHunk,
    lang: string,
    marks: ReadonlyArray<readonly CharRange[]>,
  ): JSX.Element => (
    <For each={hunk.lines}>
      {(line, index) => {
        const anchors = unifiedAnchors(filePath, line);
        const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
        return (
          <>
            <div
              class="ura-diff-row"
              data-kind={line.kind}
              data-has-note={notesAt(anchors).length > 0 ? 'true' : 'false'}
            >
              {renderGutterButton(anchors)}
              <span class="ura-diff-ln" data-col="old">
                {line.oldLine ?? ''}
              </span>
              <span class="ura-diff-ln" data-col="new">
                {line.newLine ?? ''}
              </span>
              <span class="ura-diff-sign" aria-hidden="true">
                {sign}
              </span>
              {renderCode(line, lang, marks[index()] ?? [])}
            </div>
            {renderNotes(anchors)}
          </>
        );
      }}
    </For>
  );

  const renderSplitCell = (
    filePath: string,
    line: GitDiffLine | undefined,
    column: 'old' | 'new',
    lang: string,
    marks: readonly CharRange[],
  ): JSX.Element => {
    if (!line) return <div class="ura-diff-split-cell" data-kind="empty" />;
    const anchors = splitAnchors(filePath, line, column);
    const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
    return (
      <div class="ura-diff-split-cell" data-kind={line.kind}>
        {renderGutterButton(anchors)}
        <span class="ura-diff-ln">{(column === 'old' ? line.oldLine : line.newLine) ?? ''}</span>
        <span class="ura-diff-sign" aria-hidden="true">
          {sign}
        </span>
        {renderCode(line, lang, marks)}
      </div>
    );
  };

  const renderSplitLines = (
    filePath: string,
    hunk: GitDiffHunk,
    lang: string,
    marks: ReadonlyArray<readonly CharRange[]>,
  ): JSX.Element => (
    <For each={buildSplitRowIndexes(hunk.lines)}>
      {(row) => {
        const left = row.left === null ? undefined : hunk.lines[row.left];
        const right = row.right === null ? undefined : hunk.lines[row.right];
        const anchors: LineAnchor[] = [
          ...(left ? splitAnchors(filePath, left, 'old') : []),
          ...(right ? splitAnchors(filePath, right, 'new') : []),
        ];
        return (
          <>
            <div class="ura-diff-split-row">
              {renderSplitCell(
                filePath,
                left,
                'old',
                lang,
                row.left === null ? [] : (marks[row.left] ?? []),
              )}
              {renderSplitCell(
                filePath,
                right,
                'new',
                lang,
                row.right === null ? [] : (marks[row.right] ?? []),
              )}
            </div>
            {renderNotes(anchors)}
          </>
        );
      }}
    </For>
  );

  const renderHunk = (filePath: string, hunk: GitDiffHunk): JSX.Element => {
    const lang = languageFromPath(filePath);
    const marks = hunkWordMarks(hunk.lines);
    const start = hunk.newStart || hunk.oldStart || 1;
    const end = start + Math.max(0, (hunk.newLines || hunk.oldLines || 1) - 1);
    return (
      <section class="ura-diff-hunk" data-diff-hunk={hunk.hunkId}>
        <div class="ura-diff-hunk-bar">
          <span class="ura-diff-hunk-header">{hunk.header}</span>
          <DiffHunkActions
            quiet
            filePath={filePath}
            startLine={start}
            endLine={end}
            disabled={props.busy}
            onRevert={
              props.onRevertHunk
                ? () => {
                    void props.onRevertHunk?.(filePath, hunk.patch);
                  }
                : undefined
            }
            onAskFix={props.onAskFix}
          />
        </div>
        <Show
          when={viewMode() === 'split'}
          fallback={renderUnifiedLines(filePath, hunk, lang, marks)}
        >
          {renderSplitLines(filePath, hunk, lang, marks)}
        </Show>
      </section>
    );
  };

  return (
    <div class="ura-diff-walkthrough" data-diff-walkthrough="true">
      <header class="ura-diff-walkthrough-header">
        <div class="ura-diff-walkthrough-summary">
          <span class="ura-diff-walkthrough-title">
            {props.title ?? t('diff.walkthrough.title')}
          </span>
          <span class="ura-diff-walkthrough-counts">
            <span>{t('diff.walkthrough.fileCount', { count: String(props.files.length) })}</span>
            <span class="ura-diff-stat-add">+{totalAdded()}</span>
            <span class="ura-diff-stat-del">-{totalRemoved()}</span>
          </span>
        </div>

        <div class="ura-diff-walkthrough-controls">
          <SegmentedControl
            compact
            ariaLabel={t('diff.walkthrough.viewModeLabel')}
            value={viewMode()}
            onChange={(next) => {
              if (next === 'split' || next === 'unified') {
                setViewMode(next);
              }
            }}
            options={[
              { value: 'unified', label: t('diff.walkthrough.unified') },
              { value: 'split', label: t('diff.walkthrough.split') },
            ]}
          />

          <Show when={props.onRevertSymbol}>
            <div ref={setSymbolTriggerEl} class="ura-diff-symbol-anchor">
              <IconButton
                ariaLabel={t('diff.walkthrough.revertChanges')}
                title={t('diff.walkthrough.revertChanges')}
                variant="secondary"
                size="sm"
                disabled={props.busy || !canRevertSymbol()}
                icon={<RotateCcw class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                onClick={() => {
                  setSymbolMenuOpen((open) => !open);
                }}
              />
              <GlassPopover
                open={symbolMenuOpen()}
                anchorEl={symbolTriggerEl}
                placement="down"
                ariaLabel={t('diff.walkthrough.revertChanges')}
                onClose={() => {
                  setSymbolMenuOpen(false);
                }}
              >
                <div class="ura-diff-symbol-popover">
                  <div class="ura-diff-symbol-popover-title">
                    {t('diff.walkthrough.revertChanges')}
                  </div>
                  <For each={symbols()}>
                    {(sym) => (
                      <ActionRow
                        disabled={props.busy}
                        onClick={() => {
                          setSymbolMenuOpen(false);
                          void props.onRevertSymbol?.({
                            filePath: sym.filePath,
                            symbolName: sym.symbolName,
                            kind: toEngineSymbolKind(sym.kind),
                          });
                        }}
                      >
                        <span class="ura-diff-symbol-name">{sym.symbolName}</span>
                        <span class="ura-diff-symbol-meta">
                          <span class="ura-diff-symbol-kind">{sym.kind}</span>
                          <span>L{sym.startLine}</span>
                        </span>
                      </ActionRow>
                    )}
                  </For>
                </div>
              </GlassPopover>
            </div>
          </Show>
        </div>
      </header>

      <SmartScrollArea class="flex-1 min-h-0">
        <div class="ura-diff-walkthrough-scroll">
          <Show
            when={props.files.length > 0}
            fallback={
              <EmptyState
                icon={<FileText class="stroke-icon w-5 h-5" />}
                title={t('diff.walkthrough.emptyTitle')}
                description={t('diff.walkthrough.empty')}
              />
            }
          >
            <div class="ura-diff-walkthrough-list">
              <For each={props.files}>
                {(file) => {
                  let card: HTMLElement | undefined;
                  onCleanup(() => {
                    if (card) {
                      pendingCards.delete(card);
                      visibility?.unobserve(card);
                    }
                  });
                  const path = (): string => file.newPath || file.oldPath;
                  const parts = (): { readonly dir: string; readonly base: string } =>
                    splitFilePath(path());
                  const bodyId = createUniqueId();
                  const open = (): boolean => isFileOpen(path());
                  return (
                    <article
                      ref={(el) => {
                        card = el;
                        observeCard(el, file);
                      }}
                      class="ura-git-diff-card"
                      data-diff-card={path()}
                      data-open={open() ? 'true' : 'false'}
                    >
                      <div class="ura-git-diff-head">
                        <UnstyledButton
                          variant="card-head-toggle"
                          aria-expanded={open() ? 'true' : 'false'}
                          aria-controls={bodyId}
                          aria-label={t('git.file.toggleDiff', { file: path() })}
                          onClick={() => toggleFile(path())}
                        />
                        <div class="ura-git-diff-head-left">
                          <ChevronRight
                            class="ura-chevron ura-ctx-diff-chev stroke-icon shrink-0"
                            data-open={open() ? 'true' : 'false'}
                            aria-hidden="true"
                          />
                          <div class="ura-diff-file-identity">
                            <FileText
                              class="stroke-icon w-3.5 h-3.5 shrink-0 text-fg-muted"
                              aria-hidden="true"
                            />
                            <span class="ura-diff-file-path">
                              <Show when={parts().dir}>
                                <span class="ura-diff-file-dir">{parts().dir}</span>
                              </Show>
                              <span>{parts().base}</span>
                            </span>
                          </div>
                        </div>
                        <div class="ura-git-diff-head-right">
                          <div class="ura-diff-file-stats">
                            <span class="ura-diff-stat-add">+{file.addedCount}</span>
                            <span class="ura-diff-stat-del">-{file.removedCount}</span>
                          </div>
                        </div>
                      </div>

                      <Collapse id={bodyId} open={open()}>
                        <div class="ura-git-diff-body">
                          <Show
                            when={
                              props.onVisibleFile &&
                              !file.isBinary &&
                              !file.hunks.length &&
                              !Object.hasOwn(props.loadedFiles ?? {}, path())
                            }
                          >
                            <span>
                              {t(
                                props.failedFiles?.[path()]
                                  ? 'git.file.loadFailed'
                                  : 'primitive.loading',
                              )}
                            </span>
                          </Show>
                          <Show when={file.hunks.length > 0}>
                            <div
                              class="ura-diff-well"
                              data-diff-file={path()}
                              data-diff-view={viewMode()}
                            >
                              <For each={file.hunks}>{(hunk) => renderHunk(path(), hunk)}</For>
                            </div>
                          </Show>
                        </div>
                      </Collapse>
                    </article>
                  );
                }}
              </For>
            </div>
          </Show>

          <DiffCommentBar
            comments={toDiffLineComments(comments())}
            busy={props.busy}
            onSend={handleSendBatch}
            onClear={() => {
              setComments([]);
            }}
          />
        </div>
      </SmartScrollArea>
    </div>
  );
}
