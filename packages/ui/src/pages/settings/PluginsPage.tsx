/**
 * Settings â†’ Plugins: small add-ons from a folder or a web address that add commands and skills, never run code.
 * A plugin is looked up first so its contents are shown before it is installed; installed plugins are switched on
 * or off here and their contributions show up in the `/` menu and the skills list.
 */
import type { JSX } from '@solidjs/web';
import type { PluginItem } from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { AppCallError, useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import type { DirectoryPickerFn } from '../../lib/file-picker';
import { DashedAddButton } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { Input } from '../../primitives/controls/Input';
import { Switch } from '../../primitives/controls/Switch';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { FolderOpen, Globe, Power, Puzzle, Sparkles, SquareTerminal } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ItemList, ListHead, useSubpage } from './shared/ItemList';
import { ResetSection, rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

type Translate = ReturnType<typeof usePrimitiveTranslate>;

const ERROR_KEYS: Record<string, CatalogKey> = {
  invalid_manifest: 'plugins.error.invalid_manifest',
  not_found: 'plugins.error.not_found',
  invalid_address: 'plugins.error.invalid_address',
  network: 'plugins.error.network',
  lookup_expired: 'plugins.error.lookup_expired',
  failed: 'plugins.error.failed',
};

const errorKey = (code: string): CatalogKey => ERROR_KEYS[code] ?? 'plugins.error.failed';
const codeOf = (error: unknown): string => (error instanceof AppCallError ? error.code : 'failed');

type View = 'list' | 'add' | { readonly plugin: string };

interface FoundEvent {
  readonly lookupId: string;
  readonly plugin?: PluginItem;
  readonly installed?: string;
  readonly code?: string;
}

export interface PluginsPageProps {
  /** Native folder picker for "Choose folder"; wired from AppShell. */
  readonly pickDirectory?: DirectoryPickerFn;
}

/** Settings â†’ Plugins. */
export function PluginsPage(props: PluginsPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const setting = useAppSetting('plugins');
  const [plugins, setPlugins] = createSignal<readonly PluginItem[]>([]);
  const [ready, setReady] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [folderError, setFolderError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [view, setView] = createSignal<View>('list');
  const [address, setAddress] = createSignal('');
  const [lookupId, setLookupId] = createSignal<string | null>(null);
  const [found, setFound] = createSignal<PluginItem>();
  const [installed, setInstalled] = createSignal<string>();
  const [looking, setLooking] = createSignal(false);
  const [installing, setInstalling] = createSignal(false);
  const [addError, setAddError] = createSignal<string | null>(null);
  let alive = true;
  let loadSeq = 0;
  const [earlyFound, setEarlyFound] = createSignal<FoundEvent>();

  const reload = (): void => {
    const seq = ++loadSeq;
    void rpc.call('plugins.list', {}).then(
      ({ plugins: list }) => {
        if (!alive || seq !== loadSeq) return;
        setPlugins(list);
        setReady(true);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!alive || seq !== loadSeq) return;
        setLoadError(codeOf(error));
      },
    );
  };

  const applyFound = (event: {
    readonly plugin?: PluginItem;
    readonly installed?: string;
    readonly code?: string;
  }): void => {
    setLooking(false);
    if (event.plugin) {
      setFound(event.plugin);
      setInstalled(event.installed);
      setAddError(null);
    } else {
      setFound(undefined);
      setInstalled(undefined);
      setAddError(errorKey(event.code ?? 'failed'));
    }
  };

  const stopFound = rpc.on('plugins.found', (event) => {
    const active = lookupId();
    if (active === event.lookupId) applyFound(event);
    else setEarlyFound(event);
  });
  const stopChanges = rpc.on('plugins.changed', () => reload());
  const stopReconnect = rpc.onReconnect(() => reload());
  reload();
  onCleanup(() => {
    alive = false;
    stopFound();
    stopChanges();
    stopReconnect();
  });

  let lookupSeq = 0;

  const back = (): void => {
    lookupSeq += 1;
    setView('list');
    setActionError(null);
  };

  const openAdd = (): void => {
    lookupSeq += 1;
    setAddress('');
    setLookupId(null);
    setFound(undefined);
    setInstalled(undefined);
    setLooking(false);
    setInstalling(false);
    setAddError(null);
    setEarlyFound(undefined);
    setView('add');
  };

  const openPlugin = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? plugins().find((plugin) => plugin.id === current.plugin)
      : undefined;
  });

  useSubpage(
    () => {
      if (view() === 'add') {
        return { title: t('plugins.add.title'), description: t('plugins.add.description') };
      }
      const plugin = openPlugin();
      return plugin
        ? {
            title: plugin.name,
            description: t('plugins.detail.description', {
              version: plugin.version,
              description: plugin.description,
            }),
          }
        : null;
    },
    () => back(),
  );

  const isOn = (id: string): boolean => setting.value().enabled[id] ?? true;
  const setOn = (id: string, on: boolean): void => {
    if (!setting.ready()) return;
    void setting.save({ enabled: { ...setting.value().enabled, [id]: on } });
  };

  const openFolder = async (): Promise<void> => {
    setFolderError(null);
    try {
      await rpc.call('plugins.openFolder', {});
    } catch (error) {
      setFolderError(codeOf(error));
    }
  };

  const lookUp = async (
    source: { readonly folder: string } | { readonly address: string },
  ): Promise<void> => {
    if (looking() || installing()) return;
    const seq = ++lookupSeq;
    setLooking(true);
    setFound(undefined);
    setInstalled(undefined);
    setAddError(null);
    setLookupId(null);
    setEarlyFound(undefined);
    try {
      const result = await rpc.call('plugins.lookUp', source);
      if (!alive || seq !== lookupSeq) return;
      setLookupId(result.lookupId);
      const early = earlyFound();
      if (early && early.lookupId === result.lookupId) {
        setEarlyFound(undefined);
        applyFound(early);
      }
    } catch (error) {
      if (!alive || seq !== lookupSeq) return;
      setLooking(false);
      setAddError(errorKey(codeOf(error)));
    }
  };

  const lookUpAddress = (): void => {
    const value = address().trim();
    if (value === '') return;
    void lookUp({ address: value });
  };

  const chooseFolder = async (): Promise<void> => {
    if (!props.pickDirectory) {
      setAddError(errorKey('failed'));
      return;
    }
    try {
      const folder = await props.pickDirectory(t('plugins.add.chooseFolder'));
      if (!folder) return;
      await lookUp({ folder });
    } catch {
      setAddError(errorKey('failed'));
    }
  };

  const install = async (): Promise<void> => {
    const id = lookupId();
    if (!id || installing()) return;
    setInstalling(true);
    setAddError(null);
    try {
      await rpc.call('plugins.install', { lookupId: id });
      if (!alive) return;
      reload();
      back();
    } catch (error) {
      if (!alive) return;
      setAddError(errorKey(codeOf(error)));
    } finally {
      if (alive) setInstalling(false);
    }
  };

  const remove = async (id: string): Promise<void> => {
    setActionError(null);
    try {
      await rpc.call('plugins.remove', { id });
      if (!alive) return;
      reload();
      back();
    } catch (error) {
      if (!alive) return;
      setActionError(codeOf(error));
    }
  };

  return (
    <Show
      when={view() !== 'list' && (view() === 'add' || openPlugin() !== undefined)}
      fallback={
        <div class="ura-set-sections ura-set-sections-single">
          <section class="ura-set-section" aria-labelledby="ura-set-h-plugins">
            <ListHead
              first
              id="ura-set-h-plugins"
              title={t('plugins.list.title')}
              note={t('plugins.list.note')}
            >
              <Button
                variant="ghost"
                leadingIcon={<FolderOpen class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={() => void openFolder()}
              >
                {t('plugins.openFolder')}
              </Button>
            </ListHead>
            <Show when={loadError()}>
              {(code) => (
                <p class="ura-set-error-text" role="status">
                  {t(errorKey(code()))}
                </p>
              )}
            </Show>
            <Show when={folderError()}>
              <p class="ura-set-error-text" role="status">
                {t('plugins.error.open_folder')}
              </p>
            </Show>
            <Show when={actionError()}>
              {(code) => (
                <p class="ura-set-error-text" role="status">
                  {t(errorKey(code()))}
                </p>
              )}
            </Show>
            <Show when={!ready() && loadError() === null}>
              <ListSkeleton />
            </Show>
            <Show when={plugins().length > 0}>
              <ItemList
                label={t('plugins.list.title')}
                items={plugins().map((plugin) => ({
                  id: plugin.id,
                  name: plugin.name,
                  note: plugin.description,
                  glyph: Puzzle,
                  on: isOn(plugin.id),
                }))}
                onOpen={(id) => {
                  setActionError(null);
                  setView({ plugin: id });
                }}
                onSwitch={(id, on) => setOn(id, on)}
              />
            </Show>
            <DashedAddButton
              bare
              label={t('plugins.add.label')}
              empty={ready() && plugins().length === 0}
              emptyTitle={t('plugins.empty.title')}
              emptyDescription={t('plugins.empty.description')}
              onClick={openAdd}
            />
          </section>
        </div>
      }
    >
      <Show
        when={openPlugin()}
        fallback={
          <AddPlugin
            t={t}
            address={address()}
            looking={looking()}
            installing={installing()}
            found={found()}
            installed={installed()}
            error={addError()}
            canPickFolder={props.pickDirectory !== undefined}
            onAddress={(value) => {
              setAddress(value);
              setAddError(null);
            }}
            onLookUpAddress={lookUpAddress}
            onChooseFolder={() => void chooseFolder()}
            onInstall={() => void install()}
          />
        }
      >
        {(plugin) => (
          <div class="ura-set-sections ura-set-sections-single">
            <section class="ura-set-section" aria-labelledby="ura-set-h-plugin">
              <h3 id="ura-set-h-plugin" class="ura-set-section-title">
                {t('plugins.section.title')}
              </h3>
              <PropertyGroup label={t('plugins.section.title')}>
                <PropertyRow
                  label={t('plugins.on.label', { name: plugin().name })}
                  description={t('plugins.on.info')}
                  settingId="plugins.on"
                  leading={rowIcon(Power)}
                >
                  <Switch
                    ariaLabel={t('plugins.on.label', { name: plugin().name })}
                    checked={isOn(plugin().id)}
                    disabled={!setting.ready()}
                    onChange={(on) => setOn(plugin().id, on)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </section>
            <PluginContents plugin={plugin()} />
            <Show when={actionError()}>
              {(code) => (
                <p class="ura-set-error-text" role="status">
                  {t(errorKey(code()))}
                </p>
              )}
            </Show>
            <ResetSection
              id="plugin"
              action="remove"
              label={t('plugins.remove.label')}
              description={t('plugins.remove.description')}
              ariaLabel={t('plugins.remove.aria', { name: plugin().name })}
              onConfirm={() => void remove(plugin().id)}
            />
          </div>
        )}
      </Show>
    </Show>
  );
}

/** The commands, skills and unused parts a plugin's manifest declares. */
function PluginContents(props: { readonly plugin: PluginItem }): JSX.Element {
  const t = usePrimitiveTranslate();
  const empty = (): boolean =>
    props.plugin.commands.length === 0 &&
    props.plugin.skills.length === 0 &&
    props.plugin.unused.length === 0;
  return (
    <section class="ura-set-section" aria-labelledby="ura-set-h-plugin-contents">
      <h3 id="ura-set-h-plugin-contents" class="ura-set-section-title">
        {t('plugins.can.title')}
      </h3>
      <Show when={!empty()} fallback={<p class="ura-set-section-note">{t('plugins.can.empty')}</p>}>
        <PropertyGroup label={t('plugins.can.title')}>
          <For each={props.plugin.commands}>
            {(command) => (
              <PropertyRow
                label={`/${command.name}`}
                description={command.description || t('plugins.can.command')}
                leading={rowIcon(SquareTerminal)}
              >
                {null}
              </PropertyRow>
            )}
          </For>
          <For each={props.plugin.skills}>
            {(skill) => (
              <PropertyRow
                label={skill.name}
                description={skill.description || t('plugins.can.skill')}
                leading={rowIcon(Sparkles)}
              >
                {null}
              </PropertyRow>
            )}
          </For>
          <For each={props.plugin.unused}>
            {(part) => (
              <PropertyRow
                label={t(`plugins.can.unused.${part}` as CatalogKey)}
                description={t('plugins.can.unused.info')}
                leading={rowIcon(Puzzle)}
              >
                {null}
              </PropertyRow>
            )}
          </For>
        </PropertyGroup>
      </Show>
    </section>
  );
}

function AddPlugin(props: {
  readonly t: Translate;
  readonly address: string;
  readonly looking: boolean;
  readonly installing: boolean;
  readonly found: PluginItem | undefined;
  readonly installed: string | undefined;
  readonly error: string | null;
  readonly canPickFolder: boolean;
  readonly onAddress: (value: string) => void;
  readonly onLookUpAddress: () => void;
  readonly onChooseFolder: () => void;
  readonly onInstall: () => void;
}): JSX.Element {
  const t = props.t;
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('plugins.add.title')}>
        <PropertyRow
          label={t('plugins.add.fromFolder.label')}
          description={t('plugins.add.fromFolder.description')}
          settingId="plugins.folder"
          leading={rowIcon(FolderOpen)}
        >
          <Button
            variant="secondary"
            disabled={!props.canPickFolder || props.looking || props.installing}
            onClick={() => props.onChooseFolder()}
          >
            {t('plugins.add.chooseFolder')}
          </Button>
        </PropertyRow>
        <PropertyRow
          label={t('plugins.add.fromWeb.label')}
          description={t('plugins.add.fromWeb.description')}
          settingId="plugins.address"
          leading={rowIcon(Globe)}
        >
          <span class="ura-set-own-server">
            <Input
              label={t('plugins.add.address.label')}
              hideLabel
              value={props.address}
              placeholder={t('plugins.add.address.placeholder')}
              spellcheck={false}
              disabled={props.installing}
              onInput={(value) => props.onAddress(value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') props.onLookUpAddress();
              }}
            />
          </span>
          <Button
            variant="secondary"
            disabled={props.address.trim() === '' || props.looking || props.installing}
            onClick={() => props.onLookUpAddress()}
          >
            {props.looking ? t('plugins.add.looking') : t('plugins.add.lookUp')}
          </Button>
        </PropertyRow>
      </PropertyGroup>
      <Show when={props.error}>
        {(code) => (
          <p class="ura-set-error-text" role="status">
            {t(code() as CatalogKey)}
          </p>
        )}
      </Show>
      <Show when={props.found}>
        {(plugin) => (
          <div class="ura-set-plugin-found">
            <PropertyGroup label={t('plugins.add.found.title')}>
              <PropertyRow
                label={`${plugin().name} ${plugin().version}`}
                description={plugin().description}
                leading={rowIcon(Puzzle)}
              >
                <Button
                  variant="primary"
                  disabled={props.installing}
                  onClick={() => props.onInstall()}
                >
                  {props.installing ? t('plugins.add.installing') : t('plugins.add.install')}
                </Button>
              </PropertyRow>
            </PropertyGroup>
            <Show when={props.installed}>
              {(version) => (
                <p class="ura-set-section-note" role="status">
                  {t('plugins.add.found.installed', { version: version() })}
                </p>
              )}
            </Show>
            <PluginContents plugin={plugin()} />
          </div>
        )}
      </Show>
    </div>
  );
}
