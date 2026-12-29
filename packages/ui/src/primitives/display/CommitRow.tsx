import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { GitBranch } from '../icon';
import { Collapse } from '../motion/Collapse';
import { COMMIT_LANES_MAX, type CommitLaneRow } from './commit-lanes';

/** Head heights in px, shared by the graph drawing, the styles and a virtual list's estimate. */
export const COMMIT_ROW_HEIGHT = { commit: 48, line: 30, merge: 30, work: 30 } as const;
export type CommitRowKind = keyof typeof COMMIT_ROW_HEIGHT;

const laneX = (lane: number, dense = false): number =>
  dense
    ? 11 + Math.min(lane, COMMIT_LANES_MAX - 1) * 10
    : 13 + Math.min(lane, COMMIT_LANES_MAX - 1) * 12;
const laneColor = (lane: number): string => String(Math.min(lane, COMMIT_LANES_MAX - 1));

/** Width of the graph column for a list with `laneCount` lanes. */
export const commitGutterWidth = (laneCount: number, dense = false): number =>
  laneX(laneCount - 1, dense) + laneX(0, dense);

export interface CommitRowProps {
  readonly kind: CommitRowKind;
  /** Lanes from `layoutCommitLanes`; omitted in a filtered list, whose rows are not neighbours. */
  readonly lanes?: CommitLaneRow;
  readonly title: JSX.Element;
  /** The whole title as text, shown on hover where the row may cut it off. */
  readonly hint?: string;
  readonly meta?: JSX.Element;
  /** A branch or tag name: a label, or in a dense row an icon in the lane colour that names it on hover. */
  readonly tag?: string;
  /** For a narrow card: closer lanes, and no room given to long names. */
  readonly dense?: boolean;
  readonly trailing?: JSX.Element;
  readonly open?: boolean;
  /** `0` on the list's single Tab stop. */
  readonly tabindex?: 0 | -1;
  /** Intent to open (pointer over or down, keyboard focus): the moment to prefetch. */
  readonly onIntent?: () => void;
  readonly onFocus?: () => void;
  /** Key presses on the head, e.g. for arrow keys between rows. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly onSelect?: () => void;
  /** Whether the row folds open; `children` is only read then, so closed rows build nothing. */
  readonly expandable?: boolean;
  readonly children?: JSX.Element;
}

function LaneGraph(props: {
  readonly kind: CommitRowKind;
  readonly lanes?: CommitLaneRow;
  readonly dense?: boolean;
}): JSX.Element {
  const at = (lane: number) => laneX(lane, props.dense);
  const height = () => COMMIT_ROW_HEIGHT[props.kind];
  const mid = () => height() / 2;
  const dotX = () => at(props.lanes?.at ?? 0);
  const curve = (lane: number, from: 'top' | 'bottom'): string => {
    const x = at(lane);
    const edge = from === 'top' ? 0 : height();
    if (x === dotX()) return `M${x} ${edge}V${mid()}`;
    const near = from === 'top' ? mid() * 0.8 : height() - mid() * 0.8;
    const far = from === 'top' ? mid() * 0.4 : height() - mid() * 0.4;
    return `M${x} ${edge}C${x} ${near} ${dotX()} ${far} ${dotX()} ${mid()}`;
  };
  return (
    <svg class="ura-commit-graph" height={height()} aria-hidden="true">
      <Show when={props.lanes}>
        {(lanes) => (
          <>
            <For each={lanes().pass}>
              {(lane) => (
                <path
                  class="ura-commit-lane"
                  data-lane={laneColor(lane)}
                  d={`M${at(lane)} 0V${height()}`}
                />
              )}
            </For>
            <For each={lanes().into}>
              {(lane) => (
                <path class="ura-commit-lane" data-lane={laneColor(lane)} d={curve(lane, 'top')} />
              )}
            </For>
            <For each={lanes().out}>
              {(lane) => (
                <path
                  class="ura-commit-lane"
                  data-lane={laneColor(lane)}
                  d={curve(lane, 'bottom')}
                />
              )}
            </For>
          </>
        )}
      </Show>
      <circle
        cx={dotX()}
        cy={mid()}
        r={props.kind === 'commit' ? 4.5 : 3}
        class="ura-commit-dot"
        data-kind={props.kind}
        data-lane={laneColor(props.lanes?.at ?? 0)}
      />
    </svg>
  );
}

/**
 * @primitive CommitRow
 * @invariants
 * - One commit of a virtual history list: a button with its own slice of the lane graph, and content
 *   that folds open below it while the open lanes run on beside it.
 * - Head height is fixed per `kind` (`COMMIT_ROW_HEIGHT`), so a list can place unseen rows exactly.
 * - Domain-free: no Git types, no fetching. `onIntent` tells the caller when to prefetch.
 * @consumers `features/git-history`, `ProjectTimeline`
 */
export function CommitRow(props: CommitRowProps): JSX.Element {
  const branchIcon = (): JSX.Element => (
    <Show when={props.dense && props.tag}>
      {(tag) => (
        <span class="ura-commit-branch" data-lane={laneColor(props.lanes?.at ?? 0)} title={tag()}>
          <GitBranch class="stroke-icon" aria-hidden="true" />
          <span class="sr-only">{tag()}</span>
        </span>
      )}
    </Show>
  );
  return (
    <div
      class="ura-commit-row"
      data-kind={props.kind}
      data-dense={props.dense ? 'true' : undefined}
      data-open={props.open ? 'true' : 'false'}
    >
      <button
        type="button"
        class="ura-commit-head"
        title={props.hint}
        aria-expanded={props.expandable ? (props.open ? 'true' : 'false') : undefined}
        tabindex={props.tabindex}
        onPointerEnter={() => props.onIntent?.()}
        onPointerDown={() => props.onIntent?.()}
        onFocus={() => {
          props.onFocus?.();
          props.onIntent?.();
        }}
        onKeyDown={(event) => props.onKeyDown?.(event)}
        onClick={() => props.onSelect?.()}
      >
        <LaneGraph kind={props.kind} lanes={props.lanes} dense={props.dense} />
        <span class="ura-commit-text">
          <span class="ura-commit-title">
            <span class="ura-commit-subject">{props.title}</span>
            <Show when={!props.meta}>{branchIcon()}</Show>
            <Show when={!props.dense && props.tag}>
              {(tag) => (
                <span class="ura-commit-tag" title={tag()}>
                  {tag()}
                </span>
              )}
            </Show>
          </span>
          <Show when={props.meta}>
            <span class="ura-commit-meta">
              {props.meta}
              {branchIcon()}
            </span>
          </Show>
        </span>
        <span class="ura-commit-trailing">{props.trailing}</span>
      </button>
      <Show when={props.expandable}>
        <Collapse open={props.open === true} lazy class="ura-commit-fold">
          <For each={props.lanes?.after ?? []}>
            {(lane) => (
              <i
                class="ura-commit-rail"
                data-lane={laneColor(lane)}
                style={{ '--ura-commit-lane': String(Math.min(lane, COMMIT_LANES_MAX - 1)) }}
              />
            )}
          </For>
          <div class="ura-commit-detail">{props.children}</div>
        </Collapse>
      </Show>
    </div>
  );
}
