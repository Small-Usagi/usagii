import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import {
  getProviderIcon,
  providerColorIconUrl,
  providerIconTint,
  providerIconUrl,
} from '../../../lib/provider-icon-catalog';
import { Plug } from '../../../primitives/icon';

/** What to look a model's provider mark up by. */
export const markIdOf = (model?: { iconId?: string; providerId?: string }): string | undefined =>
  model?.iconId ?? model?.providerId;

/**
 * A provider's mark: its brand icon from the catalog, or a plug for custom endpoints without one.
 * `mono` draws the monochrome mark in the surrounding text colour instead of the brand's colours.
 */
export function ProviderMark(props: { providerId?: string; mono?: boolean }): JSX.Element {
  const entry = () => (props.providerId ? getProviderIcon(props.providerId) : null);
  return (
    <Show
      when={entry()}
      fallback={<Plug class="ura-cmp-icon-sm ura-cmp-provider-plug" aria-hidden="true" />}
    >
      {(icon) => (
        <Show
          when={!props.mono && providerColorIconUrl(icon())}
          fallback={
            <span
              aria-hidden="true"
              class="ura-cmp-provider-mark ura-cmp-logo-mask"
              style={{
                '--ura-provider-logo-src': `url("${providerIconUrl(icon())}")`,
                '--ura-provider-logo-tint': props.mono ? 'currentColor' : providerIconTint(icon()),
              }}
            />
          }
        >
          {(src) => <img alt="" aria-hidden="true" class="ura-cmp-provider-mark" src={src()} />}
        </Show>
      )}
    </Show>
  );
}
