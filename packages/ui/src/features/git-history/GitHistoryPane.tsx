import type { JSX } from '@solidjs/web';
import type { GitBlame, GitCommitEntry } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { formatAge } from '../../lib/commit-text';
import { ownerWindowOf, windowMoves } from '../../lib/own-window';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { Input } from '../../primitives/controls/Input';
import { PillButton } from '../../primitives/controls/PillButton';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { StepScrubber } from '../../primitives/controls/StepScrubber';
import { EmptyState } from '../../primitives/display';
import { FolderOpen, History } from '../../primitives/icon';
import { toast } from '../../primitives/overlay/GlassToastHost';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { BlameView, type GitFileBefore } from './BlameView';
import { FileChoices, FileScope, type SearchFiles } from './FileScope';
import { filterCommits, HistoryView } from './HistoryView';

export interface GitHistoryPaneProps {
  readonly session: WorkspaceSession;
  readonly searchFiles?: SearchFiles;
  readonly onOpenChanges?: () => void;
}

/** While dragging, a version is only read once the handle rests on it this long. */
const VERSION_REST_MS = 60;
const SUGGESTIONS_MAX = 8;
/** Coming back to the window checks for commits made elsewhere, at most this often. */
const REVALIDATE_MS = 5000;

interface FileVersion {
  /** `null` is the working tree, including changes that are not committed. */
  readonly rev: string | null;
  /** The commit this version is named after; `null` for uncommitted changes. */
  readonly commit: GitCommitEntry | null;
}

/** Older versions are read once the shown one is this close to the oldest one loaded. */
const LOAD_AHEAD_VERSIONS = 10;

/** Adds the picked commit where its date puts it: a merge, or one on a page not loaded yet. */
function withPicked(
  commits: readonly GitCommitEntry[],
  picked: GitCommitEntry | undefined,
): readonly GitCommitEntry[] {
  if (!picked || commits.some((commit) => commit.oid === picked.oid)) return commits;
  const time = Date.parse(picked.dateIso);
  const at = commits.findIndex((commit) => Date.parse(commit.dateIso) <= time);
  return at === -1 ? [...commits, picked] : [...commits.slice(0, at), picked, ...commits.slice(at)];
}

/**
 * The History & Blame pane (feature view).
 * @invariants
 * - History and Blame share one file filter and live in `session.history`, which outlives the pane:
 *   reopening it shows the last state without a request.
 * - Work follows the reader: rows and lines are virtual, pages load ahead of the scroll, a commit
 *   loads when the pointer rests on it, and the versions beside the shown one load when idle.
 * - What is on screen stays until its replacement is ready; loading never blanks the pane.
 * @consumers `registerShellPanes` (`git-history` pane)
 */
export function GitHistoryPane(props: GitHistoryPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const store = props.session.history;
  const [paneEl, setPaneEl] = createSignal<HTMLElement>();
  const [query, setQuery] = createSignal('');
  const [scrolled, setScrolled] = createSignal(false);
  const [settled, setSettled] = createSignal(true);
  const [lastBlame, setLastBlame] = createSignal<GitBlame | null>(null);

  const { file, target, setTarget } = store;
  const picked = createMemo(() => {
    const choice = store.version();
    return choice?.file === file() ? choice?.commit : undefined;
  });
  const repo = props.session.activeWorktreePath;
  const feed = createMemo(() => store.feed(file()));
  const headOid = createMemo(() => props.session.gitStatus()?.headOid ?? null);
  const dirty = createMemo(
    () => props.session.gitStatus()?.entries.some((entry) => entry.path === file()) ?? false,
  );
  const uncommitted = createMemo(() => {
    const diff = props.session.diffFiles();
    return {
      files: props.session.gitStatus()?.entries.length ?? 0,
      added: diff.reduce((sum, f) => sum + f.addedCount, 0),
      removed: diff.reduce((sum, f) => sum + f.removedCount, 0),
    };
  });
  const suggestions = createMemo(() => {
    const previewed = props.session.previewFile()?.relPath;
    const changed = props.session.gitStatus()?.entries ?? [];
    return [
      ...new Set([
        ...(file() ? [file() ?? ''] : []),
        ...(previewed ? [previewed.replaceAll('\\', '/')] : []),
        ...changed
          .filter((e) => e.worktreeStatus !== 'D' && !e.path.endsWith('/'))
          .map((e) => e.path),
      ]),
    ].slice(0, SUGGESTIONS_MAX);
  });

  // The list shown last appears at once; this only checks whether something newer exists.
  createEffect(
    () => [repo(), file(), headOid()] as const,
    ([path, filePath]) => {
      if (path) void store.ensureFeed(filePath);
    },
  );
  createEffect(
    // The pane may have moved to a separate window, which has a focus of its own.
    () => [windowMoves(), paneEl()] as const,
    ([, el]) => {
      const view = ownerWindowOf(el);
      let checked = Date.now();
      const check = (): void => {
        if (view.document.visibilityState === 'hidden' || Date.now() - checked < REVALIDATE_MS)
          return;
        checked = Date.now();
        void store.ensureFeed(file());
      };
      view.addEventListener('focus', check);
      return () => view.removeEventListener('focus', check);
    },
  );

  // A commit asked for from elsewhere must not be hidden by a search.
  createEffect(target, (oid) => {
    if (oid !== null) setQuery('');
  });

  // Another view or file starts at its top, so the bar's scroll shadow starts over.
  createEffect(
    () => [store.lens(), file()] as const,
    () => {
      setScrolled(false);
    },
  );

  const versions = createMemo((): readonly FileVersion[] => {
    if (!file()) return [];
    const commits = feed()?.commits ?? [];
    const list = withPicked(commits, picked())
      .map(
        (commit): FileVersion => ({
          // The newest version is the file as it is now, which is already loaded.
          rev: commit.oid === commits[0]?.oid && !dirty() ? null : commit.oid,
          commit,
        }),
      )
      .reverse();
    if (dirty()) list.push({ rev: null, commit: null });
    return list;
  });
  const versionIndex = createMemo(() => {
    const oid = picked()?.oid;
    const at = oid ? versions().findIndex((v) => v.commit?.oid === oid) : -1;
    return at === -1 ? Math.max(0, versions().length - 1) : at;
  });
  const version = createMemo(() => versions()[versionIndex()]);
  const rev = createMemo(() => version()?.rev ?? null);
  const entry = createMemo(() => {
    const path = file();
    return path ? store.blame(path, rev()) : undefined;
  });

  createEffect(
    () =>
      store.lens() === 'blame' && file()
        ? { path: file() ?? '', rev: rev(), settled: settled(), stamp: props.session.gitStatus() }
        : null,
    (want) => {
      if (!want) return;
      if (want.settled) {
        void store.loadBlame(want.path, want.rev);
        return;
      }
      const timer = setTimeout(() => void store.loadBlame(want.path, want.rev), VERSION_REST_MS);
      return () => clearTimeout(timer);
    },
  );
  createEffect(
    () => {
      const shown = feed();
      if (store.lens() !== 'blame' || !settled() || !file()) return false;
      if (!shown?.hasMore || shown.loadingMore || shown.moreFailed) return false;
      return versionIndex() < LOAD_AHEAD_VERSIONS;
    },
    (near) => {
      if (near) void store.loadMore(file());
    },
  );
  // Neighbours next, so one step either way is instant.
  createEffect(
    () => {
      const path = file();
      if (store.lens() !== 'blame' || !path || !settled() || !entry()?.value) return null;
      const near = [versions()[versionIndex() - 1], versions()[versionIndex() + 1]];
      return { path, revs: near.filter((v) => v !== undefined).map((v) => v.rev) };
    },
    (next) => {
      if (!next) return;
      const timer = setTimeout(() => {
        for (const near of next.revs) void store.loadBlame(next.path, near);
      }, VERSION_REST_MS * 2);
      return () => clearTimeout(timer);
    },
  );
  createEffect(
    () => entry()?.value,
    (value) => {
      if (value) setLastBlame(value);
    },
  );
  /** The wanted version, else the last one shown of the same file. */
  const blame = createMemo(() => {
    const ready = entry()?.value;
    if (ready) return ready;
    const last = lastBlame();
    return last?.filePath === file() && last?.repoPath === repo() ? last : null;
  });

  // The closing view still reads its blame once after another file is chosen.
  const heldBlame = createMemo<GitBlame | null>((prev) => blame() ?? prev ?? null);

  const pickVersion = (index: number, isSettled = true): void => {
    const path = file();
    const next = versions()[index];
    if (!path || !next) return;
    store.setVersion(
      next.commit && index < versions().length - 1 ? { file: path, commit: next.commit } : null,
    );
    setSettled(isSettled);
  };
  const chooseFile = (path: string | null): void => {
    setTarget(null);
    store.setVersion(null);
    store.setFile(path);
  };
  const showVersion = (path: string, commit: GitCommitEntry | undefined): void => {
    store.setVersion(commit ? { file: path, commit } : null);
    setSettled(true);
    store.setFile(path);
  };
  const openBlameAt = (path: string, oid: string): void => {
    const commit = feed()?.commits.find((entry) => entry.oid === oid);
    showVersion(path, commit);
    store.setLens('blame');
  };
  const showBefore = async (previous: GitFileBefore): Promise<void> => {
    const place = () => [repo(), store.lens(), file(), store.version()];
    const from = place();
    // Something else may be chosen while Git is answering; the reader stays there.
    const stayed = () => place().every((value, i) => value === from[i]);
    try {
      const commit = await store.lastChange(previous.filePath, previous.oid);
      if (commit && stayed()) showVersion(previous.filePath, commit);
    } catch {
      if (!stayed()) return;
      toast.error(t('git.blame.failed'), t('git.explorer.retryFolder'), () => {
        if (stayed()) void showBefore(previous);
      });
    }
  };
  const matching = createMemo(() => filterCommits(feed()?.commits ?? [], query()).length);

  const subjectOf = (shown: FileVersion): string =>
    shown.commit?.subject ?? t('git.blame.uncommittedVersion');
  const ageOf = (shown: FileVersion): string =>
    shown.commit ? formatAge(shown.commit.dateIso) : '';

  const historyBody = (): JSX.Element => (
    <Show
      when={feed() && feed()?.status !== 'loading'}
      fallback={<LoadingRows label={t('git.history.loading')} />}
    >
      <Show
        when={feed()?.status !== 'error'}
        fallback={
          <EmptyState
            title={t('git.history.loadFailed')}
            description={t('git.history.loadFailedHint')}
            action={
              <PillButton
                size="sm"
                variant="secondary"
                onClick={() => void store.ensureFeed(file())}
              >
                {t('git.explorer.retryFolder')}
              </PillButton>
            }
          />
        }
      >
        <HistoryView
          store={store}
          feed={feed()}
          query={query()}
          uncommitted={uncommitted()}
          target={target()}
          onScrolled={setScrolled}
          onClearQuery={() => setQuery('')}
          onOpenChanges={props.onOpenChanges}
          onBlame={openBlameAt}
        />
      </Show>
    </Show>
  );

  const blameBody = (): JSX.Element => (
    <Show
      when={file()}
      fallback={
        <EmptyState
          title={t('git.blame.emptyTitle')}
          description={t('git.blame.emptyHint')}
          action={<FileChoices paths={suggestions()} onPick={chooseFile} />}
        />
      }
    >
      <Show
        when={entry()?.status !== 'error'}
        fallback={
          <EmptyState
            title={t('git.blame.failed')}
            description={t('git.blame.failedHint')}
            action={
              <PillButton
                size="sm"
                variant="secondary"
                onClick={() => void store.loadBlame(file() ?? '', rev())}
              >
                {t('git.explorer.retryFolder')}
              </PillButton>
            }
          />
        }
      >
        <Show when={blame()} fallback={<LoadingRows label={t('git.history.loading')} />}>
          {(value) => (
            <BlameView
              store={store}
              blame={heldBlame() ?? value()}
              stale={!entry()?.value}
              versionOid={version()?.commit?.oid ?? null}
              settled={settled()}
              onScrolled={setScrolled}
              onShowCommit={(oid) => {
                setTarget(oid);
                store.setLens('history');
              }}
              onShowBefore={(previous) => void showBefore(previous)}
            />
          )}
        </Show>
      </Show>
    </Show>
  );

  return (
    <div ref={setPaneEl} data-git-section="history" class="ura-history-pane">
      <h1 class="sr-only">{t('git.tabs.history')}</h1>
      <Show
        when={repo()}
        fallback={
          <EmptyState
            icon={<FolderOpen class="stroke-icon w-5 h-5" />}
            description={t('git.project.empty')}
          />
        }
      >
        <div class="ura-history-bar" data-scrolled={scrolled() ? 'true' : 'false'}>
          <div class="ura-history-bar-row">
            <SegmentedControl
              ariaLabel={t('git.tabs.history')}
              compact
              options={[
                { value: 'history', label: t('git.history.tab') },
                { value: 'blame', label: t('git.explorer.blame') },
              ]}
              value={store.lens()}
              onChange={(lens) => {
                setTarget(null);
                store.setLens(lens);
              }}
            />
            <FileScope
              file={file()}
              allowAll={store.lens() === 'history'}
              suggestions={suggestions()}
              searchFiles={props.searchFiles}
              onPick={chooseFile}
            />
          </div>
          <Show
            when={store.lens() === 'history'}
            fallback={
              <Show when={versions().length > 0 && version()}>
                {(current) => (
                  <>
                    <StepScrubber
                      count={versions().length}
                      index={versionIndex()}
                      ariaLabel={t('git.blame.version')}
                      valueText={`${subjectOf(current())}, ${ageOf(current())}`}
                      previousLabel={t('git.blame.olderVersion')}
                      nextLabel={t('git.blame.newerVersion')}
                      onChange={pickVersion}
                    />
                    <div class="ura-history-version">
                      <span class="ura-history-version-tag">
                        {versionIndex() === versions().length - 1
                          ? t('git.blame.latest')
                          : ageOf(current())}
                      </span>
                      <span class="ura-history-version-subject">{subjectOf(current())}</span>
                      <span class="ura-history-version-author">
                        {current().commit?.author ?? ''}
                      </span>
                      <span class="ura-history-version-count">
                        {t('git.blame.position', {
                          index: versionIndex() + 1,
                          total: `${versions().length}${feed()?.hasMore ? '+' : ''}`,
                        })}
                      </span>
                    </div>
                  </>
                )}
              </Show>
            }
          >
            <div class="ura-history-search">
              <Input
                id="git-history-filter"
                type="search"
                label={t('git.history.searchPlaceholder')}
                hideLabel
                clearable
                value={query()}
                placeholder={t('git.history.searchPlaceholder')}
                spellcheck={false}
                autocomplete="off"
                onInput={(value) => {
                  setTarget(null);
                  setQuery(value);
                }}
              />
              <span class="ura-history-total" aria-live="polite">
                {matching() === 1 && !feed()?.hasMore
                  ? t('git.history.oneCommit')
                  : t('git.history.commitCount', {
                      count: `${matching()}${feed()?.hasMore ? '+' : ''}`,
                    })}
              </span>
            </div>
          </Show>
        </div>
        <Show when={store.lens() === 'history'} fallback={blameBody()}>
          {historyBody()}
        </Show>
      </Show>
    </div>
  );
}

const SKELETON_ROWS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

function LoadingRows(props: { readonly label: string }): JSX.Element {
  return (
    <div class="ura-history-loading" role="status" aria-label={props.label}>
      <For each={SKELETON_ROWS}>{() => <span class="ura-history-loading-row" />}</For>
      <History class="sr-only" aria-hidden="true" />
    </div>
  );
}
