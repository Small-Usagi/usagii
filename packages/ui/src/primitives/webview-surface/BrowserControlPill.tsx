import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { IconButton } from '../controls/IconButton';
import { Bot, Hand, Lock, Square } from '../icon';
import { OrbitalIconSpinner } from '../motion/OrbitalIconSpinner';

/** Who drives the surface: an agent, the user, or an agent waiting on a credential prompt. */
export type BrowserControlPillStatus = 'agent' | 'human' | 'credential';

/** Resolved strings for {@link BrowserControlPill}. */
export interface BrowserControlPillLabels {
  readonly group: string;
  readonly agent: string;
  readonly human: string;
  readonly credential: string;
  readonly takeOver: string;
  readonly handBack: string;
  readonly stop: string;
}

/** Props for {@link BrowserControlPill}. */
export interface BrowserControlPillProps {
  readonly status: BrowserControlPillStatus;
  readonly labels: BrowserControlPillLabels;
  /** Names the controlling session in the status tooltip. */
  readonly ownerLabel?: string | null;
  /** Hides the status text visually in narrow panes; it stays available to screen readers. */
  readonly compact?: boolean;
  readonly onTakeOver: () => void;
  readonly onHandBack: () => void;
  readonly onStop: () => void;
}

/**
 * @primitive BrowserControlPill
 * @invariants
 * - Lives in host chrome beside the address field, never over or inside a `<WebView2Surface />`: the page cannot cover, imitate or click it, and it needs no `SetWindowRgn` cutout.
 * - 28px tall like its toolbar neighbours: status glyph, short status text and two 24px `<IconButton />`s that keep their place when the status changes. No text buttons.
 * - The glyph orbits only while an agent drives. The caller mounts the pill only while the surface is controlled, so it never claims an idle agent is in control.
 * - Still under `data-instant-motion="true"`, `data-reduced-motion="true"` and `prefers-reduced-motion`.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas; strings and callbacks come in as props.
 * @consumers `<BrowserPreviewPanel />`; future computer-use, end-to-end recording and detached browser panes
 */
export function BrowserControlPill(props: BrowserControlPillProps): JSX.Element {
  const human = createMemo(() => props.status === 'human');
  const statusText = createMemo(() => props.labels[props.status]);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot sit inside a toolbar row
    <div
      role="group"
      aria-label={props.labels.group}
      class="ura-browser-control"
      data-status={props.status}
    >
      <span
        class="inline-flex items-center"
        data-tooltip={props.ownerLabel ? `${statusText()} · ${props.ownerLabel}` : statusText()}
      >
        <OrbitalIconSpinner active={props.status === 'agent'}>
          <Show
            when={props.status === 'credential'}
            fallback={<Bot size={14} aria-hidden="true" class="stroke-icon" />}
          >
            <Lock size={14} aria-hidden="true" class="stroke-icon" />
          </Show>
        </OrbitalIconSpinner>
        <span
          role="status"
          class={cn('text-caption font-label text-fg-primary', {
            'ura-browser-control-text': !props.compact,
            'sr-only': Boolean(props.compact),
          })}
        >
          {statusText()}
        </span>
      </span>
      <IconButton
        size="xs"
        variant={human() ? 'primary' : 'ghost'}
        ariaLabel={human() ? props.labels.handBack : props.labels.takeOver}
        dataTooltip={human() ? props.labels.handBack : props.labels.takeOver}
        icon={<Hand aria-hidden="true" class="stroke-icon" />}
        onClick={() => (human() ? props.onHandBack() : props.onTakeOver())}
      />
      <IconButton
        size="xs"
        ariaLabel={props.labels.stop}
        dataTooltip={props.labels.stop}
        icon={<Square aria-hidden="true" class="stroke-icon" />}
        onClick={() => props.onStop()}
      />
    </div>
  );
}
