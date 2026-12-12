import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Badge } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiSkeletonProps {
  /** Capability tier shown as a small info badge, e.g. `frontier-spec`. */
  readonly tier?: string;
}

/**
 * Calm placeholder shown while a GenUI block streams its first complete element: a busy
 * `<EmbeddedSection />` titled "Generating view…" with the tier badge and three soft pulsing
 * lines, without heavy card chrome. The pulse is opacity-only and stops under reduced motion.
 */
export function GenUiSkeleton(props: GenUiSkeletonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <EmbeddedSection
      busy
      title={t('genui.streaming')}
      badge={<Show when={props.tier}>{(tier) => <Badge tone="info">{tier()}</Badge>}</Show>}
    >
      <div class="ura-genui-skeleton" aria-hidden="true">
        <div class="ura-genui-streaming-skeleton" data-line="1" />
        <div class="ura-genui-streaming-skeleton" data-line="2" />
        <div class="ura-genui-streaming-skeleton" data-line="3" />
      </div>
    </EmbeddedSection>
  );
}
