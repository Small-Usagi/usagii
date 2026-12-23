/**
 * Browser redesign mock: new-tab defaults, what agents may do in the browser pane, and the optional tools. The homepage runs through the real `createBrowserSettings()` rules over in-memory
 * storage and the screen sizes are the toolbar's own presets; the agent permissions and default size are mock-only, and
 * installs are faked with a timer. Seed those with `&pw=ready|installing|error` and `&ab=...`.
 */
import type { JSX } from '@solidjs/web';
import {
  BROWSER_DEVICE_PRESET_GROUPS,
  BUILTIN_OPTIONAL_TOOLS,
  type BuiltinOptionalToolId,
  browserSettingsSchema,
  RESPONSIVE_DEVICE_ID,
} from '@usagii/shared';
import { createSignal, onCleanup, Show, untrack } from 'solid-js';
import { Badge, Button, Input, Select, Switch } from '../../components/primitives';
import { translate } from '../../i18n/catalog';
import type { CatalogKey } from '../../i18n/types';
import { createBrowserSettings } from '../../lib/browser-settings';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bot,
  CursorPointer,
  EyeOff,
  FlaskConical,
  Home,
  Lock,
  Monitor,
  RefreshCw,
  RotateCcw,
  Smartphone,
} from '../../primitives/icon';
import { AnchorTabs } from './AnchorTabs';
import { MOCK_PARAMS } from './mock-state';
import { type RowGlyph, rowIcon } from './row-icon';

type ToolState = 'not_installed' | 'installing' | 'ready' | 'error';

const DEFAULT_HOMEPAGE = browserSettingsSchema.parse({}).homepage;

export const SCREEN_SIZES = [
  { value: RESPONSIVE_DEVICE_ID as string, label: 'Fit the pane' },
  ...BROWSER_DEVICE_PRESET_GROUPS.flatMap((group) =>
    group.presets.map((preset) => ({
      value: preset.presetId,
      label: translate('en', preset.labelKey as CatalogKey),
      group: translate('en', group.labelKey),
      detail: `${preset.viewportWidth} × ${preset.viewportHeight}`,
    })),
  ),
];

/** Lives in the mock root, so values survive switching sections. */
export function createBrowserMock() {
  const memory = new Map<string, string>();
  const settings = createBrowserSettings({
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, value),
  });
  const [screenSize, setScreenSize] = createSignal<string>(RESPONSIVE_DEVICE_ID);
  const [agentControl, setAgentControl] = createSignal(true);
  const [agentPasswords, setAgentPasswords] = createSignal(true);
  const [agentResize, setAgentResize] = createSignal(true);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const fakeTool = (id: BuiltinOptionalToolId, param: string) => {
    const seed = MOCK_PARAMS.get(param);
    const [state, setState] = createSignal<ToolState>(
      seed === 'ready' || seed === 'installing' || seed === 'error' ? seed : 'not_installed',
    );
    const [checking, setChecking] = createSignal(false);
    return {
      sizeMb: BUILTIN_OPTIONAL_TOOLS[id].sizeEstimateMb,
      state,
      checking,
      install: () => {
        setState('installing');
        later(1800, () => setState('ready'));
      },
      check: () => {
        setChecking(true);
        later(700, () => setChecking(false));
      },
    };
  };
  return {
    settings,
    screenSize,
    setScreenSize,
    agentControl,
    setAgentControl,
    agentPasswords,
    setAgentPasswords,
    agentResize,
    setAgentResize,
    playwright: fakeTool('playwright-core', 'pw'),
    background: fakeTool('agent-browser', 'ab'),
  };
}

export type BrowserMockApi = ReturnType<typeof createBrowserMock>;

/** One optional download: install, repair, or a badge once it is there. */
function ToolRow(props: {
  readonly name: string;
  readonly description: string;
  readonly settingId: string;
  readonly icon: RowGlyph;
  readonly tool: BrowserMockApi['playwright'];
}): JSX.Element {
  const state = () => props.tool.state();
  const installLabel = () =>
    state() === 'installing'
      ? 'Installing…'
      : state() === 'error'
        ? 'Repair'
        : `Install (${props.tool.sizeMb} MB)`;
  return (
    <PropertyRow
      label={props.name}
      description={
        <span role="status">
          <Show
            when={state() !== 'error'}
            fallback={
              <span class="ura-set-error-text">
                The install didn't finish. Repair downloads it again.
              </span>
            }
          >
            {props.description}
          </Show>
        </span>
      }
      settingId={props.settingId}
      leading={rowIcon(props.icon)}
    >
      <Show when={state() === 'ready' || state() === 'error'}>
        <Button
          variant="ghost"
          iconOnly
          ariaLabel={`Check ${props.name} again`}
          dataTooltip="Check again"
          loading={props.tool.checking()}
          onClick={() => props.tool.check()}
        >
          <RefreshCw class="stroke-icon w-4 h-4" aria-hidden="true" />
        </Button>
      </Show>
      <Show
        when={state() === 'ready'}
        fallback={
          <Button
            variant="secondary"
            loading={state() === 'installing'}
            loadingLabel="Installing…"
            onClick={() => props.tool.install()}
          >
            {installLabel()}
          </Button>
        }
      >
        <Badge tone="success">Installed</Badge>
      </Show>
    </PropertyRow>
  );
}

/** `github.com` and `localhost:3000` are what people type; add the scheme they left out. */
function withScheme(raw: string): string {
  const text = raw.trim();
  if (text === '' || /^[a-z][a-z\d+.-]*:\/\//i.test(text)) return text;
  return `${/^(localhost|127\.|\[::1\])/i.test(text) ? 'http' : 'https'}://${text}`;
}

/**
 * The homepage field, shared with the Project page. Saves like every other setting here: on Enter or on leaving the
 * field, with no Save button. `onSave` gets a full address, or '' when the field was emptied.
 */
export function HomepageRow(props: {
  readonly settingId: string;
  readonly description: string;
  readonly value: string;
  readonly resettable: boolean;
  /** Draws the way back; call `revert` with the value the field should show afterwards. */
  readonly reset: (revert: (value: string) => void) => JSX.Element;
  readonly onSave: (raw: string) => { readonly homepage: string } | 'invalid' | 'save_failed';
}): JSX.Element {
  const [draft, setDraft] = createSignal(untrack(() => props.value));
  const [error, setError] = createSignal<string>();
  const show = (value: string) => {
    setError(undefined);
    setDraft(value);
  };
  const save = (raw: string) => {
    const result = props.onSave(withScheme(raw));
    if (typeof result === 'object') show(result.homepage);
    else {
      setError(
        result === 'invalid'
          ? 'Use a web address, like example.com.'
          : "Couldn't save the homepage. Try again.",
      );
    }
  };
  return (
    <PropertyRow
      label="Homepage"
      description={
        <span role="status">
          <Show when={error()} fallback={props.description}>
            {(message) => <span class="ura-set-error-text">{message()}</span>}
          </Show>
        </span>
      }
      settingId={props.settingId}
      leading={rowIcon(Home)}
    >
      <div class="ura-set-homepage">
        <Show when={props.resettable || error() !== undefined}>{props.reset(show)}</Show>
        <div
          class="ura-set-homepage-field"
          data-invalid={error() ? 'true' : undefined}
          onFocusOut={(event) => {
            // Read the field itself: the last keystroke may not have reached the signal yet.
            const typed = (event.target as HTMLInputElement).value ?? draft();
            if (typed !== props.value) save(typed);
          }}
        >
          <Input
            label="Homepage"
            hideLabel
            type="url"
            spellcheck={false}
            autocomplete="off"
            value={draft()}
            onInput={(value) => show(value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') save((event.target as HTMLInputElement).value);
            }}
          />
        </div>
      </div>
    </PropertyRow>
  );
}

const TABS = [
  { id: 'tabs', label: 'New tabs' },
  { id: 'agents', label: 'Agents' },
  { id: 'tools', label: 'Tools' },
];

const sectionId = (id: string) => `ura-set-browser-${id}`;

export function BrowserPage(props: { readonly api: BrowserMockApi }) {
  const settings = props.api.settings;
  const playwright = () => props.api.playwright.state();
  const ready = () => playwright() === 'ready';

  return (
    <div class="ura-set-appearance">
      <AnchorTabs ariaLabel="Browser sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('tabs')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-browser-tabs"
        >
          <h3 id="ura-set-h-browser-tabs" class="ura-set-section-title">
            New tabs
          </h3>
          <PropertyGroup label="New tabs">
            <HomepageRow
              settingId="browser.homepage"
              description="The page new browser tabs open."
              value={settings.homepage()}
              resettable={settings.homepage() !== DEFAULT_HOMEPAGE}
              reset={(revert) => (
                <button
                  type="button"
                  class="ura-prop-reset-btn"
                  aria-label="Reset homepage to DuckDuckGo"
                  data-tooltip="Reset to DuckDuckGo"
                  onClick={() => {
                    settings.saveHomepage(DEFAULT_HOMEPAGE);
                    revert(DEFAULT_HOMEPAGE);
                  }}
                >
                  <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
                </button>
              )}
              onSave={(raw) => {
                // Emptying the field asks for the default back.
                const result = settings.saveHomepage(raw === '' ? DEFAULT_HOMEPAGE : raw);
                return result === 'saved' ? { homepage: settings.homepage() } : result;
              }}
            />
            <PropertyRow
              label="Screen size"
              description="The device size new tabs start with. Each tab can still change its own."
              settingId="browser.screenSize"
              leading={rowIcon(Monitor)}
            >
              <Select
                label="Screen size"
                hideLabel
                value={props.api.screenSize()}
                options={SCREEN_SIZES}
                menuMinWidth={248}
                onChange={(value) => props.api.setScreenSize(value)}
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
            Agents
          </h3>
          <PropertyGroup label="Agents">
            <PropertyRow
              label="Browser control"
              description="Agents can open pages, click and type in your tabs. You can take over at any time."
              settingId="browser.agentControl"
              leading={rowIcon(CursorPointer)}
            >
              <Switch
                ariaLabel="Browser control"
                checked={props.api.agentControl()}
                onChange={(on) => props.api.setAgentControl(on)}
              />
            </PropertyRow>
            <PropertyRow
              label="Password requests"
              description="Agents can ask for one. Usagii fills it in, and they never see it."
              settingId="browser.agentPasswords"
              leading={rowIcon(Lock)}
              disabled={!props.api.agentControl()}
            >
              <Switch
                ariaLabel="Password requests"
                checked={props.api.agentControl() && props.api.agentPasswords()}
                disabled={!props.api.agentControl()}
                onChange={(on) => props.api.setAgentPasswords(on)}
              />
            </PropertyRow>
            <PropertyRow
              label="Screen size changes"
              description="Agents can switch a tab to a phone, tablet or desktop size to test it."
              settingId="browser.agentResize"
              leading={rowIcon(Smartphone)}
              disabled={!props.api.agentControl()}
            >
              <Switch
                ariaLabel="Screen size changes"
                checked={props.api.agentControl() && props.api.agentResize()}
                disabled={!props.api.agentControl()}
                onChange={(on) => props.api.setAgentResize(on)}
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
            Tools
          </h3>
          <PropertyGroup label="Tools">
            <ToolRow
              name="Background browser"
              description="A hidden browser for agents that isn't signed in to anything. Needs Chrome or Edge."
              settingId="browser.background"
              icon={EyeOff}
              tool={props.api.background}
            />
            <ToolRow
              name="Playwright"
              description="Runs browser tests and fakes network responses, using the built-in browser."
              settingId="browser.playwright"
              icon={FlaskConical}
              tool={props.api.playwright}
            />
            <PropertyRow
              label="Playwright for agents"
              description={
                ready()
                  ? 'Adds its tools to agent prompts, which uses some extra tokens.'
                  : `${playwright() === 'error' ? 'Repair' : 'Install'} Playwright first.`
              }
              settingId="browser.playwrightEnabled"
              leading={rowIcon(Bot)}
              disabled={!ready()}
            >
              <Switch
                ariaLabel="Playwright for agents"
                checked={ready() && settings.playwrightEnabled()}
                disabled={!ready()}
                onChange={(on) => void settings.savePlaywrightEnabled(on)}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}
