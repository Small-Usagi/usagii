import type { JSX } from '@solidjs/web';
import { children, createContext, Show, useContext } from 'solid-js';
import { cn } from '../../lib/cn';
import { Button } from '../controls/Button';
import { MessageSquareQuote } from '../icon';

/**
 * Context propagated by composition containers (e.g. OpenUI `Card` / `Grid`) so child
 * {@link EmbeddedSection} instances suppress redundant outer hairlines and padding.
 */
export const EmbeddedSectionContext = createContext<boolean>(false);

/** Props for {@link EmbeddedSection}. */
export interface EmbeddedSectionProps {
  readonly id?: string;
  readonly title?: JSX.Element;
  readonly subtitle?: JSX.Element;
  readonly badge?: JSX.Element;
  /** Controls placed on the left side of the header (e.g. Visual/Source or Desktop/Mobile switch). */
  readonly leadingActions?: JSX.Element;
  readonly actions?: JSX.Element;
  readonly footer?: JSX.Element;
  readonly caption?: JSX.Element;
  /** Optional accessible label when no visible `title` is rendered. */
  readonly ariaLabel?: string;
  /** Marks the section as busy (e.g. while streaming). */
  readonly busy?: boolean;
  /** Explicit nested override; defaults to reading {@link EmbeddedSectionContext}. */
  readonly nested?: boolean;
  /** Optional label for the quiet header Comment button (defaults to `"Comment"`). */
  readonly quoteLabel?: string;
  /** When provided, renders a quiet Comment action in the header that passes the trigger element. */
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
  /** Optional layout classes merged via `cn()`. */
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive EmbeddedSection
 * @invariants
 * - Renders inline chat content flush with the prose column using `1px solid var(--ura-border-subtle)`
 *   top/bottom hairlines instead of heavy boxed card frames.
 * - Supports `leadingActions` on the left of the header and trailing ghost `actions` + `Comment`
 *   on the right, all sharing matched muted-to-primary contrast (`--ura-fg-muted` → `--ura-fg-primary`).
 * - Reads `EmbeddedSectionContext` (or `nested`) and sets `data-nested="true"` so nested
 *   compositions inside `Card` / `Grid` / `Stack` never produce double-bordered boxes-inside-boxes.
 * - A nested section hides its own Comment button; the enclosing `Card` / `Calculator` comments on it.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature/domain imports).
 * @consumers `GenUi*` components, `OpenUiCardComponent`, `AutoVerifyReceipt`
 */
export function EmbeddedSection(props: EmbeddedSectionProps): JSX.Element {
  const inheritedNested = useContext(EmbeddedSectionContext);
  const isNested = (): boolean => props.nested ?? inheritedNested;
  /** A nested section is referenced through its parent, so it shows no Comment button of its own. */
  const quote = () => (isNested() ? undefined : props.onQuote);

  const resolvedTitle = children(() => props.title);
  const resolvedSubtitle = children(() => props.subtitle);
  const resolvedBadge = children(() => props.badge);
  const resolvedLeadingActions = children(() => props.leadingActions);
  const resolvedActions = children(() => props.actions);
  const resolvedFooter = children(() => props.footer);
  const resolvedCaption = children(() => props.caption);

  const hasHeader = (): boolean =>
    Boolean(
      resolvedTitle() ||
        resolvedSubtitle() ||
        resolvedBadge() ||
        resolvedLeadingActions() ||
        resolvedActions() ||
        quote(),
    );

  return (
    <section
      id={props.id}
      aria-label={props.ariaLabel}
      aria-busy={props.busy ? 'true' : undefined}
      data-embedded-section="true"
      data-nested={isNested() ? 'true' : undefined}
      class={cn('ura-embedded-section', isNested() && 'ura-embedded-section-nested', props.class)}
    >
      <Show when={hasHeader()}>
        <header class="ura-embedded-header">
          <div class="ura-embedded-heading-group">
            <div class="ura-embedded-heading">
              <Show when={resolvedTitle()}>
                <h4 class="ura-embedded-title">{resolvedTitle()}</h4>
              </Show>
              {resolvedBadge()}
              {resolvedLeadingActions()}
            </div>
            <Show when={resolvedSubtitle()}>
              <p class="ura-embedded-subtitle">{resolvedSubtitle()}</p>
            </Show>
          </div>

          <Show when={resolvedActions() || quote()}>
            <div class="ura-embedded-actions">
              {resolvedActions()}
              <Show when={quote()}>
                {(onQuote) => (
                  <Button
                    size="xs"
                    variant="ghost"
                    class="ura-embedded-quote-btn"
                    onClick={(event) => onQuote()(event.currentTarget)}
                  >
                    <MessageSquareQuote class="w-3 h-3 stroke-icon" aria-hidden="true" />
                    <span>{props.quoteLabel ?? 'Comment'}</span>
                  </Button>
                )}
              </Show>
            </div>
          </Show>
        </header>
      </Show>

      <div class="ura-embedded-body">{props.children}</div>

      <Show when={resolvedFooter()}>
        <div class="ura-embedded-footer">{resolvedFooter()}</div>
      </Show>

      <Show when={resolvedCaption()}>
        <p class="ura-embedded-caption">{resolvedCaption()}</p>
      </Show>
    </section>
  );
}
