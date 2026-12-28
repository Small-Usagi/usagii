import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

/** Props for {@link PickRow}. */
export interface PickRowProps {
  /** Left out, the name gets half the row, for names that are whole questions. */
  readonly icon?: JSX.Element;
  readonly label: string;
  /** The name above the value instead of beside it, for wide rows such as Settings cards. */
  readonly stacked?: boolean;
  /** Search anchor, see `PropertyRow.settingId`. */
  readonly settingId?: string;
  /** A line below the value: what it means, or what is wrong with it. */
  readonly note?: JSX.Element;
  /** A `Select` with `hideLabel`, or another control that names itself. */
  readonly children: JSX.Element;
}

/**
 * @primitive PickRow
 * @invariants
 * - A row of a list of choices: icon, name, value. Icons, names and values line up between rows.
 * - A `Select` inside loses its box, and the whole row opens it; an `Input` only loses its box.
 * - `stacked` puts the name above the value and lines up with `<PropertyRow />` in a `<PropertyGroup />`.
 * - `label` is only seen: the control inside carries the accessible name.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTargetFields` (`features/automations`: session, project, agent, model), `AutomationAdvanced` (timing),
 *   `HarnessModelRow` (Settings models)
 */
export function PickRow(props: PickRowProps): JSX.Element {
  return (
    <div
      class="ura-pick-row"
      data-wide={props.icon || props.stacked ? undefined : 'true'}
      data-stacked={props.stacked ? 'true' : undefined}
      data-setting-id={props.settingId}
    >
      <Show when={props.icon}>
        <span class="ura-pick-row-icon" aria-hidden="true">
          {props.icon}
        </span>
      </Show>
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
