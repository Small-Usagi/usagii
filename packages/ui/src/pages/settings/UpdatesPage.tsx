/**
 * Settings → Updates & Backup: check for a newer release and read the in-app update log, make and restore
 * SQLite backups (restore queues a swap for the next start and asks the host to restart), save a problem
 * report, run a small speed test, and reset every app setting after making a backup.
 */
import type { JSX } from '@solidjs/web';
import type {
  BackupEntry,
  BackupReason,
  BackupSettings,
  UpdateCheck,
  UpdateRelease,
  UpdateSettings,
} from '@usagii/shared';
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import {
  Button,
  SegmentedControl,
  Select,
  usePrimitiveTranslate,
} from '../../components/primitives';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';
import { useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import type { DirectoryPickerFn, FilePickerFn } from '../../lib/file-picker';
import { IconButton, NumberStepper } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Archive,
  ChevronDown,
  Download,
  File,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  Gauge,
  History,
  Layers,
  RefreshCw,
  X,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { SectionTabs } from '../../primitives/tabs';
import { ResetSection, rowIcon } from './shared/SettingsRows';

const TABS = [
  { id: 'updates', label: 'updates.tabs.updates' },
  { id: 'log', label: 'updates.tabs.log' },
  { id: 'backups', label: 'updates.tabs.backups' },
  { id: 'help', label: 'updates.tabs.help' },
] as const;

const sectionId = (id: string): string => `ura-set-updates-${id}`;
const RECENT = 3;

type UpdatePhase = 'idle' | 'checking' | UpdateCheck['status'];
type ReportState = 'idle' | 'busy' | 'done' | 'error';
type SpeedState = {
  readonly kind: 'idle' | 'busy' | 'done' | 'slow' | 'error';
  readonly ms?: number;
};
type Asking = { readonly id: string; readonly what: 'restore' | 'delete' };

type CheckedEvent = UpdateCheck & { readonly checkId: string };

/** Why a restore was refused, when there is something the user can do about it. */
function restoreError(error: unknown): CatalogKey {
  const code = (error as { readonly code?: unknown } | null)?.code;
  if (code === 'backup_too_new') return 'backups.error.tooNew';
  if (code === 'not_a_backup') return 'backups.error.notBackup';
  return 'backups.error.restore';
}

export interface UpdatesPageProps {
  readonly pickDirectory?: DirectoryPickerFn;
  readonly pickFile?: FilePickerFn;
  readonly locale?: SupportedLocale;
  /** Runs after "Reset all settings": reload the settings the window holds. */
  readonly onSettingsReset?: () => void;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function formatWhen(at: number, locale: SupportedLocale): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(at));
  } catch {
    return new Date(at).toLocaleString();
  }
}

/** Settings → Updates & Backup. */
export function UpdatesPage(props: UpdatesPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const updateSetting = useAppSetting('updates');
  const backupSetting = useAppSetting('backup');
  const locale = (): SupportedLocale => props.locale ?? 'en';

  const [version, setVersion] = createSignal('');
  const [releases, setReleases] = createSignal<readonly UpdateRelease[]>([]);
  const [infoError, setInfoError] = createSignal<string | null>(null);
  const [phase, setPhase] = createSignal<UpdatePhase>('idle');
  const [latest, setLatest] = createSignal<{ version: string; url?: string }>();
  const [checkedAt, setCheckedAt] = createSignal<number>();
  const [checkId, setCheckId] = createSignal<string | null>(null);
  const [earlyCheck, setEarlyCheck] = createSignal<CheckedEvent>();
  const [folder, setFolder] = createSignal('');
  const [backups, setBackups] = createSignal<readonly BackupEntry[]>([]);
  const [backupsError, setBackupsError] = createSignal<CatalogKey | null>(null);
  const [making, setMaking] = createSignal(false);
  const [asking, setAsking] = createSignal<Asking | null>(null);
  const [file, setFile] = createSignal<string | null>(null);
  const [working, setWorking] = createSignal(0);
  const [restored, setRestored] = createSignal(false);
  const [restoreNote, setRestoreNote] = createSignal(false);
  const [logsFailed, setLogsFailed] = createSignal(false);
  const [report, setReport] = createSignal<ReportState>('idle');
  const [speed, setSpeed] = createSignal<SpeedState>({ kind: 'idle' });
  let alive = true;
  let infoSeq = 0;
  let backupsSeq = 0;

  const loadInfo = (): void => {
    const seq = ++infoSeq;
    void rpc.call('updates.info', {}).then(
      (result) => {
        if (!alive || seq !== infoSeq) return;
        setVersion(result.version);
        setReleases(result.releases);
        setInfoError(null);
        if (result.last && phase() !== 'checking') applyChecked(result.last);
      },
      () => {
        if (!alive || seq !== infoSeq) return;
        setInfoError('updates.status.unknown');
      },
    );
  };

  const loadBackups = (): void => {
    const seq = ++backupsSeq;
    void rpc.call('backups.list', {}).then(
      (result) => {
        if (!alive || seq !== backupsSeq) return;
        setFolder(result.folder);
        setBackups(result.backups);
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

  const applyChecked = (event: UpdateCheck): void => {
    setCheckedAt(event.checkedAt);
    if (event.status === 'available' && event.version) {
      setLatest({ version: event.version, ...(event.url ? { url: event.url } : {}) });
      setPhase('available');
    } else if (event.status === 'current') {
      setLatest(undefined);
      setPhase('current');
    } else {
      setLatest(undefined);
      setPhase('offline');
    }
  };

  const stopChecked = rpc.on('updates.checked', (event) => {
    const active = checkId();
    if (phase() !== 'checking' || active === event.checkId) {
      applyChecked(event);
      loadInfo();
    } else if (active === null) setEarlyCheck(event);
  });
  const stopBackups = rpc.on('backups.changed', () => loadBackups());
  const stopReconnect = rpc.onReconnect(() => {
    if (phase() === 'checking') {
      setPhase('idle');
      setCheckId(null);
      setEarlyCheck(undefined);
    }
    loadInfo();
    loadBackups();
  });
  loadInfo();
  loadBackups();
  onCleanup(() => {
    alive = false;
    stopChecked();
    stopBackups();
    stopReconnect();
  });

  const saveUpdate = (patch: Partial<UpdateSettings>): void => {
    if (!updateSetting.ready()) return;
    void updateSetting.save(patch);
  };
  const saveBackup = async (patch: Partial<BackupSettings>): Promise<void> => {
    if (!backupSetting.ready()) return;
    await backupSetting.save(patch);
  };

  const checkForUpdates = async (): Promise<void> => {
    if (phase() === 'checking') return;
    setPhase('checking');
    setCheckId(null);
    setEarlyCheck(undefined);
    try {
      const result = await rpc.call('updates.check', {});
      if (!alive) return;
      setCheckId(result.checkId);
      const early = earlyCheck();
      if (early && early.checkId === result.checkId) {
        setEarlyCheck(undefined);
        applyChecked(early);
        loadInfo();
      }
    } catch {
      if (alive) setPhase('offline');
    }
  };

  const openDownload = async (): Promise<void> => {
    const url = latest()?.url;
    if (!url) return;
    try {
      await rpc.call('updates.open', { url });
    } catch {
      // The browser did not open; the page keeps the version so the user can retry.
    }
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

  const openLogs = async (): Promise<void> => {
    try {
      await rpc.call('backups.openLogs', {});
    } catch {
      if (alive) setLogsFailed(true);
    }
  };

  const restore = async (call: () => Promise<{ readonly restarting: boolean }>): Promise<void> => {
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
    }
  };

  const deleteBackup = async (id: string): Promise<void> => {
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
    }
  };

  const saveReport = async (): Promise<void> => {
    if (report() === 'busy') return;
    setReport('busy');
    try {
      const result = await rpc.call('backups.saveReport', {});
      if (alive) setReport(result.saved ? 'done' : 'error');
    } catch {
      if (alive) setReport('error');
    }
  };

  const runSpeedTest = async (): Promise<void> => {
    if (speed().kind === 'busy') return;
    setSpeed({ kind: 'busy' });
    try {
      const result = await rpc.call('backups.speedTest', {});
      if (!alive) return;
      setSpeed({ kind: result.ok ? 'done' : 'slow', ms: result.ms });
    } catch {
      if (alive) setSpeed({ kind: 'error' });
    }
  };

  const resetAll = async (): Promise<void> => {
    try {
      await rpc.call('backups.resetSettings', {});
      props.onSettingsReset?.();
      if (alive) loadBackups();
    } catch {
      if (alive) setBackupsError('backups.error.create');
    }
  };

  const updateStatus = (): string => {
    switch (phase()) {
      case 'checking':
        return t('updates.status.checking');
      case 'offline':
        return t('updates.status.offline');
      case 'available':
        return t('updates.status.available', { version: latest()?.version ?? '' });
      case 'current':
        return t('updates.status.current', {
          when: formatWhen(checkedAt() ?? Date.now(), locale()),
        });
      case 'idle':
        return t('updates.status.idle');
    }
  };

  const restoreInfo = (): string => {
    if (working() === 0) return t('backups.restoreConfirmInfo');
    return working() === 1
      ? t('backups.restoreConfirmInfo.one')
      : t('backups.restoreConfirmInfo.many', { count: working() });
  };

  const reportText = (): string => {
    const state = report();
    if (state === 'done') return t('recovery.report.done');
    if (state === 'error') return t('recovery.report.failed');
    return t('recovery.report.info');
  };

  const speedText = (): string => {
    const state = speed();
    if (state.kind === 'done') return t('recovery.speed.done', { ms: state.ms ?? 0 });
    if (state.kind === 'slow') return t('recovery.speed.slow', { ms: state.ms ?? 0 });
    if (state.kind === 'error') return t('recovery.speed.failed');
    return t('recovery.speed.info');
  };

  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('updates.tabs.label')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('updates')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-updates"
        >
          <h3 id="ura-set-h-updates" class="ura-set-section-title">
            {t('updates.title')}
          </h3>
          <PropertyGroup label={t('updates.title')}>
            <PropertyRow
              label={t('updates.version.label', { version: version() || '...' })}
              description={
                <span
                  role="status"
                  class={phase() === 'offline' ? 'ura-set-error-text' : undefined}
                >
                  {infoError() ? t(infoError() as CatalogKey) : updateStatus()}
                </span>
              }
              settingId="updates.check"
              leading={rowIcon(Download)}
            >
              <Show when={phase() === 'available'}>
                <Button
                  variant="primary"
                  disabled={!latest()?.url}
                  onClick={() => void openDownload()}
                >
                  {t('updates.download')}
                </Button>
              </Show>
              <Show when={phase() !== 'available'}>
                <Button
                  variant="secondary"
                  loading={phase() === 'checking'}
                  onClick={() => void checkForUpdates()}
                >
                  {phase() === 'offline' ? t('updates.tryAgain') : t('updates.check')}
                </Button>
              </Show>
            </PropertyRow>
            <PropertyRow
              label={t('updates.automatic.label')}
              description={t(
                updateSetting.value().automatic
                  ? 'updates.automatic.auto.info'
                  : 'updates.automatic.ask.info',
              )}
              settingId="updates.automatic"
              leading={rowIcon(RefreshCw)}
            >
              <SegmentedControl<'auto' | 'ask'>
                ariaLabel={t('updates.automatic.label')}
                value={updateSetting.value().automatic ? 'auto' : 'ask'}
                disabled={!updateSetting.ready()}
                options={[
                  { value: 'auto', label: t('updates.automatic.auto') },
                  { value: 'ask', label: t('updates.automatic.ask') },
                ]}
                onChange={(next) => saveUpdate({ automatic: next === 'auto' })}
              />
            </PropertyRow>
            <PropertyRow
              label={t('updates.channel.label')}
              description={t(
                updateSetting.value().channel === 'stable'
                  ? 'updates.channel.stable.info'
                  : 'updates.channel.beta.info',
              )}
              settingId="updates.channel"
              leading={rowIcon(FlaskConical)}
            >
              <SegmentedControl<'stable' | 'beta'>
                ariaLabel={t('updates.channel.label')}
                value={updateSetting.value().channel}
                disabled={!updateSetting.ready()}
                options={[
                  { value: 'stable', label: t('updates.channel.stable') },
                  { value: 'beta', label: t('updates.channel.beta') },
                ]}
                onChange={(next) => saveUpdate({ channel: next })}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section id={sectionId('log')} class="ura-set-section" aria-labelledby="ura-set-h-log">
          <h3 id="ura-set-h-log" class="ura-set-section-title">
            {t('updates.log.title')}
          </h3>
          <UpdateLog
            releases={releases()}
            installed={version()}
            newer={phase() === 'available' ? (latest()?.version ?? null) : null}
            locale={locale()}
          />
        </section>

        <section
          id={sectionId('backups')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-backups"
        >
          <h3 id="ura-set-h-backups" class="ura-set-section-title">
            {t('backups.title')}
          </h3>
          <PropertyGroup label={t('backups.title')}>
            <PropertyRow
              label={t('backups.now.label')}
              description={t('backups.now.info')}
              settingId="backups.create"
              leading={rowIcon(Archive)}
            >
              <Button
                variant="secondary"
                loading={making()}
                loadingLabel={t('backups.now.making')}
                onClick={() => void makeBackup()}
              >
                {t('backups.now.button')}
              </Button>
            </PropertyRow>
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
              <Select<'off' | 'daily' | 'weekly'>
                label={t('backups.every.label')}
                hideLabel
                disabled={!backupSetting.ready()}
                value={backupSetting.value().every}
                options={[
                  { value: 'off', label: t('backups.every.off') },
                  { value: 'daily', label: t('backups.every.daily') },
                  { value: 'weekly', label: t('backups.every.weekly') },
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
          <Show when={backupsError()}>
            {(key) => (
              <p class="ura-set-error-text" role="status">
                {t(key())}
              </p>
            )}
          </Show>
          <Show when={restoreNote()}>
            <p class="ura-set-section-note" role="status">
              {t('backups.restore.note')}
            </p>
          </Show>
          <PropertyGroup label={t('backups.goBack.title')}>
            <Show when={restored()}>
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
            </Show>
            <Show
              when={backups().length > 0}
              fallback={<p class="ura-set-usage-empty">{t('backups.empty')}</p>}
            >
              <For each={backups()} keyed={(entry) => entry.id}>
                {(entry) => (
                  <BackupRow
                    entry={entry()}
                    locale={locale()}
                    asking={asking()?.id === entry().id ? asking()?.what : undefined}
                    restoreInfo={restoreInfo()}
                    onAsk={(what) => ask(what ? { id: entry().id, what } : null)}
                    onRestore={() =>
                      void restore(() => rpc.call('backups.restore', { id: entry().id }))
                    }
                    onDelete={() => void deleteBackup(entry().id)}
                  />
                )}
              </For>
            </Show>
            <PropertyRow
              label={t('backups.file.label')}
              description={
                <span role="status">
                  <Show when={file()} fallback={t('backups.file.info')}>
                    {(path) => (
                      <>
                        <span class="ura-set-path">{path()}</span> {restoreInfo()}
                      </>
                    )}
                  </Show>
                </span>
              }
              settingId="backups.file"
              leading={rowIcon(File)}
            >
              <Show
                when={file()}
                fallback={
                  <Button
                    variant="secondary"
                    disabled={!props.pickFile}
                    onClick={() => void chooseFile()}
                  >
                    {t('backups.file.button')}
                  </Button>
                }
              >
                {(path) => (
                  <>
                    <Button variant="ghost" onClick={() => setFile(null)}>
                      {t('backups.cancel')}
                    </Button>
                    <Button
                      variant="primary"
                      onClick={() =>
                        void restore(() => rpc.call('backups.restoreFile', { path: path() }))
                      }
                    >
                      {t('backups.restoreConfirm')}
                    </Button>
                  </>
                )}
              </Show>
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section id={sectionId('help')} class="ura-set-section" aria-labelledby="ura-set-h-help">
          <h3 id="ura-set-h-help" class="ura-set-section-title">
            {t('recovery.title')}
          </h3>
          <PropertyGroup label={t('recovery.title')}>
            <PropertyRow
              label={t('recovery.report.label')}
              description={
                <span role="status" class={report() === 'error' ? 'ura-set-error-text' : undefined}>
                  {reportText()}
                </span>
              }
              settingId="recovery.report"
              leading={rowIcon(FileText)}
            >
              <Button
                variant="secondary"
                loading={report() === 'busy'}
                onClick={() => void saveReport()}
              >
                {t('recovery.report.button')}
              </Button>
            </PropertyRow>
            <PropertyRow
              label={t('recovery.logs.label')}
              description={
                <span role="status" class={logsFailed() ? 'ura-set-error-text' : undefined}>
                  {logsFailed() ? t('backups.error.folder') : t('recovery.logs.info')}
                </span>
              }
              settingId="recovery.logs"
              leading={rowIcon(FolderOpen)}
            >
              <Button variant="secondary" onClick={() => void openLogs()}>
                {t('recovery.logs.button')}
              </Button>
            </PropertyRow>
            <PropertyRow
              label={t('recovery.speed.label')}
              description={
                <span
                  role="status"
                  class={speed().kind === 'error' ? 'ura-set-error-text' : undefined}
                >
                  {speedText()}
                </span>
              }
              settingId="recovery.speed"
              leading={rowIcon(Gauge)}
            >
              <Button
                variant="secondary"
                loading={speed().kind === 'busy'}
                onClick={() => void runSpeedTest()}
              >
                {t('recovery.speed.button')}
              </Button>
            </PropertyRow>
          </PropertyGroup>
        </section>

        <ResetSection
          id="recovery"
          action="reset"
          label={t('recovery.reset.label')}
          description={t('recovery.reset.description')}
          ariaLabel={t('recovery.reset.aria')}
          onConfirm={() => void resetAll()}
        />
      </div>
    </div>
  );
}

function UpdateLog(props: {
  readonly releases: readonly UpdateRelease[];
  readonly installed: string;
  readonly newer: string | null;
  readonly locale: SupportedLocale;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [older, setOlder] = createSignal(false);
  const known = createMemo(() => {
    const target = props.newer ?? props.installed;
    const index = props.releases.findIndex((entry) => entry.version === target);
    if (index >= 0) return props.releases.slice(index);
    return props.releases;
  });
  const versions = (): readonly UpdateRelease[] => (older() ? known() : known().slice(0, RECENT));
  return (
    <Show
      when={versions().length > 0}
      fallback={<p class="ura-set-section-note">{t('updates.log.empty')}</p>}
    >
      <PropertyGroup label={t('updates.log.title')}>
        <For each={versions()}>
          {(entry) => (
            <ReleaseRow
              release={entry}
              locale={props.locale}
              status={
                entry.version === props.newer
                  ? t('updates.log.notInstalled')
                  : entry.version === props.installed
                    ? t('updates.log.yours')
                    : undefined
              }
            />
          )}
        </For>
        <Show when={!older() && known().length > RECENT}>
          <div class="ura-set-log ura-set-log-more">
            <Button variant="ghost" onClick={() => setOlder(true)}>
              {t('updates.log.more')}
            </Button>
          </div>
        </Show>
      </PropertyGroup>
    </Show>
  );
}

function ReleaseRow(props: {
  readonly release: UpdateRelease;
  readonly locale: SupportedLocale;
  readonly status: string | undefined;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(props.status === t('updates.log.notInstalled'));
  const id = createUniqueId();
  const date = (): string => {
    const at = Date.parse(props.release.date);
    return Number.isNaN(at)
      ? ''
      : new Intl.DateTimeFormat(props.locale, { dateStyle: 'long' }).format(at);
  };
  const kinds = [
    ['added', 'updates.log.new'],
    ['improved', 'updates.log.better'],
    ['fixed', 'updates.log.fixed'],
  ] as const;
  return (
    <div class="ura-set-log">
      <button
        type="button"
        class="ura-set-log-head"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        onClick={() => setOpen(!open())}
      >
        <span class="ura-set-log-version">{props.release.version}</span>
        <span class="ura-set-log-date">{date()}</span>
        <Show when={props.status}>
          <span class="ura-set-log-status">{props.status}</span>
        </Show>
        <ChevronDown class="stroke-icon w-4 h-4 ura-set-log-chevron" aria-hidden="true" />
      </button>
      <Collapse id={id} open={open()} fade>
        <div class="ura-set-log-notes">
          <For each={kinds}>
            {([kind, label]) => (
              <Show when={props.release[kind]}>
                {(notes) => (
                  <div class="ura-set-log-kind">
                    <h4>{t(label)}</h4>
                    <ul>
                      <For each={notes()}>{(note) => <li>{note}</li>}</For>
                    </ul>
                  </div>
                )}
              </Show>
            )}
          </For>
        </div>
      </Collapse>
    </div>
  );
}

function BackupRow(props: {
  readonly entry: BackupEntry;
  readonly locale: SupportedLocale;
  readonly asking: 'restore' | 'delete' | undefined;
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
              icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => props.onAsk('delete')}
            />
          </>
        }
      >
        <Button variant="ghost" onClick={() => props.onAsk(undefined)}>
          {t('backups.cancel')}
        </Button>
        <Show
          when={props.asking === 'restore'}
          fallback={
            <Button variant="destructive" onClick={() => props.onDelete()}>
              {t('backups.deleteConfirm')}
            </Button>
          }
        >
          <Button variant="primary" onClick={() => props.onRestore()}>
            {t('backups.restoreConfirm')}
          </Button>
        </Show>
      </Show>
    </PropertyRow>
  );
}
