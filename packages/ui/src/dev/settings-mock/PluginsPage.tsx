/** Plugins mock: small add-ons from a file or a web address, which say what they can do first. `&plugins=sample` seeds it. */
import {
  createMemo,
  createSignal,
  createStore,
  For,
  Match,
  Show,
  Switch as Switcher,
} from 'solid-js';
import { Button, Input, Switch } from '../../components/primitives';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Columns2,
  FileText,
  FolderOpen,
  Globe,
  LayoutGrid,
  PenLine,
  Power,
  Puzzle,
  Wrench,
} from '../../primitives/icon';
import { ItemList, ListHead, useSubpage } from './ItemList';
import { MOCK_PARAMS } from './mock-state';
import { ResetSection } from './ResetSection';
import { type RowGlyph, rowIcon } from './row-icon';

/** Words for the permissions a plugin's manifest can list (`pluginPermissionSchema`). */
const PERMISSIONS = {
  'workspace.read': ['Read your project files', 'In projects where the plugin is on.', FileText],
  'workspace.write': ['Change your project files', 'In projects where the plugin is on.', PenLine],
  'mcp.tools': ['Give agents new tools', "They follow the chat's permissions.", Wrench],
  'ui.inline_block': ['Show cards in replies', 'Text and buttons drawn by Usagii.', LayoutGrid],
  'ui.right_pane': ['Add a pane beside the chat', 'You open it from the + menu.', Columns2],
} as const satisfies Record<string, readonly [string, string, RowGlyph]>;
type Permission = keyof typeof PERMISSIONS;

interface Plugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly permissions: readonly Permission[];
  on: boolean;
}

const SAMPLES: readonly Omit<Plugin, 'on'>[] = [
  {
    id: 'build-metrics',
    name: 'Build metrics',
    version: '1.2.0',
    description: 'Shows how long builds take, under the reply that ran them.',
    permissions: ['ui.inline_block', 'workspace.read'],
  },
  {
    id: 'standup-notes',
    name: 'Standup notes',
    version: '0.4.1',
    description: 'Turns yesterday’s chats into a short update for your team.',
    permissions: ['workspace.read', 'workspace.write', 'ui.right_pane'],
  },
];

/** Lives in the mock root, so values survive switching sections. */
export function createPluginMock() {
  const [plugins, setPlugins] = createStore<Plugin[]>(
    MOCK_PARAMS.get('plugins') === 'sample'
      ? SAMPLES.slice(0, 1).map((plugin) => ({ ...plugin, on: true }))
      : [],
  );
  return {
    plugins,
    add: (plugin: Omit<Plugin, 'on'>) =>
      setPlugins((draft) => {
        draft.push({ ...plugin, on: true });
      }),
    setOn: (id: string, on: boolean) =>
      setPlugins((draft) => {
        const plugin = draft.find((entry) => entry.id === id);
        if (plugin) plugin.on = on;
      }),
    remove: (id: string) =>
      setPlugins((draft) => {
        const index = draft.findIndex((entry) => entry.id === id);
        if (index >= 0) draft.splice(index, 1);
      }),
  };
}
export type PluginMockApi = ReturnType<typeof createPluginMock>;

type View = 'list' | 'add' | { readonly plugin: string };

export function PluginsPage(props: { readonly api: PluginMockApi }) {
  const [view, setView] = createSignal<View>('list');
  const back = () => setView('list');
  const open = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? props.api.plugins.find((plugin) => plugin.id === current.plugin)
      : undefined;
  });
  useSubpage(() => {
    if (view() === 'add')
      return {
        title: 'Add a plugin',
        description: 'You see what it can do before you install it.',
      };
    const plugin = open();
    return plugin
      ? { title: plugin.name, description: `Version ${plugin.version}. ${plugin.description}` }
      : null;
  }, back);
  return (
    <Switcher
      fallback={
        <div class="ura-set-sections ura-set-sections-single">
          <section class="ura-set-section" aria-labelledby="ura-set-h-plugins">
            <ListHead
              id="ura-set-h-plugins"
              title="Your plugins"
              note="Small add-ons for Usagii itself, made by you or someone you trust."
            >
              <Button
                variant="ghost"
                leadingIcon={<FolderOpen class="stroke-icon w-4 h-4" aria-hidden="true" />}
              >
                Open folder
              </Button>
            </ListHead>
            <Show when={props.api.plugins.length > 0}>
              <ItemList
                label="Your plugins"
                items={props.api.plugins.map((plugin) => ({
                  id: plugin.id,
                  name: plugin.name,
                  note: plugin.description,
                  glyph: Puzzle,
                  on: plugin.on,
                }))}
                onOpen={(plugin) => setView({ plugin })}
                onSwitch={props.api.setOn}
              />
            </Show>
            <DashedAddButton
              bare
              label="Add plugin"
              empty={props.api.plugins.length === 0}
              emptyTitle="No plugins yet."
              emptyDescription="Add one from a file or a web address."
              onClick={() => setView('add')}
            />
          </section>
        </div>
      }
    >
      <Match when={open()}>
        {(plugin) => (
          <div class="ura-set-sections ura-set-sections-single ura-set-page-in">
            <section class="ura-set-section" aria-labelledby="ura-set-h-plugin">
              <h3 id="ura-set-h-plugin" class="ura-set-section-title">
                Plugin
              </h3>
              <PropertyGroup label="Plugin">
                <PropertyRow
                  label={`Use ${plugin().name}`}
                  description="A project can switch it on or off for itself."
                  settingId="plugins.on"
                  leading={rowIcon(Power)}
                >
                  <Switch
                    ariaLabel={`Use ${plugin().name}`}
                    checked={plugin().on}
                    onChange={(on) => props.api.setOn(plugin().id, on)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </section>
            <PermissionList permissions={plugin().permissions} />
            <ResetSection
              id="plugin"
              action="remove"
              label="Remove this plugin"
              description="Files it made in your projects stay."
              ariaLabel={`Hold to remove ${plugin().name}`}
              onConfirm={() => {
                const { id } = plugin();
                back();
                props.api.remove(id);
              }}
            />
          </div>
        )}
      </Match>
      <Match when={view() === 'add'}>
        <AddPage api={props.api} onDone={back} />
      </Match>
    </Switcher>
  );
}

function PermissionList(props: { readonly permissions: readonly Permission[] }) {
  return (
    <section class="ura-set-section" aria-labelledby="ura-set-h-permissions">
      <h3 id="ura-set-h-permissions" class="ura-set-section-title">
        What it can do
      </h3>
      <PropertyGroup label="What it can do">
        <For each={props.permissions}>
          {(permission) => {
            const [label, description, glyph] = PERMISSIONS[permission];
            return (
              <PropertyRow label={label} description={description} leading={rowIcon(glyph)}>
                {null}
              </PropertyRow>
            );
          }}
        </For>
      </PropertyGroup>
    </section>
  );
}

function AddPage(props: { readonly api: PluginMockApi; readonly onDone: () => void }) {
  const [address, setAddress] = createSignal('');
  const [found, setFound] = createSignal<Omit<Plugin, 'on'>>();
  const [error, setError] = createSignal<string>();
  /** The mock always finds the next sample, whatever was picked. */
  const look = () => {
    const next = SAMPLES.find(
      (sample) => !props.api.plugins.some((plugin) => plugin.id === sample.id),
    );
    setError(next ? undefined : 'You already have this plugin.');
    setFound(next);
  };
  const lookUp = () => {
    if (/^https:\/\/[^\s/]+\.[^\s/]+\/\S+$/.test(address().trim())) look();
    else setError('Use a full address, like https://github.com/name/plugin.');
  };
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form">
      <PropertyGroup label="Add a plugin">
        <PropertyRow
          label="From a file"
          description="One you made or downloaded."
          settingId="plugins.file"
          leading={rowIcon(FileText)}
        >
          <Button variant="secondary" onClick={look}>
            Choose file
          </Button>
        </PropertyRow>
        <PropertyRow
          label="From the web"
          description={
            <span role="status" class={error() ? 'ura-set-error-text' : undefined}>
              {error() ?? 'A GitHub page or a direct link.'}
            </span>
          }
          settingId="plugins.address"
          leading={rowIcon(Globe)}
        >
          <span class="ura-set-own-server">
            <Input
              label="Plugin address"
              hideLabel
              value={address()}
              placeholder="https://github.com/name/plugin"
              spellcheck={false}
              onInput={(value) => {
                setAddress(value);
                setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') lookUp();
              }}
            />
          </span>
          <Button variant="secondary" disabled={address().trim() === ''} onClick={lookUp}>
            Look up
          </Button>
        </PropertyRow>
      </PropertyGroup>
      <Show when={found()}>
        {(plugin) => (
          <div class="ura-set-plugin-found">
            <PropertyGroup label="Found">
              <PropertyRow
                label={`${plugin().name} ${plugin().version}`}
                description={plugin().description}
                leading={rowIcon(Puzzle)}
              >
                <Button
                  variant="primary"
                  onClick={() => {
                    props.api.add(plugin());
                    props.onDone();
                  }}
                >
                  Install
                </Button>
              </PropertyRow>
            </PropertyGroup>
            <PermissionList permissions={plugin().permissions} />
          </div>
        )}
      </Show>
    </div>
  );
}
