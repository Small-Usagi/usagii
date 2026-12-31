import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { SyntaxTokenLine } from '../../lib/syntax-theme';
import { SyntaxTokenLineContent } from './useShikiTokens';

/** Line height in px; every row has it, so a list can place any line without measuring. */
export const BLAME_ROW_HEIGHT = 20;

export interface BlameRowOwner {
  readonly author: string;
  readonly summary: string;
  readonly age: string;
  /** Picks the author mark's colour, so the same author always looks the same. */
  readonly tone: 'honey' | 'violet' | 'sky' | 'emerald' | 'slate';
}

export interface BlameRowProps {
  readonly line: number;
  /** Which owner the line belongs to; the list reads it back from pointer events. */
  readonly ownerId: number;
  /** Set on the first line of a run by the same owner. */
  readonly owner?: BlameRowOwner;
  /** 0 (oldest) to 100 (newest). */
  readonly recency: number;
  readonly tokens: SyntaxTokenLine;
  readonly state?: 'changed' | 'lit' | 'dim';
  readonly onOpenOwner?: (anchor: HTMLElement) => void;
}

/**
 * @primitive BlameRow
 * @invariants
 * - One fixed-height code line behind a gutter that stays put while the code scrolls sideways: a
 *   recency edge, who last changed this run of lines, and the line number.
 * - Attaches no per-row hover handlers; a list listens once and reads `data-owner`.
 * @consumers `features/git-history`
 */
export function BlameRow(props: BlameRowProps): JSX.Element {
  return (
    <div
      class="ura-blame-row"
      data-owner={props.ownerId}
      data-first={props.owner ? 'true' : undefined}
      data-state={props.state}
      style={{ '--ura-blame-recency': `${props.recency}%` }}
    >
      <span class="ura-blame-gutter">
        <span class="ura-blame-edge" />
        <Show when={props.owner} fallback={<span class="ura-blame-owner" />}>
          {(owner) => (
            <button
              type="button"
              class="ura-blame-owner"
              aria-haspopup="dialog"
              aria-label={`${owner().author}, ${owner().summary}, ${owner().age}`}
              onClick={(event) => props.onOpenOwner?.(event.currentTarget)}
            >
              <AuthorMark author={owner().author} tone={owner().tone} />
              <span class="ura-blame-summary">{owner().summary}</span>
              <span class="ura-blame-age">{owner().age}</span>
            </button>
          )}
        </Show>
        <span class="ura-blame-line">{props.line}</span>
      </span>
      <code class="ura-blame-code">
        <SyntaxTokenLineContent tokens={props.tokens} />
      </code>
    </div>
  );
}

export function AuthorMark(props: {
  readonly author: string;
  readonly tone: BlameRowOwner['tone'];
  readonly large?: boolean;
}): JSX.Element {
  return (
    <span
      class="ura-author-mark"
      data-tone={props.tone}
      data-large={props.large ? 'true' : undefined}
      aria-hidden="true"
    >
      {props.author.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}
