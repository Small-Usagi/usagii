/**
 * Settings → Browser: what new tabs start with, what agents may do in the browser pane, and the optional tools.
 * Homepage and "Playwright for agents" live in the browser settings (localStorage); screen size and the agent
 * permissions are the app `browser` setting, read by the engine before every browser tool call.
 */
import type { JSX } from '@solidjs/web';
import {
  BUILTIN_OPTIONAL_TOOLS,
  type BuiltinOptionalToolId,
  type OptionalToolSpec,
  type OptionalToolStatus,
} from '@usagii/shared';
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { useAppSetting } from '../../lib/app-settings';
import type { createBrowserSettings } from '../../lib/browser-settings';
import type { OptionalToolsSessionIpc } from '../../lib/engine-ipc';
import { Button } from '../../primitives/controls/Button';
import { Select } from '../../primitives/controls/Select';
import { Switch } from '../../primitives/controls/Switch';
import { Badge } from '../../primitives/display/Badge';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bot,
  CursorPointer,
  EyeOff,
  FlaskConical,
  Lock,
  Monitor,
  RefreshCw,
  RotateCcw,
  Smartphone,
} from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SectionTabs } from '../../primitives/tabs';
import { DEFAULT_HOMEPAGE, HomepageRow, screenSizeOptions } from './shared/BrowserRows';
import { type RowGlyph, rowIcon } from './shared/SettingsRows';

const TABS = [
  { id: 'tabs', label: 'browserPage.tabs' as CatalogKey },
  { id: 'agents', label: 'browserPage.agents' as CatalogKey },
  { id: 'tools', label: 'browserPage.tools' as CatalogKey },
];

const sectionId = (id: string): string => `ura-set-browser-${id}`;

export interface BrowserPageProps {
  readonly settings: ReturnType<typeof createBrowserSettings>;
  readonly optionalTools?: Pick<
    OptionalToolsSessionIpc,
    'probeOptionalTool' | 'installOptionalTool'
  >;
}

/** Settings → Browser. */
export function BrowserPage(props: BrowserPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const setting = useAppSetting('browser');
  const value = (): ReturnType<typeof setting.value> => setting.value();
  const [specs, setSpecs] = createSignal<Partial<Record<BuiltinOptionalToolId, OptionalToolSpec>>>(
    {},
  );
  const [checking, setChecking] = createSignal<Partial<Record<BuiltinOptionalToolId, boolean>>>({});
  const [installing, setInstalling] = createSignal<Partial<Record<BuiltinOptionalToolId, boolean>>>(
    {},
  );
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const probe = async (id: BuiltinOptionalToolId): Promise<void> => {
    if (!props.optionalTools || checking()[id] || installing()[id]) return;
    setChecking((prev) => ({ ...prev, [id]: true }));
    try {
      const spec = await props.optionalTools.probeOptionalTool(id);
      if (alive) setSpecs((prev) => ({ ...prev, [id]: spec }));
    } catch {
      // The row keeps its last known state.
    } finally {
      if (alive) setChecking((prev) => ({ ...prev, [id]: false }));
    }
  };
  const install = async (id: BuiltinOptionalToolId): Promise<void> => {
    if (!props.optionalTools || installing()[id]) return;
    setInstalling((prev) => ({ ...prev, [id]: true }));
    try {
      const spec = await props.optionalTools.installOptionalTool(id);
      if (alive) setSpecs((prev) => ({ ...prev, [id]: spec }));
    } catch {
      if (alive) {
        setSpecs((prev) => ({
          ...prev,
          [id]: { ...BUILTIN_OPTIONAL_TOOLS[id], status: 'error' },
        }));
      }
    } finally {
      if (alive) setInstalling((prev) => ({ ...prev, [id]: false }));
    }
  };
  // Read the tools once the component is set up, so no signal is written in the component body.
  createEffect(
    () => props.optionalTools,
    (tools) => {
      if (!tools) return;
      void probe('playwright-core');
      void probe('agent-browser');
    },
  );

  const statusOf = (id: BuiltinOptionalToolId): OptionalToolStatus => {
    if (installing()[id]) return 'installing';
    return specs()[id]?.status ?? 'not_installed';
  };

  const playwright = (): OptionalToolStatus => statusOf('playwright-core');
  const ready = (): boolean => playwright() === 'ready';
  const playwrightSwitchNote = (): string => {
    if (ready()) return t('browserPage.playwrightEnabled.info');
    return t(
      playwright() === 'error'
        ? 'browserPage.playwrightEnabled.needRepair'
        : 'browserPage.playwrightEnabled.needInstall',
    );
  };

  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('browserPage.sections')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('tabs')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-browser-tabs"
        >
          <h3 id="ura-set-h-browser-tabs" class="ura-set-section-title">
            {t('browserPage.tabs')}
          </h3>
          <PropertyGroup label={t('browserPage.tabs')}>
            <HomepageRow
              settingId="browser.homepage"
              description={t('browserPage.homepage.info')}
              value={props.settings.homepage()}
              onSave={(homepage) => props.settings.saveHomepage(homepage)}
              back={(clear) => (
                <Show when={props.settings.homepage() !== DEFAULT_HOMEPAGE}>
                  <button
                    type="button"
                    class="ura-prop-reset-btn"
                    aria-label={t('browserPage.homepage.reset')}
                    data-tooltip={t('browserPage.homepage.resetTip')}
                    onClick={() => {
                      clear();
                      props.settings.saveHomepage(DEFAULT_HOMEPAGE);
                    }}
                  >
                    <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
                  </button>
                </Show>
              )}
            />
            <PropertyRow
              label={t('browserPage.screenSize.label')}
              description={t('browserPage.screenSize.info')}
              settingId="browser.screenSize"
              leading={rowIcon(Monitor)}
            >
              <Select
                label={t('browserPage.screenSize.label')}
                hideLabel
                value={value().screenSize}
                options={screenSizeOptions(t)}
                menuMinWidth={248}
                disabled={!setting.ready()}
                onChange={(screenSize) => void setting.save({ screenSize })}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('agents')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-browser-agents"
        >
          <h3 id="ura-set-h-browser-agents" class="ura-set-section-title">
            {t('browserPage.agents')}
          </h3>
          <PropertyGroup label={t('browserPage.agents')}>
            <PropertyRow
              label={t('browserPage.agentControl.label')}
              description={t('browserPage.agentControl.info')}
              settingId="browser.agentControl"
              leading={rowIcon(CursorPointer)}
            >
              <Switch
                ariaLabel={t('browserPage.agentControl.label')}
                checked={value().agentControl}
                disabled={!setting.ready()}
                onChange={(on) => void setting.save({ agentControl: on })}
              />
            </PropertyRow>
            <PropertyRow
              label={t('browserPage.agentPasswords.label')}
              description={t('browserPage.agentPasswords.info')}
              settingId="browser.agentPasswords"
              leading={rowIcon(Lock)}
              disabled={!value().agentControl}
            >
              <Switch
                ariaLabel={t('browserPage.agentPasswords.label')}
                checked={value().agentControl && value().agentPasswords}
                disabled={!setting.ready() || !value().agentControl}
                onChange={(on) => void setting.save({ agentPasswords: on })}
              />
            </PropertyRow>
            <PropertyRow
              label={t('browserPage.agentResize.label')}
              description={t('browserPage.agentResize.info')}
              settingId="browser.agentResize"
              leading={rowIcon(Smartphone)}
              disabled={!value().agentControl}
            >
              <Switch
                ariaLabel={t('browserPage.agentResize.label')}
                checked={value().agentControl && value().agentResize}
                disabled={!setting.ready() || !value().agentControl}
                onChange={(on) => void setting.save({ agentResize: on })}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('tools')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-browser-automation"
        >
          <h3 id="ura-set-h-browser-automation" class="ura-set-section-title">
            {t('browserPage.tools')}
          </h3>
          <PropertyGroup label={t('browserPage.tools')}>
            <ToolRow
              name={t('browserPage.background.name')}
              description={t('browserPage.background.info')}
              settingId="browser.background"
              icon={EyeOff}
              state={statusOf('agent-browser')}
              sizeMb={BUILTIN_OPTIONAL_TOOLS['agent-browser'].sizeEstimateMb ?? 0}
              checking={checking()['agent-browser'] === true}
              onCheck={() => void probe('agent-browser')}
              onInstall={() => void install('agent-browser')}
            />
            <ToolRow
              name={t('browserPage.playwright.name')}
              description={t('browserPage.playwright.info')}
              settingId="browser.playwright"
              icon={FlaskConical}
              state={playwright()}
              sizeMb={BUILTIN_OPTIONAL_TOOLS['playwright-core'].sizeEstimateMb ?? 0}
              checking={checking()['playwright-core'] === true}
              onCheck={() => void probe('playwright-core')}
              onInstall={() => void install('playwright-core')}
            />
            <PropertyRow
              label={t('browserPage.playwrightEnabled.label')}
              description={playwrightSwitchNote()}
              settingId="browser.playwrightEnabled"
              leading={rowIcon(Bot)}
              disabled={!ready()}
            >
              <Switch
                ariaLabel={t('browserPage.playwrightEnabled.label')}
                checked={ready() && props.settings.playwrightEnabled()}
                disabled={!ready()}
                onChange={(on) => void props.settings.savePlaywrightEnabled(on)}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}

function ToolRow(props: {
  readonly name: string;
  readonly description: string;
  readonly settingId: string;
  readonly icon: RowGlyph;
  readonly state: OptionalToolStatus;
  readonly sizeMb: number;
  readonly checking: boolean;
  readonly onCheck: () => void;
  readonly onInstall: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const installing = (): boolean => props.state === 'installing';
  const installLabel = (): string =>
    props.state === 'error'
      ? t('browserPage.tool.repair')
      : t('browserPage.tool.install', { size: props.sizeMb });
  return (
    <PropertyRow
      label={props.name}
      description={
        <span role="status">
          <Show
            when={props.state !== 'error'}
            fallback={<span class="ura-set-error-text">{t('browserPage.tool.error')}</span>}
          >
            {props.description}
          </Show>
        </span>
      }
      settingId={props.settingId}
      leading={rowIcon(props.icon)}
    >
      <Show when={props.state === 'ready' || props.state === 'error'}>
        <Button
          variant="ghost"
          iconOnly
          ariaLabel={t('browserPage.tool.check', { name: props.name })}
          dataTooltip={t('browserPage.tool.checkTip')}
          loading={props.checking}
          onClick={() => props.onCheck()}
        >
          <RefreshCw class="stroke-icon w-4 h-4" aria-hidden="true" />
        </Button>
      </Show>
      <Show
        when={props.state === 'ready'}
        fallback={
          <Button
            variant="secondary"
            loading={installing()}
            loadingLabel={t('browserPage.tool.installing')}
            onClick={() => props.onInstall()}
          >
            {installLabel()}
          </Button>
        }
      >
        <Badge tone="success">{t('browserPage.tool.installed')}</Badge>
      </Show>
    </PropertyRow>
  );
}
