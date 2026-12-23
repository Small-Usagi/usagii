/** Computer use mock: whether agents may use other apps, which ones, and how to stop them. Off until switched on. */
import { createSignal, createStore, For, Show } from 'solid-js';
import { Button, SegmentedControl, Select, Switch } from '../../components/primitives';
import { IconButton } from '../../primitives/controls';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  CursorPointer,
  Eye,
  Hand,
  LayoutGrid,
  Monitor,
  Palette,
  Power,
  Terminal,
  X,
} from '../../primitives/icon';
import { AnchorTabs } from './AnchorTabs';
import { useSubpage } from './ItemList';
import { MOCK_PARAMS } from './mock-state';
import { type RowGlyph, rowIcon } from './row-icon';

const TABS = [
  { id: 'access', label: 'Access' },
  { id: 'apps', label: 'Apps' },
  { id: 'stop', label: 'Stopping' },
] as const;
const sectionId = (id: string) => `ura-set-computer-${id}`;

type AppPolicy = 'allow' | 'ask' | 'deny';
interface AppRule {
  readonly id: string;
  readonly name: string;
  readonly glyph: RowGlyph;
  policy: AppPolicy;
}

const POLICIES: { value: AppPolicy; label: string }[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask first' },
  { value: 'deny', label: 'Never' },
];

/** Stand-in for the apps with an open window. */
const OPEN_APPS: Omit<AppRule, 'policy'>[] = [
  { id: 'figma', name: 'Figma', glyph: Palette },
  { id: 'excel', name: 'Excel', glyph: LayoutGrid },
  { id: 'terminal', name: 'Windows Terminal', glyph: Terminal },
  { id: 'settings', name: 'Windows Settings', glyph: Monitor },
];

/** Lives in the mock root, so values survive switching sections. */
export function createComputerMock() {
  const [state, setState] = createStore<{
    on: boolean;
    control: boolean;
    rest: AppPolicy;
    pause: boolean;
    apps: AppRule[];
  }>({
    on: MOCK_PARAMS.get('computer') === 'on',
    control: true,
    rest: 'ask',
    pause: true,
    apps: [],
  });
  return {
    state,
    edit: (change: (draft: typeof state) => void) =>
      setState((draft) => {
        change(draft);
      }),
  };
}
export type ComputerMockApi = ReturnType<typeof createComputerMock>;

export function ComputerPage(props: { readonly api: ComputerMockApi }) {
  const s = props.api.state;
  const edit = props.api.edit;
  const [adding, setAdding] = createSignal(false);
  useSubpage(
    () =>
      adding()
        ? {
            title: 'Add an app',
            description: 'Apps with an open window. Start one to see it here.',
          }
        : null,
    () => setAdding(false),
  );
  const left = () => OPEN_APPS.filter((app) => !s.apps.some((rule) => rule.id === app.id));
  return (
    <Show
      when={!adding()}
      fallback={
        <div class="ura-set-gallery ura-set-sections-single ura-set-install-list ura-set-page-in">
          <Show
            when={left().length > 0}
            fallback={<p class="ura-set-kb-empty">Every open app is already in your list.</p>}
          >
            <PropertyGroup label="Open apps">
              <For each={left()}>
                {(app) => (
                  <PropertyRow label={app.name} leading={rowIcon(app.glyph)}>
                    <Button
                      variant="secondary"
                      ariaLabel={`Add ${app.name}`}
                      onClick={() => {
                        edit((draft) => {
                          draft.apps.push({ ...app, policy: 'allow' });
                        });
                        setAdding(false);
                      }}
                    >
                      Add
                    </Button>
                  </PropertyRow>
                )}
              </For>
            </PropertyGroup>
          </Show>
        </div>
      }
    >
      <div class="ura-set-appearance">
        <AnchorTabs ariaLabel="Computer use sections" tabs={TABS} sectionId={sectionId} />
        <div class="ura-set-sections ura-set-sections-single">
          <section
            id={sectionId('access')}
            class="ura-set-section"
            aria-labelledby="ura-set-h-computer"
          >
            <h3 id="ura-set-h-computer" class="ura-set-section-title">
              Access
            </h3>
            <PropertyGroup label="Access">
              <PropertyRow
                label="Computer use"
                description="Lets agents work in other apps on this computer."
                settingId="computer.on"
                leading={rowIcon(Power)}
              >
                <Switch
                  ariaLabel="Computer use"
                  checked={s.on}
                  onChange={(on) =>
                    edit((draft) => {
                      draft.on = on;
                    })
                  }
                />
              </PropertyRow>
              <PropertyRow
                label="Agents can"
                description={
                  s.control
                    ? 'See a window, and click, type and scroll in it.'
                    : 'See a window, but not change anything in it.'
                }
                settingId="computer.control"
                leading={rowIcon(s.control ? CursorPointer : Eye)}
                disabled={!s.on}
              >
                <SegmentedControl
                  ariaLabel="Agents can"
                  disabled={!s.on}
                  value={s.control ? 'control' : 'look'}
                  options={[
                    { value: 'look', label: 'Only look' },
                    { value: 'control', label: 'Look and control' },
                  ]}
                  onChange={(next) =>
                    edit((draft) => {
                      draft.control = next === 'control';
                    })
                  }
                />
              </PropertyRow>
            </PropertyGroup>
          </section>

          <section id={sectionId('apps')} class="ura-set-section" aria-labelledby="ura-set-h-apps">
            <h3 id="ura-set-h-apps" class="ura-set-section-title">
              Apps
            </h3>
            <PropertyGroup label="Apps">
              <PropertyRow
                label="Apps without a rule"
                description={
                  s.rest === 'ask'
                    ? 'An agent asks once per chat before it uses one.'
                    : 'Agents can only use the apps you add below.'
                }
                settingId="computer.rest"
                leading={rowIcon(LayoutGrid)}
                disabled={!s.on}
              >
                <span
                  class="ura-set-tool-policy"
                  data-lone={s.apps.length > 0 ? 'true' : undefined}
                >
                  <Select
                    label="Apps without a rule"
                    hideLabel
                    disabled={!s.on}
                    value={s.rest}
                    options={POLICIES.filter((policy) => policy.value !== 'allow')}
                    onChange={(next) =>
                      edit((draft) => {
                        draft.rest = next;
                      })
                    }
                  />
                </span>
              </PropertyRow>
              <For each={s.apps} keyed={(app) => app.id}>
                {(app) => (
                  <PropertyRow label={app().name} leading={rowIcon(app().glyph)} disabled={!s.on}>
                    <span class="ura-set-tool-policy">
                      <Select
                        label={app().name}
                        hideLabel
                        disabled={!s.on}
                        value={app().policy}
                        options={POLICIES}
                        onChange={(policy) => {
                          const { id } = app();
                          edit((draft) => {
                            const rule = draft.apps.find((entry) => entry.id === id);
                            if (rule) rule.policy = policy;
                          });
                        }}
                      />
                    </span>
                    <IconButton
                      ariaLabel={`Remove the rule for ${app().name}`}
                      dataTooltip="Remove rule"
                      icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                      onClick={() => {
                        const { id } = app();
                        edit((draft) => {
                          const index = draft.apps.findIndex((entry) => entry.id === id);
                          if (index >= 0) draft.apps.splice(index, 1);
                        });
                      }}
                    />
                  </PropertyRow>
                )}
              </For>
              <DashedAddButton
                label="Add app"
                disabled={!s.on}
                empty={s.apps.length === 0}
                emptyTitle="No app rules yet."
                emptyDescription="Add one to always allow an app, or keep agents out of it."
                onClick={() => setAdding(true)}
              />
            </PropertyGroup>
          </section>

          <section id={sectionId('stop')} class="ura-set-section" aria-labelledby="ura-set-h-stop">
            <h3 id="ura-set-h-stop" class="ura-set-section-title">
              Stopping
            </h3>
            <PropertyGroup label="Stopping">
              <PropertyRow
                label="Stop everything"
                description="Works from any app, even when Usagii isn't in front."
                settingId="computer.stop"
                leading={rowIcon(Hand)}
              >
                <span class="ura-set-kb-keys">
                  <For each={['Ctrl', 'Alt', 'Esc']}>
                    {(key) => <kbd class="ura-set-kb-key">{key}</kbd>}
                  </For>
                </span>
              </PropertyRow>
              <PropertyRow
                label="Pause when you step in"
                description="Moving the mouse or typing pauses the agent until you let it go on."
                settingId="computer.pause"
                leading={rowIcon(CursorPointer)}
                disabled={!s.on}
              >
                <Switch
                  ariaLabel="Pause when you step in"
                  checked={s.pause}
                  disabled={!s.on}
                  onChange={(on) =>
                    edit((draft) => {
                      draft.pause = on;
                    })
                  }
                />
              </PropertyRow>
            </PropertyGroup>
          </section>
        </div>
      </div>
    </Show>
  );
}
