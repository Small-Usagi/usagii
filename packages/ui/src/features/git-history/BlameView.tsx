import type { JSX } from '@solidjs/web';
import type { GitBlame, GitBlameCommit } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { formatAge } from '../../lib/commit-text';
import type { GitHistoryStore } from '../../lib/git-history-store';
import { inferSyntaxLanguageFromPath, type SyntaxTokenLine } from '../../lib/syntax-theme';
import { AuthorMark, BLAME_ROW_HEIGHT, BlameRow } from '../../primitives/code/BlameRow';
import { useShikiTokenLines } from '../../primitives/code/useShikiTokens';
import { PillButton } from '../../primitives/controls/PillButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { createVirtualizer } from '../../primitives/virtual/createVirtualizer';
import { listViewport } from '../../primitives/virtual/list-viewport';
import { CopySha } from './CommitDetail';
import { authorTone, formatFullDate, isUncommitted } from './format';

export type GitFileBefore = NonNullable<GitBlameCommit['previous']>;

export interface BlameViewProps {
  readonly store: GitHistoryStore;
  readonly blame: GitBlame;
  /** Shown while another version is on its way: the old lines stay, quieter. */
  readonly stale: boolean;
  /** The commit the shown version belongs to; its lines are tinted. */
  readonly versionOid: string | null;
  /** False while the version slider is still being dragged. */
  readonly settled: boolean;
  readonly onScrolled: (scrolled: boolean) => void;
  readonly onShowCommit: (oid: string) => void;
  /** Shows the file as it was before a commit. */
  readonly onShowBefore: (previous: GitFileBefore) => void;
}

/** Owner index of every line, and the first line of each run. */
export function expandSpans(blame: Pick<GitBlame, 'spans' | 'lines'>): {
  readonly owner: Uint32Array;
  readonly first: Uint8Array;
} {
  const owner = new Uint32Array(blame.lines.length);
  const first = new Uint8Array(blame.lines.length);
  let at = 0;
  for (const span of blame.spans) {
    if (at < first.length) first[at] = 1;
    owner.fill(span.commit, at, at + span.lines);
    at += span.lines;
  }
  return { owner, first };
}

/** 0 (oldest) to 100 (newest) by rank, so one ancient commit does not wash out the rest. */
export function recencyRanks(commits: readonly GitBlameCommit[]): readonly number[] {
  const order = commits
    .map((commit, index) => ({
      index,
      time: isUncommitted(commit.oid) ? Infinity : Date.parse(commit.dateIso),
    }))
    .sort((a, b) => (a.time === b.time ? 0 : a.time - b.time));
  const ranks = new Array<number>(commits.length).fill(100);
  order.forEach(({ index }, rank) => {
    ranks[index] = order.length < 2 ? 100 : Math.round(12 + (rank / (order.length - 1)) * 88);
  });
  return ranks;
}

export function BlameView(props: BlameViewProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [scrollEl, setScrollEl] = createSignal<HTMLElement>();
  const [hovered, setHovered] = createSignal<number | null>(null);
  const [card, setCard] = createSignal<{
    readonly owner: number;
    readonly anchor: HTMLElement;
  } | null>(null);
  /** Kept through the closing motion, so the card does not empty while it fades. */
  const [shownOwner, setShownOwner] = createSignal(0);

  const spans = createMemo(() => expandSpans(props.blame));
  const ranks = createMemo(() => recencyRanks(props.blame.commits));
  const owners = createMemo(() =>
    props.blame.commits.map((commit) => ({
      author: isUncommitted(commit.oid) ? t('git.blame.you') : commit.author,
      summary: isUncommitted(commit.oid) ? t('git.blame.uncommittedLine') : commit.summary,
      age: isUncommitted(commit.oid) ? '' : formatAge(commit.dateIso),
      tone: authorTone(isUncommitted(commit.oid) ? '' : commit.author),
    })),
  );
  const changedOwner = createMemo(() =>
    props.blame.commits.findIndex((commit) =>
      props.versionOid === null ? isUncommitted(commit.oid) : commit.oid === props.versionOid,
    ),
  );
  /** Fixed from the longest line: with virtual rows the width would otherwise jump while scrolling. */
  const columns = createMemo(() =>
    props.blame.lines.reduce(
      (max, line) => Math.max(max, line.length + (line.split('\t').length - 1)),
      0,
    ),
  );

  const syntax = useShikiTokenLines({
    code: () => props.blame.lines.join('\n'),
    lang: () => inferSyntaxLanguageFromPath(props.blame.filePath) ?? 'text',
  });
  // Versions of a file share most lines: colours carry over by text until the highlighter answers,
  // so moving through versions never flashes plain text.
  const colored = new Map<string, SyntaxTokenLine>();
  createEffect(
    () => ({ ready: syntax.isHighlighted(), lines: syntax.lines(), text: props.blame.lines }),
    ({ ready, lines, text }) => {
      if (!ready) return;
      colored.clear();
      text.forEach((line, i) => {
        const tokens = lines[i];
        if (tokens) colored.set(line, tokens);
      });
    },
  );
  const tokensAt = (index: number): SyntaxTokenLine => {
    const text = props.blame.lines[index] ?? '';
    const own = syntax.lines()[index] ?? [{ content: text }];
    return syntax.isHighlighted() ? own : (colored.get(text) ?? own);
  };

  const virtualizer = createVirtualizer<HTMLElement, HTMLElement>({
    ...listViewport,
    get count() {
      return props.blame.lines.length;
    },
    getScrollElement: () => scrollEl() ?? null,
    estimateSize: () => BLAME_ROW_HEIGHT,
    overscan: 14,
  });

  // A version whose changes are all off screen would look like nothing happened: go to the first one.
  createEffect(
    () => ({ settled: props.settled && !props.stale, blame: props.blame, owner: changedOwner() }),
    ({ settled, owner }) => {
      const el = scrollEl();
      if (!settled || owner < 0 || !el || el.clientHeight === 0) return;
      const list = spans().owner;
      const from = Math.ceil(el.scrollTop / BLAME_ROW_HEIGHT);
      const to = Math.floor((el.scrollTop + el.clientHeight) / BLAME_ROW_HEIGHT);
      if (list.subarray(from, to).includes(owner)) return;
      virtualizer.scrollToIndex(list.indexOf(owner), { align: 'center' });
    },
  );

  const lit = () => card()?.owner ?? hovered();
  const stateOf = (index: number) => {
    const owner = spans().owner[index];
    if (lit() !== null) {
      if (owner === lit()) return 'lit' as const;
      if (card()) return 'dim' as const;
    }
    return owner === changedOwner() ? ('changed' as const) : undefined;
  };
  const closeCard = (): void => {
    setCard(null);
    setHovered(null);
  };
  const hover = (event: PointerEvent): void => {
    if (card() || event.pointerType === 'touch') return;
    const gutter = (event.target as HTMLElement).closest('.ura-blame-owner');
    const row = gutter?.closest<HTMLElement>('[data-owner]');
    setHovered(row ? Number(row.dataset.owner) : null);
  };
  const shown = createMemo(() => props.blame.commits[shownOwner()]);
  const ownedLines = createMemo(() =>
    props.blame.spans.reduce(
      (sum, span) => sum + (span.commit === shownOwner() ? span.lines : 0),
      0,
    ),
  );

  return (
    <>
      <SmartScrollArea
        class="flex-1 min-h-0"
        viewportClass="overflow-x-auto"
        viewportRef={setScrollEl}
        ariaLabel={props.blame.filePath}
        watch={() => virtualizer.getTotalSize()}
        onScroll={(event) => {
          props.onScrolled((event.target as HTMLElement).scrollTop > 2);
          if (card()) closeCard();
        }}
      >
        <div
          class="ura-blame-list ura-history-track"
          data-stale={props.stale ? 'true' : undefined}
          aria-busy={props.stale ? 'true' : undefined}
          style={{
            '--ura-track-size': `${virtualizer.getTotalSize()}px`,
            '--ura-blame-columns': String(columns()),
          }}
          onPointerOver={hover}
          onPointerLeave={() => setHovered(null)}
        >
          <div
            class="ura-history-track-rows"
            style={{ '--ura-track-start': `${virtualizer.getVirtualItems()[0]?.start ?? 0}px` }}
          >
            <For each={virtualizer.getVirtualItems()} keyed={(item) => item.key}>
              {(item) => {
                const ownerId = createMemo(() => spans().owner[item().index] ?? 0);
                const firstOwner = () => {
                  return spans().first[item().index] === 1 ? owners()[ownerId()] : undefined;
                };
                return (
                  <BlameRow
                    line={item().index + 1}
                    ownerId={ownerId()}
                    owner={firstOwner()}
                    recency={ranks()[ownerId()] ?? 0}
                    tokens={tokensAt(item().index)}
                    state={stateOf(item().index)}
                    onOpenOwner={(anchor) => {
                      const owner = ownerId();
                      if (card()?.owner === owner) {
                        closeCard();
                        return;
                      }
                      setShownOwner(owner);
                      setCard({ owner, anchor });
                      const commit = props.blame.commits[owner];
                      if (commit && !isUncommitted(commit.oid)) {
                        void props.store.loadDetail(commit.oid);
                        const before = commit.previous;
                        if (before) {
                          // Only a head start: opening that version asks again and reports a failure.
                          props.store
                            .lastChange(before.filePath, before.oid)
                            .catch(() => undefined);
                        }
                      }
                    }}
                  />
                );
              }}
            </For>
          </div>
        </div>
        <Show when={props.blame.truncated}>
          <p class="ura-history-foot">
            {t('git.blame.truncated', { count: props.blame.lines.length })}
          </p>
        </Show>
      </SmartScrollArea>
      <GlassPopover
        open={card() !== null}
        onClose={closeCard}
        anchorEl={() => card()?.anchor}
        align="start"
        role="dialog"
        ariaLabel={t('git.blame.commitDetails')}
        width="md"
      >
        <div class="ura-blame-card">
          <Show when={shown()}>
            {(commit) => (
              <BlameCard
                commit={commit()}
                lines={ownedLines()}
                onShowBefore={props.onShowBefore}
                onShowCommit={props.onShowCommit}
                onClose={closeCard}
              />
            )}
          </Show>
        </div>
      </GlassPopover>
    </>
  );
}

/** The commit behind a run of lines, and the two ways to follow it. */
function BlameCard(props: {
  readonly commit: GitBlameCommit;
  readonly lines: number;
  readonly onShowBefore: (previous: GitFileBefore) => void;
  readonly onShowCommit: (oid: string) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <Show
      when={!isUncommitted(props.commit.oid)}
      fallback={<p class="ura-blame-card-title">{t('git.blame.uncommittedLine')}</p>}
    >
      <p class="ura-blame-card-title">{props.commit.summary}</p>
      <div class="ura-blame-card-by">
        <AuthorMark author={props.commit.author} tone={authorTone(props.commit.author)} large />
        <span>{props.commit.author}</span>
        <span class="ura-blame-card-when">{formatFullDate(props.commit.dateIso)}</span>
      </div>
      <div class="ura-history-facts">
        <CopySha oid={props.commit.oid} shortOid={props.commit.oid.slice(0, 8)} />
        <span>
          {props.lines === 1
            ? t('git.blame.oneLineHere')
            : t('git.blame.linesHere', { count: props.lines })}
        </span>
      </div>
      <div class="ura-blame-card-actions">
        <PillButton
          size="sm"
          variant="secondary"
          onClick={() => {
            const oid = props.commit.oid;
            props.onClose();
            props.onShowCommit(oid);
          }}
        >
          {t('git.blame.showInHistory')}
        </PillButton>
        <Show when={props.commit.previous}>
          <PillButton
            size="sm"
            variant="secondary"
            onClick={() => {
              const before = props.commit.previous;
              props.onClose();
              if (before) props.onShowBefore(before);
            }}
          >
            {t('git.blame.viewBefore')}
          </PillButton>
        </Show>
      </div>
    </Show>
  );
}
