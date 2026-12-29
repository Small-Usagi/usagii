import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { IconButton } from '../controls/IconButton';
import { Bot, Pause, Play, Square } from '../icon';
import { OrbitalIconSpinner } from '../motion/OrbitalIconSpinner';

/** Resolved strings for {@link ComputerControlPill}. */
export interface ComputerControlPillLabels {
  readonly group: string;
  /** What is going on, with the app's name in it. */
  readonly status: string;
  readonly goOn: string;
  readonly stop: string;
}

/** Props for {@link ComputerControlPill}. */
export interface ComputerControlPillProps {
  /** The user stepped in, and the agent waits for their yes. */
  readonly paused: boolean;
  readonly labels: ComputerControlPillLabels;
  /** Key caps of the stop shortcut. Written out, since a small window has no room for a tooltip. */
  readonly keys: readonly string[];
  readonly onGoOn: () => void;
  readonly onStop: () => void;
}

/**
 * @primitive ComputerControlPill
 * @invariants
 * - Says which app an agent controls, and stops it. Shares its look with `<BrowserControlPill />`.
 * - Stop is the last thing in the row, so with a fixed right edge it stays put when the text or the buttons change.
 * - "Go on" shows only while paused; the stop shortcut only while the agent acts.
 * - The glyph orbits only while the agent acts, and is still under reduced motion.
 * - Zero imports from `features/*` or domain schemas; strings and callbacks come in as props.
 * @consumers `src/control-pill.tsx`, the window over other apps
 */
export function ComputerControlPill(props: ComputerControlPillProps): JSX.Element {
  return (
    <div class="inline-flex py-px rounded-pill border border-solid border-border-subtle bg-bg-canvas">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot sit inside a toolbar row */}
      <div
        role="group"
        aria-label={props.labels.group}
        class="ura-browser-control"
        data-status={props.paused ? 'human' : 'agent'}
      >
        <OrbitalIconSpinner active={!props.paused}>
          <Show
            when={props.paused}
            fallback={<Bot size={14} aria-hidden="true" class="stroke-icon" />}
          >
            <Pause size={14} aria-hidden="true" class="stroke-icon" />
          </Show>
        </OrbitalIconSpinner>
        <span
          role="status"
          class="ura-browser-control-text max-w-72 truncate text-caption font-label text-fg-primary"
        >
          {props.labels.status}
        </span>
        <Show
          when={props.paused}
          fallback={
            <Show when={props.keys.length > 0}>
              <span class="inline-flex items-center gap-1 pr-1" aria-hidden="true">
                <For each={props.keys}>{(key) => <kbd class="ura-command-kbd">{key}</kbd>}</For>
              </span>
            </Show>
          }
        >
          <IconButton
            size="xs"
            variant="primary"
            ariaLabel={props.labels.goOn}
            icon={<Play aria-hidden="true" class="stroke-icon" />}
            onClick={() => props.onGoOn()}
          />
        </Show>
        <IconButton
          size="xs"
          ariaLabel={props.labels.stop}
          icon={<Square aria-hidden="true" class="stroke-icon" />}
          onClick={() => props.onStop()}
        />
      </div>
    </div>
  );
}
