/** The last section of a page: one titled card whose hold button resets, deletes or removes everything above it. */
import type { JSX } from '@solidjs/web';
import { HoldToConfirmButton } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { RotateCcw, Trash2 } from '../../primitives/icon';
import { rowIcon } from './row-icon';

const ACTIONS = {
  reset: { title: 'Defaults', hold: 'Hold to reset', done: 'Reset' },
  delete: { title: 'Delete', hold: 'Hold to delete', done: 'Deleted' },
  remove: { title: 'Remove', hold: 'Hold to remove', done: 'Removed' },
};

export function ResetSection(props: {
  readonly id: string;
  /** `delete` and `remove` are red and do not come back. */
  readonly action?: keyof typeof ACTIONS;
  /** Section heading, when the action's own one does not cover the rows. */
  readonly title?: string;
  readonly label: string;
  readonly description: string;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  /** Rows above the hold button's. */
  readonly children?: JSX.Element;
  readonly onConfirm: () => void;
}) {
  const heading = () => `ura-set-h-reset-${props.id}`;
  const action = () => ACTIONS[props.action ?? 'reset'];
  const resets = () => (props.action ?? 'reset') === 'reset';
  const title = () => props.title ?? action().title;
  return (
    <section class="ura-set-section" aria-labelledby={heading()}>
      <h3 id={heading()} class="ura-set-section-title">
        {title()}
      </h3>
      <PropertyGroup label={title()}>
        {props.children}
        <PropertyRow
          label={props.label}
          description={<span role="status">{props.description}</span>}
          settingId={`${props.id}.reset`}
          leading={rowIcon(resets() ? RotateCcw : Trash2)}
        >
          <HoldToConfirmButton
            variant={resets() ? 'secondary' : 'destructive'}
            label={action().hold}
            ariaLabel={props.ariaLabel}
            holdingLabel="Keep holding"
            confirmedLabel={action().done}
            resetAfterMs={resets() ? 1200 : undefined}
            disabled={props.disabled}
            onConfirm={() => props.onConfirm()}
          />
        </PropertyRow>
      </PropertyGroup>
    </section>
  );
}
