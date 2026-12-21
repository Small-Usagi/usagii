import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import { ChevronRight } from '../icon';

/** Props for {@link DisclosurePill}. */
export interface DisclosurePillProps {
  /** Whether the region it controls is shown. */
  readonly expanded: boolean;
  readonly onToggle: () => void;
  /** Accessible name, such as "Show 3 subagents"; the visible content is usually just an icon and a count. */
  readonly label: string;
  /** Id of the region it shows and hides (`aria-controls`). */
  readonly controls?: string;
  readonly class?: string;
  /** Content after the chevron: typically an icon and a count. */
  readonly children?: JSX.Element;
}

/**
 * @primitive DisclosurePill
 * @invariants
 * - A compact `9999px` pill button (20px tall) that shows and hides a region: a `ChevronRight`
 *   (`.ura-chevron`, turns 90deg on `--ura-spring-snappy` when expanded) then its children.
 * - `aria-expanded` mirrors `expanded`; `aria-controls` names the region when given.
 * - Its click never reaches the row it sits in (it stops propagation), and it carries
 *   `data-sb-nodrag` so pressing it never starts a sidebar drag; pointer-downs still bubble, so
 *   document-level outside-click handlers keep working.
 * - Hover and expanded fill: `--ura-element-fill-hover`; text `--ura-fg-muted`, `--ura-fg-primary`
 *   on hover or when expanded. No domain types; the caller supplies the label and content.
 * @consumers `ThreadRow` (subagents under their session in the sessions pane)
 */
export function DisclosurePill(props: DisclosurePillProps): JSX.Element {
  return (
    <button
      type="button"
      class={cn('ura-disclosure-pill', props.class)}
      aria-expanded={props.expanded ? 'true' : 'false'}
      aria-controls={props.controls}
      aria-label={props.label}
      title={props.label}
      data-open={props.expanded ? 'true' : 'false'}
      data-sb-nodrag
      onClick={(event) => {
        event.stopPropagation();
        props.onToggle();
      }}
    >
      <ChevronRight class="stroke-icon ura-chevron ura-disclosure-pill-chev" aria-hidden="true" />
      {props.children}
    </button>
  );
}
