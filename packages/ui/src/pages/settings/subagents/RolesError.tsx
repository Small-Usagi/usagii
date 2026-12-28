import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import type { SubagentSettingsStore } from '../../../lib/subagent-settings';
import { usePrimitiveTranslate } from '../../../primitives';
import { SettingsError } from '../shared/SettingsError';

/** Why the roles couldn't be loaded or saved; a failed load can be tried again. */
export function RolesError(props: {
  readonly store: Pick<SubagentSettingsStore, 'lastError' | 'syncFromEngine'>;
  /** The last edit's own problem, shown first. */
  readonly action: CatalogKey | null;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const key = (): CatalogKey | null => {
    if (props.action) return props.action;
    const error = props.store.lastError();
    if (error === 'sync_failed') return 'subagentsPage.error.sync';
    return error === 'write_failed' ? 'subagentsPage.error.save' : null;
  };
  return (
    <Show when={key()}>
      {(text) => (
        <SettingsError
          message={t(text())}
          onRetry={
            text() === 'subagentsPage.error.sync'
              ? () => void props.store.syncFromEngine()
              : undefined
          }
        />
      )}
    </Show>
  );
}
