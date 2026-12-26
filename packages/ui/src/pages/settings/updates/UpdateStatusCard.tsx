import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import type { SupportedLocale } from '../../../i18n/types';
import {
  formatDate,
  formatSize,
  formatWhen,
  type UpdateMoment,
  type UpdateStatus,
} from '../../../lib/update-status';
import { MoonProgress } from '../../../primitives';
import { Button } from '../../../primitives/controls/Button';
import { Clock, Download, ExternalLink, RefreshCw, type Sun, X } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { hasNotes, ReleaseNotes } from './ReleaseNotes';

const icon = (Glyph: typeof Sun) => <Glyph class="stroke-icon w-4 h-4" aria-hidden="true" />;

const SHOWS_NOTES: ReadonlySet<UpdateMoment> = new Set([
  'updated',
  'available',
  'downloading',
  'ready',
  'busy',
  'waiting',
  'installing',
]);

/** The top of the Updates tab: what is going on, the one thing to do next, and what the new version brings. */
export function UpdateStatusCard(props: {
  readonly status: UpdateStatus;
  readonly locale: SupportedLocale;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const moment = (): UpdateMoment => props.status.moment();
  const is = (...moments: readonly UpdateMoment[]): boolean => moments.includes(moment());

  const title = (): string => {
    const version = props.status.target();
    switch (moment()) {
      case 'unknown':
      case 'idle':
        return t('updates.version.label', { version: props.status.version() || '...' });
      case 'checking':
        return t('updates.status.checking');
      case 'current':
        return t('updates.card.current');
      case 'updated':
        return t('updates.card.updated', { version: props.status.version() });
      case 'offline':
        return t('updates.card.offline');
      case 'available':
        return t('updates.card.available', { version });
      case 'downloading':
        return t('updates.card.downloading', { version });
      case 'ready':
        return t('updates.card.ready');
      case 'busy': {
        const count = props.status.state().working;
        return count === 1 ? t('updates.card.busy.one') : t('updates.card.busy.many', { count });
      }
      case 'waiting':
        return t('updates.card.waiting');
      case 'installing':
        return t('updates.card.installing', { version });
      case 'refused':
        return t('updates.card.refused');
      case 'failed':
        return t('updates.card.failed');
    }
  };

  const info = (): string => {
    const version = props.status.version();
    if (props.status.backupFailed()) return t('updates.error.backup');
    switch (moment()) {
      case 'unknown':
        return t('updates.status.unknown');
      case 'idle':
        return t('updates.status.idle');
      case 'checking':
        return t('updates.card.youHave', { version });
      case 'current':
        return t('updates.card.current.info', {
          version,
          when: formatWhen(props.status.last()?.checkedAt ?? Date.now(), props.locale),
        });
      case 'updated':
        return t('updates.card.updated.info', { version: props.status.updatedFrom() ?? '' });
      case 'offline':
        return t('updates.card.offline.info', { version });
      case 'available': {
        const release = props.status.release(props.status.target());
        const date = formatDate(release?.date ?? '', props.locale);
        return date
          ? t('updates.card.available.info', { date, version })
          : t('updates.card.youHave', { version });
      }
      case 'downloading': {
        const done = props.status.progress();
        return done === undefined
          ? t('updates.card.downloading.start')
          : t('updates.card.downloading.info', {
              percent: Math.floor(done * 100),
              size: formatSize(props.status.state().total ?? 0),
            });
      }
      case 'ready':
        return t('updates.card.ready.info');
      case 'busy':
        return props.status.state().working === 1
          ? t('updates.card.busy.info.one')
          : t('updates.card.busy.info.many');
      case 'waiting':
        return t('updates.card.waiting.info');
      case 'installing':
        return t('updates.card.installing.info');
      case 'refused':
        return t('updates.card.refused.info');
      case 'failed':
        return t('updates.card.failed.info');
    }
  };

  const wrong = (): boolean =>
    props.status.backupFailed() || is('refused', 'failed', 'offline', 'unknown');
  const notes = createMemo(() => {
    if (!SHOWS_NOTES.has(moment())) return undefined;
    const release = props.status.release(
      is('updated') ? props.status.version() : props.status.target(),
    );
    return release && hasNotes(release) ? release : undefined;
  });

  return (
    <div class="ura-set-stage" data-setting-id="updates.check">
      <div class="ura-set-stage-main">
        <div class="ura-set-stage-text">
          <h4 class="ura-set-stage-title">{title()}</h4>
          <p
            role={is('downloading') ? undefined : 'status'}
            class={wrong() ? 'ura-set-stage-info ura-set-error-text' : 'ura-set-stage-info'}
          >
            {info()}
          </p>
          <div class="ura-set-stage-actions">
            <Show when={is('available')}>
              <Button
                variant="primary"
                leadingIcon={icon(props.status.canInstall() ? Download : ExternalLink)}
                onClick={() => props.status.download()}
              >
                {t('updates.download')}
              </Button>
            </Show>
            <Show when={is('refused', 'failed')}>
              <Button
                variant="primary"
                leadingIcon={icon(RefreshCw)}
                onClick={() =>
                  props.status.target() ? props.status.download() : props.status.check()
                }
              >
                {t('updates.tryAgain')}
              </Button>
            </Show>
            <Show when={is('ready')}>
              <Button
                variant="primary"
                leadingIcon={icon(RefreshCw)}
                onClick={() => props.status.install('now')}
              >
                {t('updates.restart')}
              </Button>
            </Show>
            <Show when={is('busy')}>
              <Button
                variant="primary"
                leadingIcon={icon(Clock)}
                onClick={() => props.status.install('idle')}
              >
                {t('updates.restartWhenDone')}
              </Button>
              <Button
                variant="secondary"
                leadingIcon={icon(RefreshCw)}
                onClick={() => props.status.install('now', true)}
              >
                {t('updates.restartNow')}
              </Button>
            </Show>
            <Show when={is('downloading', 'waiting')}>
              <Button
                variant="secondary"
                leadingIcon={icon(X)}
                onClick={() => props.status.cancel()}
              >
                {t('updates.cancel')}
              </Button>
            </Show>
            <Show when={is('unknown', 'idle', 'checking', 'current', 'updated', 'offline')}>
              <Button
                variant="secondary"
                leadingIcon={icon(RefreshCw)}
                loading={is('checking')}
                onClick={() => props.status.check()}
              >
                {is('offline', 'unknown') ? t('updates.tryAgain') : t('updates.check')}
              </Button>
            </Show>
          </div>
        </div>
        <MoonProgress
          class="ura-set-stage-moon"
          value={props.status.lit()}
          label={is('downloading') ? title() : 'Usagii'}
          progress={is('downloading')}
        />
      </div>
      <Show when={notes()}>
        {(release) => (
          <div class="ura-set-stage-notes">
            <ReleaseNotes release={release()} />
          </div>
        )}
      </Show>
    </div>
  );
}
