import type { JSX } from '@solidjs/web';
import type { HarnessModelChoice } from '@usagii/shared';
import { Show } from 'solid-js';
import { IconButton } from '../../../primitives/controls/IconButton';
import { PickRow, type PickRowProps } from '../../../primitives/controls/PickRow';
import { X } from '../../../primitives/icon';
import { HarnessModelField } from './HarnessModelField';

export interface HarnessModelRowProps extends Omit<PickRowProps, 'children'> {
  readonly value: HarnessModelChoice | null;
  readonly onChange: (value: HarnessModelChoice) => void;
  /** Shown while `value` is `null`. */
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** Shows a small x on hover and focus that drops the choice. */
  readonly onReset?: () => void;
  readonly resetLabel?: string;
}

/**
 * A model as a row of choices: the whole row opens the model picker, the effort and the reset sit at its end.
 * The one model setting: the automation builder, and with `stacked` Settings: Agents, Subagents, Project and the
 * summary model in Context.
 */
export function HarnessModelRow(props: HarnessModelRowProps): JSX.Element {
  return (
    <PickRow
      icon={props.icon}
      label={props.label}
      note={props.note}
      stacked={props.stacked}
      settingId={props.settingId}
    >
      <div class="ura-model-row">
        <HarnessModelField
          placeholder={props.placeholder}
          value={props.value}
          disabled={props.disabled}
          onChange={props.onChange}
        />
        <Show when={props.onReset}>
          <IconButton
            ariaLabel={props.resetLabel ?? ''}
            title={props.resetLabel}
            size="sm"
            disabled={props.disabled}
            icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
            onClick={() => props.onReset?.()}
          />
        </Show>
      </div>
    </PickRow>
  );
}
