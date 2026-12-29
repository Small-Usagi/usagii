import type { JSX } from '@solidjs/web';
import type { GitCommitEntry } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { GitHistoryFeed, GitHistoryStore } from '../../lib/git-history-store';
import { PillButton } from '../../primitives/controls/PillButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { EmptyState } from '../../primitives/display';
import {
  COMMIT_ROW_HEIGHT,
  CommitRow,
  type CommitRowKind,
  commitGutterWidth,
} from '../../primitives/display/CommitRow';
import { layoutCommitLanes, sameLanes } from '../../primitives/display/commit-lanes';
import { History } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { createVirtualizer } from '../../primitives/virtual/createVirtualizer';
import { CommitDetail } from './CommitDetail';
import { formatAge, mergedBranch } from './format';
import { listViewport } from './list-viewport';

/** Rows left below the viewport when the next page is asked for: about two fast flicks. */
const LOAD_AHEAD_ROWS = 60;
/** A search reads this far back on its own; older commits wait for a click. */
const SEARCH_AUTO_MAX = 2000;
/** How far back a commit named by a blamed line is looked for. */
const TARGET_AUTO_MAX = 20_000;
/** Resting on a row this long counts as interest; a pointer passing over does not. */
const INTENT_MS = 70;
const WORK_ID = 'worktree';

interface HistoryRow {
  readonly id: string;
  readonly kind: CommitRowKind;
  readonly commit?: GitCommitEntry;
}

export interface HistoryViewProps {
  readonly store: GitHistoryStore;
  readonly feed: GitHistoryFeed | undefined;
  readonly query: string;
  readonly uncommitted: {
    readonly files: number;
    readonly added: number;
    readonly removed: number;
  };
  /** A commit to open and scroll to, e.g. from a blamed line. */
  readonly target: string | null;
  readonly onScrolled: (scrolled: boolean) => void;
  readonly onClearQuery: () => void;
  readonly onOpenChanges?: () => void;
  readonly onBlame: (filePath: string, oid: string) => void;
}

const WORK_ROW: HistoryRow = { id: WORK_ID, kind: 'work' };
/** One row object per commit, so rows on screen do not redraw when an older page arrives. */
const rowsByCommit = new WeakMap<GitCommitEntry, HistoryRow>();
function rowOf(commit: GitCommitEntry): HistoryRow {
  let row = rowsByCommit.get(commit);
  if (!row) {
    row = { id: commit.oid, kind: (commit.parents?.length ?? 0) > 1 ? 'merge' : 'commit', commit };
    rowsByCommit.set(commit, row);
  }
  return row;
}

const haystacks = new WeakMap<GitCommitEntry, string>();
function haystack(commit: GitCommitEntry): string {
  let text = haystacks.get(commit);
  if (text === undefined) {
    text = `${commit.subject}\n${commit.author}\n${commit.oid}`.toLowerCase();
    haystacks.set(commit, text);
  }
  return text;
}

export function filterCommits(
  commits: readonly GitCommitEntry[],
  query: string,
): readonly GitCommitEntry[] {
  const needle = query.trim().toLowerCase();
  return needle ? commits.filter((commit) => haystack(commit).includes(needle)) : commits;
}

function Highlighted(props: { readonly text: string; readonly query: string }): JSX.Element {
  const at = () => {
    const needle = props.query.trim();
    return needle ? props.text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  };
  return (
    <Show when={at() >= 0} fallback={props.text}>
      {props.text.slice(0, at())}
      <mark class="ura-history-mark">
        {props.text.slice(at(), at() + props.query.trim().length)}
      </mark>
      {props.text.slice(at() + props.query.trim().length)}
    </Show>
  );
}

export function HistoryView(props: HistoryViewProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [scrollEl, setScrollEl] = createSignal<HTMLElement>();
  const [openId, setOpenId] = createSignal<string | null>(null);
  const [focusId, setFocusId] = createSignal<string | null>(null);
  let intent: ReturnType<typeof setTimeout> | undefined;

  const searching = () => props.query.trim().length > 0;
  const commits = createMemo(() => filterCommits(props.feed?.commits ?? [], props.query));
  /** Only the unfiltered repository log has neighbours to draw lines between. */
  const connected = () => !searching() && props.store.file() === null;
  const hasWork = () => connected() && props.uncommitted.files > 0;
  const rows = createMemo((): readonly HistoryRow[] => {
    const list = commits().map(rowOf);
    return hasWork() ? [WORK_ROW, ...list] : list;
  });
  const lanes = createMemo(() =>
    connected()
      ? layoutCommitLanes(
          rows().map((row) =>
            row.commit
              ? { id: row.id, parents: row.commit.parents }
              : { id: row.id, parents: commits()[0] ? [commits()[0]?.oid ?? ''] : [] },
          ),
        )
      : null,
  );

  const virtualizer = createVirtualizer<HTMLElement, HTMLElement>({
    ...listViewport,
    get count() {
      return rows().length;
    },
    getScrollElement: () => scrollEl() ?? null,
    estimateSize: (index) => COMMIT_ROW_HEIGHT[rows()[index]?.kind ?? 'commit'],
    overscan: 10,
    // Falls back to the known height where nothing is laid out (the test DOM reports 0).
    measureElement: (element) => element.offsetHeight || COMMIT_ROW_HEIGHT.commit,
    getItemKey: (index) => rows()[index]?.id ?? index,
  });
  const slice = () => virtualizer.getVirtualItems();
  const tabStop = createMemo(() => {
    const items = slice();
    const remembered = items.find((item) => rows()[item.index]?.id === focusId());
    return rows()[(remembered ?? items[0])?.index ?? 0]?.id;
  });

  const missing = createMemo(
    () => props.target !== null && !rows().some((row) => row.id === props.target),
  );
  // A commit from before a rename is not in the file's own list, but it is in the whole one.
  createEffect(
    () =>
      missing() &&
      props.store.file() !== null &&
      props.feed?.status === 'ready' &&
      !props.feed.hasMore,
    (elsewhere) => {
      if (elsewhere) props.store.setFile(null);
    },
  );

  // Reads ahead of the scroll, and keeps reading while a search has not filled the list yet.
  createEffect(
    () => {
      const feed = props.feed;
      if (!feed?.hasMore || feed.loadingMore || feed.moreFailed) return false;
      if (missing() && feed.commits.length < TARGET_AUTO_MAX) return true;
      if (searching() && feed.commits.length >= SEARCH_AUTO_MAX) return false;
      return (slice().at(-1)?.index ?? 0) >= rows().length - LOAD_AHEAD_ROWS;
    },
    (near) => {
      if (near) void props.store.loadMore(props.store.file());
    },
  );

  // A new query or file starts at the top; new commits arriving do not move the reader.
  createEffect(
    () => [props.query, props.store.file()] as const,
    () => {
      const el = scrollEl();
      if (el && props.target === null) el.scrollTop = 0;
    },
  );

  let revealed: string | null = null;
  createEffect(
    () => ({ target: props.target, at: rows().findIndex((row) => row.id === props.target) }),
    ({ target, at }) => {
      if (target === null) revealed = null;
      if (target === null || at < 0 || revealed === target) return;
      revealed = target;
      setOpenId(target);
      setFocusId(target);
      virtualizer.scrollToIndex(at, { align: 'start' });
    },
  );
  createEffect(
    () => undefined,
    () => () => clearTimeout(intent),
  );

  const prefetch = (row: HistoryRow): void => {
    clearTimeout(intent);
    if (row.commit) intent = setTimeout(() => void props.store.loadDetail(row.id), INTENT_MS);
  };
  const select = (row: HistoryRow): void => {
    if (!row.commit) {
      props.onOpenChanges?.();
      return;
    }
    clearTimeout(intent);
    void props.store.loadDetail(row.id);
    setOpenId((current) => (current === row.id ? null : row.id));
  };
  const moveFocus = (event: KeyboardEvent): void => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const head = event.target as HTMLElement;
    if (step === undefined) return;
    event.preventDefault();
    const from = Number(head.closest<HTMLElement>('[data-index]')?.dataset.index);
    const next = rows()[from + step];
    if (!next) return;
    setFocusId(next.id);
    virtualizer.scrollToIndex(from + step, { align: 'auto' });
    requestAnimationFrame(() => {
      scrollEl()
        ?.querySelector<HTMLElement>(`[data-index="${from + step}"] .ura-commit-head`)
        ?.focus({ preventScroll: true });
    });
  };

  const empty = (): JSX.Element => (
    <Show
      when={searching()}
      fallback={
        <EmptyState
          icon={<History class="stroke-icon w-5 h-5" />}
          title={t('git.history.noCommits')}
          description={t('git.history.empty')}
        />
      }
    >
      <EmptyState
        title={t('git.history.noMatch', { query: props.query.trim() })}
        description={t('git.history.searched', { count: props.feed?.commits.length ?? 0 })}
        action={
          <PillButton size="sm" variant="secondary" onClick={() => props.onClearQuery()}>
            {t('git.explorer.clearFilter')}
          </PillButton>
        }
      />
    </Show>
  );

  return (
    <SmartScrollArea
      class="flex-1 min-h-0"
      viewportRef={setScrollEl}
      ariaLabel={t('git.history.tab')}
      watch={() => virtualizer.getTotalSize()}
      onScroll={(event) => props.onScrolled((event.target as HTMLElement).scrollTop > 2)}
    >
      <Show when={rows().length > 0 || props.feed?.loadingMore} fallback={empty()}>
        <div
          class="ura-history-list ura-history-track"
          style={{
            '--ura-track-size': `${virtualizer.getTotalSize()}px`,
            '--ura-commit-gutter': `${commitGutterWidth(lanes()?.laneCount ?? 1)}px`,
          }}
        >
          {/* Rows sit in normal flow after one offset, so an opening commit pushes the rest without script. */}
          <div
            class="ura-history-track-rows"
            style={{ '--ura-track-start': `${slice()[0]?.start ?? 0}px` }}
          >
            <For each={slice()} keyed={(item) => item.key}>
              {(item) => {
                const row = createMemo(() => rows()[item().index]);
                const rowLanes = createMemo(() => lanes()?.rows[item().index], {
                  equals: sameLanes,
                });
                return (
                  <div
                    data-index={item().index}
                    ref={(el) => {
                      queueMicrotask(() => {
                        if (el.isConnected) virtualizer.measureElement(el);
                      });
                    }}
                  >
                    <Show when={row()}>
                      {(current) => (
                        <CommitRow
                          kind={current().kind}
                          lanes={rowLanes()}
                          expandable={current().commit !== undefined}
                          open={openId() === current().id}
                          tabindex={tabStop() === current().id ? 0 : -1}
                          onFocus={() => setFocusId(current().id)}
                          onKeyDown={moveFocus}
                          onIntent={() => prefetch(current())}
                          onSelect={() => select(current())}
                          title={
                            <Show
                              when={current().commit}
                              fallback={<UncommittedLabel {...props} />}
                            >
                              {(commit) => (
                                <Highlighted
                                  query={props.query}
                                  text={
                                    current().kind === 'merge' && !searching()
                                      ? mergeTitle(commit().subject)
                                      : commit().subject
                                  }
                                />
                              )}
                            </Show>
                          }
                          tag={primaryRef(current().commit?.refs)}
                          meta={
                            current().kind === 'commit' ? (
                              <>
                                <Highlighted
                                  text={current().commit?.author ?? ''}
                                  query={props.query}
                                />
                                <code>{current().commit?.shortOid}</code>
                              </>
                            ) : undefined
                          }
                          trailing={
                            <Show
                              when={current().commit}
                              fallback={
                                <Show
                                  when={props.uncommitted.added + props.uncommitted.removed > 0}
                                >
                                  <span class="ura-ctx-diff-add">{`+${props.uncommitted.added}`}</span>{' '}
                                  <span class="ura-ctx-diff-del">{`−${props.uncommitted.removed}`}</span>
                                </Show>
                              }
                            >
                              {(commit) => formatAge(commit().dateIso)}
                            </Show>
                          }
                        >
                          <Show when={current().commit}>
                            {(commit) => (
                              <CommitDetail
                                store={props.store}
                                oid={commit().oid}
                                shortOid={commit().shortOid}
                                dateIso={commit().dateIso}
                                subject={commit().subject}
                                tagged={(commit().refs?.length ?? 0) > 0}
                                onBlame={props.onBlame}
                              />
                            )}
                          </Show>
                        </CommitRow>
                      )}
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      </Show>
      <Show when={props.feed?.hasMore}>
        <div class="ura-history-foot" aria-live="polite">
          <Show
            when={(searching() || props.feed?.moreFailed) && !props.feed?.loadingMore}
            fallback={t('git.history.loadingOlder')}
          >
            <PillButton
              size="xs"
              variant="secondary"
              onClick={() => void props.store.loadMore(props.store.file())}
            >
              {t(props.feed?.moreFailed ? 'git.explorer.retryFolder' : 'git.history.searchOlder')}
            </PillButton>
          </Show>
        </div>
      </Show>
    </SmartScrollArea>
  );

  function mergeTitle(subject: string): string {
    const branch = mergedBranch(subject);
    return branch ? t('git.history.merged', { branch }) : subject;
  }
}

function UncommittedLabel(props: Pick<HistoryViewProps, 'uncommitted'>): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <>
      {props.uncommitted.files === 1
        ? t('git.history.oneUncommitted')
        : t('git.history.uncommitted', { count: props.uncommitted.files })}
    </>
  );
}

/** A local branch stands for its remote copy; one label per row keeps subjects readable. */
export function primaryRef(refs: readonly string[] | undefined): string | undefined {
  return refs?.find((ref) => !ref.startsWith('origin/')) ?? refs?.[0];
}
