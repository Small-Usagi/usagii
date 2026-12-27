import type { JSX } from '@solidjs/web';
import { DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { Show } from 'solid-js';
import type { AppearanceSession } from '../lib/appearance-session';
import type { DesktopSettingsPort } from '../lib/desktop-settings';
import type { ThreadTitleSettingsStore } from '../lib/thread-title-settings';
import {
  NumberStepper,
  SegmentedControl,
  Select,
  Switch,
  usePrimitiveTranslate,
} from '../primitives';
import {
  PropertyGroup,
  PropertyIcon,
  PropertyPage,
  PropertyRow,
  PropertySection,
} from '../primitives/form';
import {
  Brain,
  ChatDownload,
  ChatQuestion,
  Clock,
  ClockFading,
  FitToScreen,
  Gauge,
  Languages,
  LayoutGrid,
  ListCollapse,
  ListTriangle,
  Pencil,
  Pin,
  QueueList,
  Sparkles,
  TextSmallcaps,
} from '../primitives/icon';
import { AppearanceLoadError, AppearanceToggle } from './AppearanceControls';
import { createAppearanceFields } from './appearance-fields';
import { DesktopSettingsSection } from './DesktopSettingsSection';

/**
 * Settings → General: startup and tray, language and time, and how the chat reads and responds. Startup and tray
 * belong to the desktop host and are left out without one; the rest is stored with the appearance settings.
 */
export function GeneralPanel(props: {
  readonly session: AppearanceSession;
  readonly desktop?: DesktopSettingsPort;
  /** Automatic session titles; the row is left out when the engine has no such setting. */
  readonly threadTitles?: ThreadTitleSettingsStore;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const fields = createAppearanceFields(props.session);
  const { settings, ready, errorFor, save } = fields;
  return (
    <>
      <AppearanceLoadError session={props.session} />
      <PropertyPage
        tabsLabel={t('settings.sectionTabs', { page: t('shell.settings.general') })}
        tabs={[
          ...(props.desktop ? [{ id: 'app', label: t('general.desktop.heading') }] : []),
          { id: 'language', label: t('appearance.localization.heading') },
          { id: 'chat', label: t('appearance.reading.heading') },
        ]}
      >
        <Show when={props.desktop} keyed>
          {(port) => <DesktopSettingsSection id="app" port={port} />}
        </Show>

        <PropertySection id="language" title={t('appearance.localization.heading')}>
          <PropertyGroup label={t('appearance.localization.heading')}>
            <PropertyRow
              label={t('appearance.language.label')}
              description={t('appearance.language.info')}
              settingId="general.language"
              leading={<PropertyIcon glyph={Languages} />}
            >
              <Select
                label={t('appearance.language.label')}
                hideLabel
                value={settings().locale}
                options={[
                  { value: 'en', label: t('appearance.language.en') },
                  { value: 'zh-Hans', label: t('appearance.language.zhHans') },
                  { value: 'zh-Hant', label: t('appearance.language.zhHant') },
                  { value: 'ja', label: t('appearance.language.ja') },
                ]}
                disabled={!ready()}
                error={errorFor('locale')}
                onChange={(locale) => save('locale', locale)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('appearance.timeFormat.label')}
              description={t('appearance.timeFormat.info')}
              settingId="general.timeFormat"
              leading={<PropertyIcon glyph={Clock} />}
            >
              <SegmentedControl
                ariaLabel={t('appearance.timeFormat.label')}
                value={settings().timeFormat}
                options={[
                  { value: '24h', label: t('appearance.timeFormat.24h') },
                  { value: '12h', label: t('appearance.timeFormat.12h') },
                ]}
                disabled={!ready()}
                error={errorFor('timeFormat')}
                onChange={(timeFormat) => save('timeFormat', timeFormat)}
              />
            </PropertyRow>
          </PropertyGroup>
        </PropertySection>

        <PropertySection id="chat" title={t('appearance.reading.heading')}>
          <PropertyGroup label={t('appearance.reading.heading')}>
            <PropertyRow
              label={t('appearance.activeTurnSendMode.label')}
              description={t('appearance.activeTurnSendMode.info')}
              settingId="general.activeTurnSendMode"
              leading={<PropertyIcon glyph={QueueList} />}
            >
              <SegmentedControl
                ariaLabel={t('appearance.activeTurnSendMode.label')}
                value={settings().activeTurnSendMode}
                options={[
                  { value: 'steer', label: t('chat.composer.queueMode.steer') },
                  { value: 'queue', label: t('chat.composer.queueMode.queue') },
                ]}
                disabled={!ready()}
                error={errorFor('activeTurnSendMode')}
                onChange={(mode) => save('activeTurnSendMode', mode)}
              />
            </PropertyRow>
            <AppearanceToggle
              fields={fields}
              name="followStreaming"
              glyph={ChatDownload}
              settingId="general.followStreaming"
              label={t('appearance.followStreaming.label')}
              description={t('appearance.followStreaming.info')}
            />
            <AppearanceToggle
              fields={fields}
              name="collapseLongUserMessages"
              glyph={ListCollapse}
              settingId="general.collapseLongUserMessages"
              label={t('appearance.collapseLongUserMessages.label')}
              description={t('appearance.collapseLongUserMessages.info')}
            />
            <AppearanceToggle
              fields={fields}
              name="stickyUserHeader"
              glyph={Pin}
              settingId="general.stickyUserHeader"
              label={t('appearance.stickyUserHeader.label')}
              description={t('appearance.stickyUserHeader.info')}
            />
            <PropertyRow
              label={t('appearance.chatWidth.label')}
              description={t('appearance.chatWidth.info')}
              settingId="general.chatWidth"
              leading={<PropertyIcon glyph={FitToScreen} />}
            >
              <SegmentedControl
                ariaLabel={t('appearance.chatWidth.label')}
                value={settings().chatWidth}
                options={[
                  { value: 'default', label: t('appearance.chatWidth.default') },
                  { value: 'wider', label: t('appearance.chatWidth.wider') },
                  { value: 'full', label: t('appearance.chatWidth.full') },
                ]}
                disabled={!ready()}
                error={errorFor('chatWidth')}
                onChange={(width) => save('chatWidth', width)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('appearance.chatFontSize.label')}
              description={t('appearance.chatFontSize.info')}
              settingId="general.chatFontSize"
              leading={<PropertyIcon glyph={TextSmallcaps} />}
            >
              <NumberStepper
                ariaLabel={t('appearance.chatFontSize.label')}
                value={settings().chatFontSize}
                min={80}
                max={150}
                step={5}
                unit="%"
                defaultValue={DEFAULT_APPEARANCE_SETTINGS.chatFontSize}
                resetLabel={`${t('appearance.resetDefault')}: ${t('appearance.chatFontSize.label')}`}
                disabled={!ready()}
                error={errorFor('chatFontSize')}
                onChange={(value) => save('chatFontSize', value)}
              />
            </PropertyRow>
          </PropertyGroup>
          <PropertyGroup label={t('appearance.reading.replies')}>
            <PropertyRow
              label={t('appearance.chatDetail.label')}
              description={t(`appearance.chatDetail.info.${settings().chatDetail}`)}
              settingId="general.chatDetail"
              leading={<PropertyIcon glyph={Brain} />}
            >
              <SegmentedControl
                ariaLabel={t('appearance.chatDetail.label')}
                value={settings().chatDetail}
                options={[
                  { value: 'compact', label: t('appearance.chatDetail.compact') },
                  { value: 'normal', label: t('appearance.chatDetail.normal') },
                  { value: 'verbose', label: t('appearance.chatDetail.verbose') },
                ]}
                disabled={!ready()}
                error={errorFor('chatDetail')}
                onChange={(chatDetail) => save('chatDetail', chatDetail)}
              />
            </PropertyRow>
            <AppearanceToggle
              fields={fields}
              name="showReplyModel"
              glyph={Sparkles}
              settingId="general.showReplyModel"
              label={t('appearance.showReplyModel.label')}
              description={t('appearance.showReplyModel.info')}
            />
            <AppearanceToggle
              fields={fields}
              name="showReplyTime"
              glyph={ClockFading}
              settingId="general.showReplyTime"
              label={t('appearance.showReplyTime.label')}
              description={t('appearance.showReplyTime.info')}
            />
            <AppearanceToggle
              fields={fields}
              name="showReplySpeed"
              glyph={Gauge}
              settingId="general.showReplySpeed"
              label={t('appearance.showReplySpeed.label')}
              description={t('appearance.showReplySpeed.info')}
            />
          </PropertyGroup>
          <PropertyGroup label={t('appearance.reading.extras')}>
            <AppearanceToggle
              fields={fields}
              name="promptNavigator"
              glyph={ListTriangle}
              settingId="general.promptNavigator"
              label={t('appearance.promptNavigator.label')}
              description={t('appearance.promptNavigator.info')}
            />
            <AppearanceToggle
              fields={fields}
              name="inlineAssistantActions"
              glyph={ChatQuestion}
              settingId="general.inlineAssistantActions"
              label={t('appearance.inlineAssistantActions.label')}
              description={t('appearance.inlineAssistantActions.info')}
            />
            <AppearanceToggle
              fields={fields}
              name="visualResponses"
              glyph={LayoutGrid}
              settingId="general.visualResponses"
              label={t('appearance.visualResponses.label')}
              description={t('appearance.visualResponses.info')}
            />
            <Show when={props.threadTitles} keyed>
              {(titles) => (
                <PropertyRow
                  label={t('appearance.autoThreadTitles.label')}
                  description={t('appearance.autoThreadTitles.info')}
                  settingId="general.autoThreadTitles"
                  leading={<PropertyIcon glyph={Pencil} />}
                >
                  <Switch
                    ariaLabel={t('appearance.autoThreadTitles.label')}
                    checked={titles.autoGenerate()}
                    disabled={!titles.ready()}
                    error={titles.saveFailed() ? t('appearance.error.operationFailed') : undefined}
                    onChange={(enabled) => void titles.setAutoGenerate(enabled)}
                  />
                </PropertyRow>
              )}
            </Show>
          </PropertyGroup>
        </PropertySection>
      </PropertyPage>
    </>
  );
}
