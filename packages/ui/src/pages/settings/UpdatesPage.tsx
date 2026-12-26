/**
 * Settings → Updates & Backup: the update card and log, backups by day, a problem report, logs, a small speed test,
 * and resetting every app setting after making a backup.
 */
import type { JSX } from '@solidjs/web';
import type { UpdateSettings } from '@usagii/shared';
import { createSignal, onCleanup } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import type { DirectoryPickerFn, FilePickerFn } from '../../lib/file-picker';
import { useProfiles } from '../../lib/profile-session';
import { createUpdateStatus } from '../../lib/update-status';
import { Button } from '../../primitives/controls/Button';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Download,
  FileText,
  FlaskConical,
  FolderOpen,
  Gauge,
  RefreshCw,
} from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SectionTabs } from '../../primitives/tabs';
import { ResetSection, rowIcon } from './shared/SettingsRows';
import { BackupsSection } from './updates/BackupsSection';
import { UpdateLog } from './updates/ReleaseNotes';
import { UpdateStatusCard } from './updates/UpdateStatusCard';

const TABS = [
  { id: 'updates', label: 'updates.tabs.updates' },
  { id: 'backups', label: 'updates.tabs.backups' },
  { id: 'help', label: 'updates.tabs.help' },
] as const;

const sectionId = (id: string): string => `ura-set-updates-${id}`;

type ReportState = 'idle' | 'busy' | 'done' | 'error';
type SpeedState = {
  readonly kind: 'idle' | 'busy' | 'done' | 'slow' | 'error';
  readonly ms?: number;
};
export interface UpdatesPageProps {
  readonly pickDirectory?: DirectoryPickerFn;
  readonly pickFile?: FilePickerFn;
  readonly locale?: SupportedLocale;
  /** Runs after "Reset all settings": reload the settings the window holds. */
  readonly onSettingsReset?: () => void;
}

/** Settings → Updates & Backup. */
export function UpdatesPage(props: UpdatesPageProps): JSX.Element {
  const profiles = useProfiles();
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const updateSetting = useAppSetting('updates');
  const locale = (): SupportedLocale => props.locale ?? 'en';

  const status = createUpdateStatus();
  const [resetFailed, setResetFailed] = createSignal(false);
  const [logsFailed, setLogsFailed] = createSignal(false);
  const [report, setReport] = createSignal<ReportState>('idle');
  const [speed, setSpeed] = createSignal<SpeedState>({ kind: 'idle' });
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  /** Installing automatically only works when Usagii also looks by itself, so the two rows never disagree. */
  const looksItself = (): boolean =>
    updateSetting.value().automatic || updateSetting.value().install === 'auto';
  const saveUpdate = (patch: Partial<UpdateSettings>): void => {
    if (!updateSetting.ready()) return;
    void updateSetting.save(patch);
  };
  const openLogs = async (): Promise<void> => {
    try {
      await rpc.call('backups.openLogs', {});
    } catch {
      if (alive) setLogsFailed(true);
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
    setResetFailed(false);
    try {
      await rpc.call('backups.resetSettings', {});
      props.onSettingsReset?.();
    } catch {
      if (alive) setResetFailed(true);
    }
  };

  /** The version whose notes the card already shows. */
  const shownAbove = (): string | undefined => {
    if (status.moment() === 'updated') return status.version();
    return ['available', 'downloading', 'ready', 'busy', 'waiting', 'installing'].includes(
      status.moment(),
    )
      ? status.target()
      : undefined;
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

  const resetNote = (): string => {
    if (resetFailed()) return t('backups.error.create');
    const note = t('recovery.reset.description');
    return profiles?.several() ? `${note} ${t('recovery.reset.shared')}` : note;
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
          <UpdateStatusCard status={status} locale={locale()} />
          <h3 class="ura-set-section-title ura-set-section-title-next">{t('updates.how.title')}</h3>
          <PropertyGroup label={t('updates.how.title')}>
            <PropertyRow
              label={t('updates.automatic.label')}
              description={t(
                looksItself() ? 'updates.automatic.auto.info' : 'updates.automatic.ask.info',
              )}
              settingId="updates.automatic"
              leading={rowIcon(RefreshCw)}
            >
              <SegmentedControl<'auto' | 'ask'>
                ariaLabel={t('updates.automatic.label')}
                value={looksItself() ? 'auto' : 'ask'}
                disabled={!updateSetting.ready()}
                options={[
                  { value: 'auto', label: t('updates.automatic.auto') },
                  { value: 'ask', label: t('updates.automatic.ask') },
                ]}
                onChange={(next) =>
                  saveUpdate(
                    next === 'auto' ? { automatic: true } : { automatic: false, install: 'ask' },
                  )
                }
              />
            </PropertyRow>
            <PropertyRow
              label={t('updates.install.label')}
              description={t(
                updateSetting.value().install === 'auto'
                  ? 'updates.install.auto.info'
                  : 'updates.install.ask.info',
              )}
              settingId="updates.install"
              leading={rowIcon(Download)}
            >
              <SegmentedControl<'ask' | 'auto'>
                ariaLabel={t('updates.install.label')}
                value={updateSetting.value().install}
                disabled={!updateSetting.ready()}
                options={[
                  { value: 'ask', label: t('updates.install.ask') },
                  { value: 'auto', label: t('updates.install.auto') },
                ]}
                onChange={(next) =>
                  saveUpdate(
                    next === 'auto' ? { install: 'auto', automatic: true } : { install: 'ask' },
                  )
                }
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
          <h3 class="ura-set-section-title ura-set-section-title-next">{t('updates.log.title')}</h3>
          <UpdateLog
            releases={status.releases()}
            installed={status.version()}
            shown={shownAbove()}
            locale={locale()}
          />
        </section>

        <BackupsSection
          id={sectionId('backups')}
          locale={locale()}
          pickDirectory={props.pickDirectory}
          pickFile={props.pickFile}
        />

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
          description={resetNote()}
          ariaLabel={t('recovery.reset.aria')}
          onConfirm={() => void resetAll()}
        />
      </div>
    </div>
  );
}
