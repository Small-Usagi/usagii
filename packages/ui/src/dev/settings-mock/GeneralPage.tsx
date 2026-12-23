/**
 * General redesign mock: behaviour settings moved out of Appearance (language & time, and how the chat reads and
 * responds). Same page grammar as Appearance (scroll-spy section tabs, bordered property groups), one column because
 * nothing here has a visual preview. Startup & tray holds the app-window settings. Mock state only.
 */
import { SegmentedControl, Select, Switch } from '../../components/primitives';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  ChatDownload,
  ChatQuestion,
  Clock,
  DownloadTray,
  Languages,
  LayoutGrid,
  ListCollapse,
  ListTriangle,
  Pin,
  Power,
  QueueList,
} from '../../primitives/icon';
import { AnchorTabs } from './AnchorTabs';
import type { MockSettingsApi } from './mock-state';
import { type RowGlyph, rowIcon } from './row-icon';

const TABS = [
  { id: 'app', label: 'Startup & tray' },
  { id: 'language', label: 'Language & time' },
  { id: 'reading', label: 'Chat' },
] as const;

const sectionId = (id: string) => `ura-set-general-${id}`;

export function GeneralPage(props: { readonly api: MockSettingsApi }) {
  const s = props.api.state;
  const set = props.api.set;

  return (
    <div class="ura-set-appearance">
      <AnchorTabs ariaLabel="General sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section id={sectionId('app')} class="ura-set-section" aria-labelledby="ura-set-h-app">
          <h3 id="ura-set-h-app" class="ura-set-section-title">
            Startup & tray
          </h3>
          <PropertyGroup label="Startup & tray">
            <ToggleRow
              label="Open at startup"
              description="Start quietly in the tray when you sign in to your computer."
              settingId="general.openAtStartup"
              glyph={Power}
              checked={s.openAtStartup}
              onChange={(v) => set('openAtStartup', v)}
            />
            <ToggleRow
              label="Close to tray"
              description={
                s.closeToTray
                  ? 'Closing the window keeps agents running. Quit from the tray icon.'
                  : 'Closing the window quits Usagii and stops running agents.'
              }
              settingId="general.closeToTray"
              glyph={DownloadTray}
              checked={s.closeToTray}
              onChange={(v) => set('closeToTray', v)}
            />
          </PropertyGroup>
        </section>

        <section
          id={sectionId('language')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-language"
        >
          <h3 id="ura-set-h-language" class="ura-set-section-title">
            Language & time
          </h3>
          <PropertyGroup label="Language & time">
            <PropertyRow
              label="Language"
              description="Menus, settings, and controls."
              settingId="appearance.locale"
              leading={rowIcon(Languages)}
            >
              <Select
                label="Language"
                hideLabel
                value={s.locale}
                options={[
                  { value: 'en', label: 'English' },
                  { value: 'zh-Hans', label: '简体中文' },
                  { value: 'zh-Hant', label: '繁體中文' },
                  { value: 'ja', label: '日本語' },
                ]}
                onChange={(v) => set('locale', v)}
              />
            </PropertyRow>
            <PropertyRow
              label="Time format"
              description="Timestamps on chat messages."
              settingId="appearance.timeFormat"
              leading={rowIcon(Clock)}
            >
              <SegmentedControl
                ariaLabel="Time format"
                value={s.timeFormat}
                options={[
                  { value: '24h', label: '24-hour' },
                  { value: '12h', label: '12-hour' },
                ]}
                onChange={(v) => set('timeFormat', v)}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('reading')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-reading"
        >
          <h3 id="ura-set-h-reading" class="ura-set-section-title">
            Chat
          </h3>
          <PropertyGroup label="Chat">
            <PropertyRow
              label="When agent is busy"
              description="Steer sends your message at its next step. Queue holds it until the agent is done."
              settingId="appearance.activeTurnSendMode"
              leading={rowIcon(QueueList)}
            >
              <SegmentedControl
                ariaLabel="When agent is busy"
                value={s.activeTurnSendMode}
                options={[
                  { value: 'steer', label: 'Steer' },
                  { value: 'queue', label: 'Queue' },
                ]}
                onChange={(v) => set('activeTurnSendMode', v)}
              />
            </PropertyRow>
            <ToggleRow
              label="Auto-scroll"
              description="Keeps new output in view when you're near the bottom."
              settingId="appearance.followStreaming"
              glyph={ChatDownload}
              checked={s.followStreaming}
              onChange={(v) => set('followStreaming', v)}
            />
            <ToggleRow
              label="Shorten long messages"
              description="Fold your long messages to four lines, with a button to expand."
              settingId="appearance.collapseLongUserMessages"
              glyph={ListCollapse}
              checked={s.collapseLongUserMessages}
              onChange={(v) => set('collapseLongUserMessages', v)}
            />
            <ToggleRow
              label="Pin your message"
              description="Keep it at the top while you scroll through its reply."
              settingId="appearance.stickyUserHeader"
              glyph={Pin}
              checked={s.stickyUserHeader}
              onChange={(v) => set('stickyUserHeader', v)}
            />
          </PropertyGroup>
          <PropertyGroup label="Extras">
            <ToggleRow
              label="Jump to messages"
              description="Dots beside the chat that take you to each message you sent."
              settingId="appearance.promptNavigator"
              glyph={ListTriangle}
              checked={s.promptNavigator}
              onChange={(v) => set('promptNavigator', v)}
            />
            <ToggleRow
              label="Reply buttons"
              description="Copy, split and passage buttons on replies."
              settingId="appearance.inlineAssistantActions"
              glyph={ChatQuestion}
              checked={s.inlineAssistantActions}
              onChange={(v) => set('inlineAssistantActions', v)}
            />
            <ToggleRow
              label="Visual replies"
              description="Prefer interactive blocks (steps, tables, choices) in replies."
              settingId="appearance.visualResponses"
              glyph={LayoutGrid}
              checked={s.visualResponses}
              onChange={(v) => set('visualResponses', v)}
            />
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}

function ToggleRow(props: {
  readonly glyph: RowGlyph;
  readonly label: string;
  readonly description: string;
  readonly settingId: string;
  readonly checked: boolean;
  readonly onChange: (v: boolean) => void;
}) {
  return (
    <PropertyRow
      label={props.label}
      description={props.description}
      settingId={props.settingId}
      leading={rowIcon(props.glyph)}
    >
      <Switch ariaLabel={props.label} checked={props.checked} onChange={props.onChange} />
    </PropertyRow>
  );
}
