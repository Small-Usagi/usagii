import type { JSX } from '@solidjs/web';
import { Button } from '../../../primitives/controls/Button';
import { EmptyState } from '../../../primitives/display/EmptyState';
import { Settings } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';

/**
 * The model picker's empty state while no harness is turned on: a short title and line, and a primary
 * Open Settings button when the host can open the harness settings.
 */
export function ModelPickerNoHarness(props: { readonly onOpenSettings?: () => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <EmptyState
      compact
      class="ura-cmp-no-harness"
      icon={<Settings class="stroke-icon w-5 h-5" aria-hidden="true" />}
      title={t('chat.composer.noHarnessesTitle')}
      description={t('chat.composer.noHarnessesBody')}
      action={
        props.onOpenSettings ? (
          <Button variant="primary" size="sm" onClick={() => props.onOpenSettings?.()}>
            <Settings class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{t('chat.composer.noHarnessesAction')}</span>
          </Button>
        ) : undefined
      }
    />
  );
}
