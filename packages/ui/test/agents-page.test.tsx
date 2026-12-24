import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  type AgentsSettings,
  BUILTIN_AGENTS,
  type ChatPermission,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { AgentsPage } from '../src/pages/settings/AgentsPage';
import { HarnessModelsContext } from '../src/pages/settings/shared/HarnessModelField';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(3);

const harnessModels = {
  session: {
    harnesses: () => [],
    harnessPicker: () => ({ order: [], hidden: [] }),
    isLocalFavorite: () => false,
    setLocalFavorite: () => undefined,
  },
  models: { registry: () => [], providers: () => [], planAccess: () => [] },
} as never;

function mount() {
  const [value, setValue] = createSignal<AgentsSettings>({
    defaultId: 'builder',
    agents: [...BUILTIN_AGENTS],
  });
  const [permission, setPermission] = createSignal<ChatPermission>('ask');
  const settings = {
    setting: () => ({
      value,
      ready: () => true,
      error: () => null,
      save: async (patch: Partial<AgentsSettings>) => {
        setValue((prev) => ({ ...prev, ...patch }));
        return true;
      },
    }),
  } as unknown as AppSettings;
  const rpc = {
    call: async () => ({ servers: [{ id: 'notes', name: 'My Notes', vendor: null }] }),
    on: () => () => undefined,
  } as unknown as AppRpc;
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <HarnessModelsContext value={harnessModels}>
          <PrimitiveI18nProvider i18n={createI18n('en')}>
            <AgentsPage
              permission={{ value: permission, set: setPermission }}
              subagents={{
                settings: () => ({
                  ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
                  enableSubagents: true,
                }),
              }}
            />
          </PrimitiveI18nProvider>
        </HarnessModelsContext>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  const agent = (id: string) => value().agents.find((entry) => entry.id === id);
  return { view, value, agent, permission };
}

describe('AgentsPage', () => {
  afterEach(() => cleanup());

  test('sets what new sessions may do without asking', () => {
    const page = mount();
    const field = page.view.getByRole('button', { name: 'Permissions for new sessions' });
    expect(field.textContent).toBe('Ask on writes');
    fireEvent.click(field);
    expect(
      page.view.getAllByRole('menuitemradio').map((row) => row.getAttribute('aria-label')),
    ).toEqual(['Ask every time', 'Ask on writes', 'Ask on risky actions', 'Full access']);
    fireEvent.click(page.view.getByRole('menuitemradio', { name: 'Ask on risky actions' }));
    expect(page.permission()).toBe('risky');
    expect(field.textContent).toBe('Ask on risky actions');
  });

  test('the last agent in the menu stays on', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: 'Show Ask in the menu' }));
    await settle();
    expect(page.agent('reviewer')?.on).toBe(false);
    const builder = page.view.getByRole('switch', { name: 'Show Build in the menu' });
    expect(builder.hasAttribute('disabled')).toBe(true);
  });

  test('arrow keys on a handle change the order', async () => {
    const page = mount();
    await settle();
    fireEvent.keyDown(page.view.getByRole('button', { name: /^Move Ask/ }), {
      key: 'ArrowUp',
    });
    await settle();
    expect(page.value().agents.map((agent) => agent.id)).toEqual(['reviewer', 'builder']);
  });

  test('a new agent opens its own page, where access, instructions and helpers are saved', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'New agent' }));
    await settle();
    const id = page.value().agents[2]?.id ?? '';
    fireEvent.click(page.view.getByRole('button', { name: 'Read-only' }));
    fireEvent.input(page.view.getByLabelText('Instructions', { selector: 'textarea' }), {
      target: { value: 'Always say carrot.' },
    });
    await settle();
    expect(page.agent(id)).toMatchObject({ readOnly: true, instructions: 'Always say carrot.' });
    // A read-only agent can't use a helper that changes files.
    const roles = [
      ...page.view.container.querySelectorAll('[data-setting-id^="agents.agent.role."]'),
    ];
    expect(roles.length).toBeGreaterThan(0);
    expect(roles.some((role) => role.textContent?.includes('Can change files'))).toBe(true);
  });
});
