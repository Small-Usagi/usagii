import type { JSX } from '@solidjs/web';
import type { BackupEntry, BackupReason, BackupSettings } from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { CatalogKey, SupportedLocale } from '../../../i18n/types';
import { useAppRpc } from '../../../lib/app-rpc';
import { useAppSetting } from '../../../lib/app-settings';
import type { DirectoryPickerFn, FilePickerFn } from '../../../lib/file-picker';
import { formatSize, formatWhen } from '../../../lib/update-status';
import { IconButton, NumberStepper } from '../../../primitives/controls';
import { Button } from '../../../primitives/controls/Button';
import { SegmentedControl } from '../../../primitives/controls/SegmentedControl';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import {
  Archive,
  File,
  Folder,
  History,
  Layers,
  RefreshCw,
  Trash2,
  X,
} from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { rowIcon } from '../shared/SettingsRows';

const DAYS = 14;
const OLDER = 'older';

type Asking = { readonly id: string; readonly what: 'restore' | 'delete' };

const dayKey = (at: number | Date): string => new Date(at).toDateString();

/** Why a restore was refused, when there is something the user can do about it. */
function restoreError(error: unknown): CatalogKey {
  const code = (error as { readonly code?: unknown } | null)?.code;
  if (code === 'backup_too_new') return 'backups.error.tooNew';
  if (code === 'not_a_backup') return 'backups.error.notBackup';
  return 'backups.error.restore';
}

/** Backups by day, going back to one, and how they are made. */
export function BackupsSection(props: {
  readonly id: string;
  readonly locale: SupportedLocale;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly pickFile?: FilePickerFn;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const backupSetting = useAppSetting('backup');
  const [folder, setFolder] = createSignal('');
  const [backups, setBackups] = createSignal<readonly BackupEntry[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const [backupsError, setBackupsError] = createSignal<CatalogKey | null>(null);
  const [making, setMaking] = createSignal(false);
  const [asking, setAsking] = createSignal<Asking | null>(null);
  const [file, setFile] = createSignal<string | null>(null);
  const [working, setWorking] = createSignal(0);
  const [restored, setRestored] = createSignal(false);
  const [restoreNote, setRestoreNote] = createSignal(false);
  const [picked, setPicked] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  let alive = true;
  let backupsSeq = 0;

  const loadBackups = (): void => {
    const seq = ++backupsSeq;
    void rpc.call('backups.list', {}).then(
      (result) => {
        if (!alive || seq !== backupsSeq) return;
        setFolder(result.folder);
        setBackups(result.backups);
        setLoaded(true);
        setWorking(result.working);
        setRestored(result.restored);
        setBackupsError(null);
      },
      () => {
        if (!alive || seq !== backupsSeq) return;
        setBackupsError('backups.error.list');
      },
    );
  };

  const stops = [
    rpc.on('backups.changed', () => loadBackups()),
    rpc.onReconnect(() => loadBackups()),
  ];
  loadBackups();
  onCleanup(() => {
    alive = false;
    for (const stop of stops) stop();
  });
  const saveBackup = async (patch: Partial<BackupSettings>): Promise<void> => {
    if (backupSetting.ready()) await backupSetting.save(patch);
  };

  const makeBackup = async (): Promise<void> => {
    if (making()) return;
    setMaking(true);
    setBackupsError(null);
    try {
      await rpc.call('backups.create', {});
      if (alive) loadBackups();
    } catch {
      if (alive) setBackupsError('backups.error.create');
    } finally {
      if (alive) setMaking(false);
    }
  };

  const openFolder = async (): Promise<void> => {
    try {
      await rpc.call('backups.openFolder', {});
    } catch {
      if (alive) setBackupsError('backups.error.folder');
    }
  };

  const changeFolder = async (): Promise<void> => {
    if (!props.pickDirectory) return;
    try {
      const chosen = await props.pickDirectory(t('backups.folder.choose'));
      if (!chosen) return;
      await saveBackup({ folder: chosen });
      if (alive) loadBackups();
    } catch {
      if (alive) setBackupsError('backups.error.folder');
    }
  };

  /** The counts and the list may be minutes old, so they are read again before asking. */
  const ask = (what: Asking | null): void => {
    setAsking(what);
    setFile(null);
    if (what?.what === 'restore') loadBackups();
  };

  const chooseFile = async (): Promise<void> => {
    if (!props.pickFile) return;
    setBackupsError(null);
    try {
      const chosen = await props.pickFile(t('backups.file.choose'), t('backups.file.kind'), {
        extensions: ['sqlite'],
      });
      if (!chosen || !alive) return;
      setAsking(null);
      loadBackups();
      setFile(chosen);
    } catch {
      if (alive) setBackupsError('backups.error.restore');
    }
  };

  const closeRestored = (): void => {
    setRestored(false);
    void rpc.call('backups.dismissRestored', {}).catch(() => undefined);
  };

  const restore = async (call: () => Promise<{ readonly restarting: boolean }>): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setBackupsError(null);
    setRestoreNote(false);
    try {
      const result = await call();
      if (!alive) return;
      setAsking(null);
      setFile(null);
      if (!result.restarting) setRestoreNote(true);
      loadBackups();
    } catch (error) {
      if (!alive) return;
      setAsking(null);
      setFile(null);
      setBackupsError(restoreError(error));
    } finally {
      if (alive) setBusy(false);
    }
  };

  const deleteBackup = async (id: string): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setBackupsError(null);
    try {
      await rpc.call('backups.delete', { id });
      if (!alive) return;
      setAsking(null);
      loadBackups();
    } catch {
      if (!alive) return;
      setAsking(null);
      setBackupsError('backups.error.delete');
    } finally {
      if (alive) setBusy(false);
    }
  };

  const restoreInfo = (): string => {
    if (working() === 0) return t('backups.restoreConfirmInfo');
    return working() === 1
      ? t('backups.restoreConfirmInfo.one')
      : t('backups.restoreConfirmInfo.many', { count: working() });
  };

  const days = createMemo(() => {
    const today = new Date();
    const list = backups();
    return Array.from({ length: DAYS }, (_, index) => {
      const back = DAYS - 1 - index;
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
      const id = dayKey(date);
      return { id, date, today: back === 0, has: list.some((b) => dayKey(b.createdAt) === id) };
    });
  });
  const slotOf = (entry: BackupEntry): string => {
    const id = dayKey(entry.createdAt);
    return days().some((day) => day.id === id) ? id : OLDER;
  };
  const hasOlder = createMemo(() => backups().some((entry) => slotOf(entry) === OLDER));
  /** The chosen day, or the newest one with a backup. */
  const slot = createMemo(() => {
    const [newest] = backups();
    const chosen = picked();
    if (chosen && backups().some((entry) => slotOf(entry) === chosen)) return chosen;
    return newest ? slotOf(newest) : '';
  });
  const chosen = createMemo(() => backups().filter((entry) => slotOf(entry) === slot()));
  const pick = (id: string): void => {
    ask(null);
    setPicked(id);
  };
  const title = (): string => {
    const [newest] = backups();
    if (!newest) return loaded() ? t('backups.empty') : t('backups.title');
    if (dayKey(newest.createdAt) !== dayKey(Date.now())) {
      return t('backups.card.last', { when: formatWhen(newest.createdAt, props.locale) });
    }
    const time = new Intl.DateTimeFormat(props.locale, { timeStyle: 'short' });
    return t('backups.card.today', { time: time.format(newest.createdAt) });
  };
  const longDay = (date: Date): string =>
    new Intl.DateTimeFormat(props.locale, { dateStyle: 'long' }).format(date);

  return (
    <section id={props.id} class="ura-set-section" aria-labelledby="ura-set-h-backups">
      <h3 id="ura-set-h-backups" class="ura-set-section-title">
        {t('backups.title')}
      </h3>
      <Show when={restored()}>
        <PropertyGroup label={t('backups.title')}>
          <PropertyRow
            label={t('backups.restored.label')}
            description={t('backups.restored.info')}
            settingId="backups.restored"
            leading={rowIcon(RefreshCw)}
          >
            <IconButton
              ariaLabel={t('backups.restored.close')}
              icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={closeRestored}
            />
          </PropertyRow>
        </PropertyGroup>
      </Show>
      <div class="ura-set-stage">
        <div class="ura-set-stage-main">
          <div class="ura-set-stage-text">
            <h4 class="ura-set-stage-title">{title()}</h4>
            <p class="ura-set-stage-info">{t('backups.now.info')}</p>
            <div class="ura-set-stage-actions">
              <span data-setting-id="backups.create">
                <Button
                  variant="primary"
                  leadingIcon={<Archive class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  loading={making()}
                  loadingLabel={t('backups.now.making')}
                  onClick={() => void makeBackup()}
                >
                  {t('backups.now.label')}
                </Button>
              </span>
              <span data-setting-id="backups.file">
                <Button
                  variant="secondary"
                  leadingIcon={<File class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  disabled={!props.pickFile}
                  onClick={() => void chooseFile()}
                >
                  {t('backups.file.button')}
                </Button>
              </span>
            </div>
          </div>
        </div>
        <Show when={backupsError()}>
          {(key) => (
            <p class="ura-set-stage-message ura-set-error-text" role="status">
              {t(key())}
            </p>
          )}
        </Show>
        <Show when={restoreNote()}>
          <p class="ura-set-stage-message" role="status">
            {t('backups.restore.note')}
          </p>
        </Show>

        <Show when={file()}>
          {(path) => (
            <div class="ura-set-stage-rows">
              <PropertyRow
                label={<span class="ura-set-path">{path()}</span>}
                description={<span role="status">{restoreInfo()}</span>}
                leading={rowIcon(File)}
              >
                <Button variant="ghost" disabled={busy()} onClick={() => setFile(null)}>
                  {t('backups.cancel')}
                </Button>
                <Button
                  variant="primary"
                  loading={busy()}
                  onClick={() =>
                    void restore(() => rpc.call('backups.restoreFile', { path: path() }))
                  }
                >
                  {t('backups.restoreConfirm')}
                </Button>
              </PropertyRow>
            </div>
          )}
        </Show>
        <Show when={backups().length > 0}>
          <fieldset
            class="ura-set-days"
            data-older={hasOlder() ? 'true' : undefined}
            aria-label={t('backups.days.label')}
          >
            <Show when={hasOlder()}>
              <button
                type="button"
                class="ura-set-day"
                data-has="true"
                aria-pressed={slot() === OLDER ? 'true' : 'false'}
                onClick={() => pick(OLDER)}
              >
                {t('backups.older')}
              </button>
            </Show>
            <For each={days()}>
              {(day) => (
                <button
                  type="button"
                  class="ura-set-day"
                  data-has={day.has ? 'true' : undefined}
                  disabled={!day.has}
                  aria-label={longDay(day.date)}
                  aria-pressed={slot() === day.id ? 'true' : 'false'}
                  onClick={() => pick(day.id)}
                >
                  {day.today ? t('backups.today') : day.date.getDate()}
                </button>
              )}
            </For>
          </fieldset>
          <div class="ura-set-stage-rows">
            <For each={chosen()} keyed={(entry) => entry.id}>
              {(entry) => (
                <BackupRow
                  entry={entry()}
                  locale={props.locale}
                  asking={asking()?.id === entry().id ? asking()?.what : undefined}
                  busy={busy()}
                  restoreInfo={restoreInfo()}
                  onAsk={(what) => ask(what ? { id: entry().id, what } : null)}
                  onRestore={() =>
                    void restore(() => rpc.call('backups.restore', { id: entry().id }))
                  }
                  onDelete={() => void deleteBackup(entry().id)}
                />
              )}
            </For>
          </div>
        </Show>
      </div>
      <h3 class="ura-set-section-title ura-set-section-title-next">{t('backups.how.title')}</h3>
      <PropertyGroup label={t('backups.how.title')}>
        <PropertyRow
          label={t('backups.every.label')}
          description={t(
            backupSetting.value().every === 'off'
              ? 'backups.every.info.off'
              : 'backups.every.info.on',
          )}
          settingId="backups.every"
          leading={rowIcon(RefreshCw)}
        >
          <SegmentedControl<'off' | 'daily' | 'weekly'>
            ariaLabel={t('backups.every.label')}
            disabled={!backupSetting.ready()}
            value={backupSetting.value().every}
            options={[
              { value: 'daily', label: t('backups.every.daily') },
              { value: 'weekly', label: t('backups.every.weekly') },
              { value: 'off', label: t('backups.every.off') },
            ]}
            onChange={(every) => void saveBackup({ every })}
          />
        </PropertyRow>
        <PropertyRow
          label={t('backups.keep.label')}
          description={t('backups.keep.info')}
          settingId="backups.keep"
          leading={rowIcon(Layers)}
        >
          <NumberStepper
            ariaLabel={t('backups.keep.label')}
            value={backupSetting.value().keep}
            min={1}
            max={30}
            defaultValue={7}
            disabled={!backupSetting.ready()}
            onChange={(keep) => void saveBackup({ keep })}
          />
        </PropertyRow>
        <PropertyRow
          label={t('backups.folder.label')}
          description={<span class="ura-set-path">{folder() || '—'}</span>}
          settingId="backups.folder"
          leading={rowIcon(Folder)}
        >
          <Button variant="ghost" onClick={() => void openFolder()}>
            {t('backups.folder.open')}
          </Button>
          <Button
            variant="secondary"
            disabled={!props.pickDirectory || !backupSetting.ready()}
            onClick={() => void changeFolder()}
          >
            {t('backups.folder.change')}
          </Button>
        </PropertyRow>
      </PropertyGroup>
    </section>
  );
}

function BackupRow(props: {
  readonly entry: BackupEntry;
  readonly locale: SupportedLocale;
  readonly asking: 'restore' | 'delete' | undefined;
  readonly busy: boolean;
  readonly restoreInfo: string;
  readonly onAsk: (what: 'restore' | 'delete' | undefined) => void;
  readonly onRestore: () => void;
  readonly onDelete: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const when = (): string => formatWhen(props.entry.createdAt, props.locale);
  const info = (): string =>
    t('backups.row.info', {
      reason: t(`backups.reason.${props.entry.reason as BackupReason}` as CatalogKey),
      size: formatSize(props.entry.byteLength),
    });
  return (
    <PropertyRow
      label={when()}
      description={
        <span role="status">
          {props.asking === 'delete'
            ? t('backups.deleteConfirmInfo')
            : props.asking === 'restore'
              ? props.restoreInfo
              : info()}
        </span>
      }
      leading={rowIcon(History)}
    >
      <Show
        when={props.asking}
        fallback={
          <>
            <Button
              variant="ghost"
              ariaLabel={t('backups.restoreAria', { when: when() })}
              onClick={() => props.onAsk('restore')}
            >
              {t('backups.restore')}
            </Button>
            <IconButton
              ariaLabel={t('backups.deleteAria', { when: when() })}
              dataTooltip={t('backups.deleteTip')}
              icon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => props.onAsk('delete')}
            />
          </>
        }
      >
        <Button variant="ghost" disabled={props.busy} onClick={() => props.onAsk(undefined)}>
          {t('backups.cancel')}
        </Button>
        <Show
          when={props.asking === 'restore'}
          fallback={
            <Button variant="destructive" loading={props.busy} onClick={() => props.onDelete()}>
              {t('backups.deleteConfirm')}
            </Button>
          }
        >
          <Button variant="primary" loading={props.busy} onClick={() => props.onRestore()}>
            {t('backups.restoreConfirm')}
          </Button>
        </Show>
      </Show>
    </PropertyRow>
  );
}
