import type { JSX } from '@solidjs/web';
import { Button, InlineAlert, usePrimitiveTranslate } from '../../../primitives';

/**
 * A settings page or section that couldn't load or save, as a boxed alert. Without a `message` it says these settings
 * couldn't be loaded, or saved once they are `loaded`. `onRetry` adds Try again.
 */
export function SettingsError(props: {
  readonly message?: string;
  readonly loaded?: boolean;
  readonly onRetry?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <InlineAlert
      message={
        props.message ?? t(props.loaded ? 'settingsShared.saveFailed' : 'settingsShared.loadFailed')
      }
      action={
        props.onRetry && (
          <Button size="xs" variant="secondary" onClick={() => props.onRetry?.()}>
            {t('settingsShared.retry')}
          </Button>
        )
      }
    />
  );
}
