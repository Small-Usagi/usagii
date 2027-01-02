/** Where a connection is used: one button per harness, under the row it belongs to. */
import type { JSX } from '@solidjs/web';
import { createUniqueId, For, Show } from 'solid-js';
import { HarnessLogo } from '../../../lib/HarnessLogo';
import { usePrimitiveTranslate } from '../../../primitives';
import { Check, Plus, SquareLock } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { SpinnerIcon } from '../../../primitives/shared-icons';
import type { HarnessOption } from './provider-data';

export function HarnessPicker(props: {
  readonly open: boolean;
  readonly label: string;
  readonly options: readonly HarnessOption[];
  readonly picked: readonly string[];
  readonly connecting: readonly string[];
  /** The only harness there is; shown, but nothing to choose. */
  readonly locked?: boolean;
  readonly onToggle: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const labelId = createUniqueId();
  const picked = (id: string) => props.picked.includes(id);
  const connecting = (id: string) => props.connecting.includes(id);
  /** At least one harness has to stay; switching the provider off is how to use none. */
  const last = (id: string) => picked(id) && props.picked.length === 1;
  const mark = (id: string) => {
    if (props.locked) return 'locked';
    if (connecting(id)) return 'busy';
    return picked(id) ? 'on' : 'off';
  };
  const content = (option: HarnessOption) => (
    <>
      <HarnessLogo harnessId={option.id} compact />
      <span class="ura-harness-select-label">{option.name}</span>
      <span class="ura-set-pick-mark" data-mark={mark(option.id)} aria-hidden="true">
        <Show when={!props.locked} fallback={<SquareLock class="stroke-icon w-3.5 h-3.5" />}>
          <span data-for="off">
            <Plus class="stroke-icon w-3.5 h-3.5" />
          </span>
          <span data-for="on">
            <Check class="stroke-icon w-3.5 h-3.5" />
          </span>
          <span data-for="busy">
            <Show when={connecting(option.id)}>
              <SpinnerIcon />
            </Show>
          </span>
        </Show>
      </span>
    </>
  );
  return (
    <Collapse open={props.open} lazy class="ura-set-picker">
      <div class="ura-set-key-harnesses">
        <p id={labelId} class="ura-set-key-harnesses-label">
          {props.label}
        </p>
        <fieldset class="ura-set-key-harnesses-options" aria-labelledby={labelId}>
          <For each={props.options} keyed={(option) => option.id}>
            {(option) => (
              <Show
                when={!props.locked}
                fallback={
                  <span class="ura-harness-select-card" data-selected="true" data-locked="true">
                    {content(option())}
                  </span>
                }
              >
                <button
                  type="button"
                  class="ura-harness-select-card"
                  aria-pressed={picked(option().id) ? 'true' : 'false'}
                  aria-busy={connecting(option().id) ? 'true' : undefined}
                  aria-disabled={last(option().id) ? 'true' : undefined}
                  data-tooltip={last(option().id) ? t('providersPage.harness.needsOne') : undefined}
                  data-selected={picked(option().id) ? 'true' : undefined}
                  onClick={() => props.onToggle(option().id)}
                >
                  {content(option())}
                </button>
              </Show>
            )}
          </For>
        </fieldset>
      </div>
    </Collapse>
  );
}
