import type { JSX } from '@solidjs/web';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { ShimmerText } from '../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';

/**
 * Calm placeholder shown while a GenUI block streams its first complete element: a busy
 * `<EmbeddedSection />` titled "Generating view…" with three soft pulsing lines, without heavy
 * card chrome or a header pill. The pulse is opacity-only and stops under reduced motion.
 */
export function GenUiSkeleton(): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <EmbeddedSection busy title={<ShimmerText active>{t('genui.streaming')}</ShimmerText>}>
      <div class="ura-genui-skeleton" aria-hidden="true">
        <div class="ura-genui-streaming-skeleton" data-line="1" />
        <div class="ura-genui-streaming-skeleton" data-line="2" />
        <div class="ura-genui-streaming-skeleton" data-line="3" />
      </div>
    </EmbeddedSection>
  );
}
