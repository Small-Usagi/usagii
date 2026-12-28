import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

/** Props for {@link PickRow}. */
export interface PickRowProps {
  readonly icon: JSX.Element;
  readonly label: string;
  /** A line below the value: what it means, or what is wrong with it. */
  readonly note?: JSX.Element;
  /** A `Select` with `hideLabel`, or another control that names itself. */
  readonly children: JSX.Element;
}

/**
 * @primitive PickRow
 * @invariants
 * - A row of a list of choices: icon, name, value. Icons, names and values line up between rows.
 * - A `Select` inside loses its box, and the whole row opens it.
 * - `label` is only seen: the control inside carries the accessible name.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTargetFields` (`features/automations`: session, project, agent, model)
 */
export function PickRow(props: PickRowProps): JSX.Element {
  return (
    <div class="ura-pick-row">
      <span class="ura-pick-row-icon" aria-hidden="true">
        {props.icon}
      </span>
      <span class="ura-pick-row-label" aria-hidden="true">
        {props.label}
      </span>
      <div class="ura-pick-row-value">
        {props.children}
        <Show when={props.note}>{(note) => <div class="ura-pick-row-note">{note()}</div>}</Show>
      </div>
    </div>
  );
}
