/**
 * Settings → Computer use: off until switched on; whether agents may only look or also control another app, which
 * apps are allowed or blocked, and how they stop. Settings are saved in the `computer` app setting; "Add app" asks
 * the desktop host for the programs that have a visible window right now.
 */
import type { JSX } from '@solidjs/web';
import {
  COMPUTER_ABORT_HOTKEY_ID,
  COMPUTER_APP_POLICIES,
  type ComputerAppPolicy,
  type ComputerAppRule,
  type ComputerSettings,
  computerAbortKeys,
} from '@usagii/shared';
import { createSignal, For, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import { Button, SegmentedControl, Select, Switch, usePrimitiveTranslate } from '../../primitives';
import { DashedAddButton, IconButton } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  createFormatForDisplay,
  formatForAria,
  type Hotkey,
  splitKeys,
  useOptionalAppHotkeys,
} from '../../primitives/hotkeys';
import {
  ChevronRight,
  CursorPointer,
  Eye,
  Hand,
  LayoutGrid,
  Power,
  X,
} from '../../primitives/icon';
import { SectionTabs } from '../../primitives/tabs';
import { useSubpage } from './shared/ItemList';
import { SettingsError } from './shared/SettingsError';
import { rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

const TABS = [
  { id: 'access', label: 'computer.tabs.access' },
  { id: 'apps', label: 'computer.tabs.apps' },
  { id: 'stop', label: 'computer.tabs.stop' },
] as const;

const sectionId = (id: string): string => `ura-set-computer-${id}`;

interface OpenApp {
  readonly id: string;
  readonly name: string;
  /** Which program of that name: "Allow" is only for this one. */
  readonly path?: string;
}

/** Settings → Computer use. */
export function ComputerPage(props: { readonly onOpenKeybindings?: () => void } = {}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const setting = useAppSetting('computer');
  const s = (): ComputerSettings => setting.value();
  const hotkeys = useOptionalAppHotkeys();
  const formatKeys = createFormatForDisplay();
  const stopKeys = (): Hotkey =>
    computerAbortKeys(hotkeys()?.[COMPUTER_ABORT_HOTKEY_ID]?.hotkey) as Hotkey;
  const [adding, setAdding] = createSignal(false);
  const [apps, setApps] = createSignal<readonly OpenApp[]>([]);
  const [appsState, setAppsState] = createSignal<'idle' | 'loading' | 'ready' | 'error'>('idle');

  const back = (): void => {
    setAdding(false);
  };
  useSubpage(
    () =>
      adding()
        ? { title: t('computer.add.title'), description: t('computer.add.description') }
        : null,
    back,
  );

  const save = (patch: Partial<ComputerSettings>): void => {
    if (!setting.ready()) return;
    void setting.save(patch);
  };

  const loadApps = async (): Promise<void> => {
    setAppsState('loading');
    try {
      const result = await rpc.call('computer.openApps', {});
      setApps(result.apps);
      setAppsState('ready');
    } catch {
      setAppsState('error');
    }
  };

  const openAdd = (): void => {
    setAdding(true);
    void loadApps();
  };

  const addRule = (app: OpenApp): void => {
    if (s().apps.some((rule) => rule.id === app.id)) return;
    save({
      apps: [
        ...s().apps,
        {
          id: app.id,
          name: app.name,
          policy: 'allow',
          ...(app.path ? { path: app.path } : {}),
        },
      ],
    });
    setAdding(false);
  };

  const removeRule = (id: string): void => {
    save({ apps: s().apps.filter((rule) => rule.id !== id) });
  };

  const setPolicy = (id: string, policy: ComputerAppPolicy): void => {
    save({
      apps: s().apps.map((rule) => (rule.id === id ? { ...rule, policy } : rule)),
    });
  };

  const available = (): OpenApp[] => {
    const taken = new Set(s().apps.map((rule) => rule.id));
    return apps().filter((app) => !taken.has(app.id));
  };

  return (
    <Show
      when={!adding()}
      fallback={
        <div class="ura-set-gallery ura-set-sections-single ura-set-install-list">
          <Show when={appsState() === 'loading'}>
            <ListSkeleton label={t('computer.add.loading')} />
          </Show>
          <Show when={appsState() === 'error'}>
            <SettingsError message={t('computer.add.error')} onRetry={() => void loadApps()} />
          </Show>
          <Show when={appsState() === 'ready'}>
            <Show
              when={available().length > 0}
              fallback={
                <p class="ura-set-kb-empty">
                  {apps().length === 0 ? t('computer.add.none') : t('computer.add.alreadyAdded')}
                </p>
              }
            >
              <PropertyGroup label={t('computer.add.openTitle')}>
                <For each={available()}>
                  {(app) => (
                    <PropertyRow label={app.name} leading={rowIcon(LayoutGrid)}>
                      <Button
                        variant="secondary"
                        ariaLabel={t('computer.add.addAria', { name: app.name })}
                        onClick={() => addRule(app)}
                      >
                        {t('computer.add.addButton')}
                      </Button>
                    </PropertyRow>
                  )}
                </For>
              </PropertyGroup>
            </Show>
          </Show>
        </div>
      }
    >
      <div class="ura-set-appearance">
        <SectionTabs
          ariaLabel={t('computer.tabs.label')}
          tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
          sectionId={sectionId}
        />
        <div class="ura-set-sections ura-set-sections-single">
          <section
            id={sectionId('access')}
            class="ura-set-section"
            aria-labelledby="ura-set-h-computer"
          >
            <h3 id="ura-set-h-computer" class="ura-set-section-title">
              {t('computer.tabs.access')}
            </h3>
            <PropertyGroup label={t('computer.tabs.access')}>
              <PropertyRow
                label={t('computer.on.label')}
                description={t('computer.on.info')}
                settingId="computer.enabled"
                leading={rowIcon(Power)}
              >
                <Switch
                  ariaLabel={t('computer.on.label')}
                  checked={s().enabled}
                  disabled={!setting.ready()}
                  onChange={(on) => save({ enabled: on })}
                />
              </PropertyRow>
              <PropertyRow
                label={t('computer.control.label')}
                description={t(
                  s().control ? 'computer.control.control.info' : 'computer.control.look.info',
                )}
                settingId="computer.control"
                leading={rowIcon(s().control ? CursorPointer : Eye)}
                disabled={!s().enabled}
              >
                <SegmentedControl<'look' | 'control'>
                  ariaLabel={t('computer.control.label')}
                  disabled={!setting.ready() || !s().enabled}
                  value={s().control ? 'control' : 'look'}
                  options={[
                    { value: 'look', label: t('computer.control.look') },
                    { value: 'control', label: t('computer.control.control') },
                  ]}
                  onChange={(next) => save({ control: next === 'control' })}
                />
              </PropertyRow>
            </PropertyGroup>
          </section>

          <section id={sectionId('apps')} class="ura-set-section" aria-labelledby="ura-set-h-apps">
            <h3 id="ura-set-h-apps" class="ura-set-section-title">
              {t('computer.apps.title')}
            </h3>
            <PropertyGroup label={t('computer.apps.title')}>
              <PropertyRow
                label={t('computer.rest.label')}
                description={t(
                  s().rest === 'ask' ? 'computer.rest.ask.info' : 'computer.rest.deny.info',
                )}
                settingId="computer.rest"
                leading={rowIcon(LayoutGrid)}
                disabled={!s().enabled}
              >
                <span
                  class="ura-set-tool-policy"
                  data-lone={s().apps.length > 0 ? 'true' : undefined}
                >
                  <Select<'ask' | 'deny'>
                    label={t('computer.rest.label')}
                    hideLabel
                    disabled={!setting.ready() || !s().enabled}
                    value={s().rest}
                    options={[
                      { value: 'ask', label: t('computer.rest.ask') },
                      { value: 'deny', label: t('computer.rest.deny') },
                    ]}
                    onChange={(rest) => save({ rest })}
                  />
                </span>
              </PropertyRow>
              <For each={s().apps}>
                {(rule: ComputerAppRule) => (
                  <PropertyRow
                    label={rule.name}
                    settingId={`computer.app.${rule.id}`}
                    leading={rowIcon(LayoutGrid)}
                    disabled={!s().enabled}
                  >
                    <span class="ura-set-tool-policy">
                      <Select<ComputerAppPolicy>
                        label={rule.name}
                        hideLabel
                        disabled={!setting.ready() || !s().enabled}
                        value={rule.policy}
                        options={COMPUTER_APP_POLICIES.map((policy) => ({
                          value: policy,
                          label: t(`computer.policy.${policy}` as CatalogKey),
                        }))}
                        onChange={(policy) => setPolicy(rule.id, policy)}
                      />
                    </span>
                    <IconButton
                      ariaLabel={t('computer.rule.remove', { name: rule.name })}
                      dataTooltip={t('computer.rule.removeTip')}
                      disabled={!setting.ready()}
                      icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                      onClick={() => removeRule(rule.id)}
                    />
                  </PropertyRow>
                )}
              </For>
              <DashedAddButton
                label={t('computer.add.label')}
                disabled={!setting.ready() || !s().enabled}
                empty={s().apps.length === 0}
                emptyTitle={t('computer.add.emptyRules')}
                emptyDescription={t('computer.add.emptyRulesInfo')}
                onClick={openAdd}
              />
            </PropertyGroup>
          </section>

          <section id={sectionId('stop')} class="ura-set-section" aria-labelledby="ura-set-h-stop">
            <h3 id="ura-set-h-stop" class="ura-set-section-title">
              {t('computer.stop.title')}
            </h3>
            <PropertyGroup label={t('computer.stop.title')}>
              <PropertyRow
                label={t('computer.stop.keys.label')}
                description={t('computer.stop.keys.info')}
                settingId="computer.stop"
                leading={rowIcon(Hand)}
              >
                <div class="flex items-center gap-2">
                  <span class="ura-set-kb-keys" aria-keyshortcuts={formatForAria(stopKeys())}>
                    <For each={splitKeys(formatKeys(stopKeys()))}>
                      {(key) => <kbd class="ura-set-kb-key">{key}</kbd>}
                    </For>
                  </span>
                  <Show when={props.onOpenKeybindings}>
                    {(openKeybindings) => (
                      <Button
                        variant="secondary"
                        trailingIcon={
                          <ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />
                        }
                        onClick={() => openKeybindings()()}
                      >
                        {t('shell.settings.keybindings')}
                      </Button>
                    )}
                  </Show>
                </div>
              </PropertyRow>
              <PropertyRow
                label={t('computer.pause.label')}
                description={t('computer.pause.info')}
                settingId="computer.pause"
                leading={rowIcon(CursorPointer)}
                disabled={!s().enabled}
              >
                <Switch
                  ariaLabel={t('computer.pause.label')}
                  checked={s().pause}
                  disabled={!setting.ready() || !s().enabled}
                  onChange={(on) => save({ pause: on })}
                />
              </PropertyRow>
            </PropertyGroup>
          </section>
        </div>
      </div>
    </Show>
  );
}
