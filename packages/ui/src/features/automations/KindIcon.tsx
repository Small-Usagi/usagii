import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { Bot, Clock, Zap } from '../../primitives/icon';

const KIND_ICONS = { schedule: Clock, event: Zap, hook: Bot } as const;

/** The glyph of what starts an automation. */
export function KindIcon(props: { readonly kind: keyof typeof KIND_ICONS }): JSX.Element {
  return (
    <Dynamic
      component={KIND_ICONS[props.kind]}
      class="stroke-icon ura-auto-glyph"
      aria-hidden="true"
    />
  );
}
