/** Where installing a harness stands: the step it is at with a bar, why it failed, or how big it is. */
import type { JSX } from '@solidjs/web';
import type { HarnessInstall } from '@usagii/shared';
import { Match, Show, Switch as Switcher } from 'solid-js';
import { usePrimitiveTranslate } from '../../../components/primitives';
import type { CatalogKey } from '../../../i18n/types';
import { ProgressBar } from '../../../primitives/display';

const ERRORS: Record<NonNullable<HarnessInstall['error']>, CatalogKey> = {
  offline: 'harnessesPage.install.offline',
  download_failed: 'harnessesPage.install.failed',
  not_working: 'harnessesPage.install.notWorking',
};

export const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

export function InstallStatus(props: {
  readonly install: HarnessInstall;
  readonly name: string;
  /** Shown when nothing is happening. */
  readonly children?: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const job = () => props.install.job;
  const step = (): string => {
    const now = job();
    if (!now || now.phase === 'preparing') return t('harnessesPage.install.preparing');
    if (now.phase === 'checking') return t('harnessesPage.install.checking');
    const received = megabytes(now.received);
    return now.total === null
      ? t('harnessesPage.install.downloading', { received })
      : t('harnessesPage.install.downloadingOf', { received, total: megabytes(now.total) });
  };
  const percent = (): number | undefined => {
    const now = job();
    return now?.phase === 'downloading' && now.total !== null
      ? (now.received / now.total) * 100
      : undefined;
  };
  return (
    <span class="ura-set-install-status">
      <span role="status">
        <Switcher fallback={props.children}>
          <Match when={job()}>{step()}</Match>
          <Match when={props.install.error}>
            {(error) => <span class="ura-set-error-text">{t(ERRORS[error()])}</span>}
          </Match>
        </Switcher>
      </span>
      <Show when={job()}>
        <ProgressBar
          value={percent()}
          tone="accent"
          ariaLabel={t('harnessesPage.install.progressAria', { name: props.name })}
        />
      </Show>
    </span>
  );
}
