import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { McpServer } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import { AppCallError, type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { IntegrationsPage } from '../src/pages/settings/IntegrationsPage';
import { McpPage } from '../src/pages/settings/McpPage';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(3);

const notes: McpServer = {
  id: 's-notes',
  name: 'Notes',
  vendor: null,
  address: 'npx notes-mcp',
  runsIn: 'windows',
  transport: 'auto',
  folder: '',
  variables: ['NOTES_KEY'],
  approval: 'inherit',
  tools: [
    { name: 'read', description: 'Read a note', changes: false },
    { name: 'write', description: 'Write a note', changes: true },
  ],
  toolsOff: [],
  signIn: false,
  mainId: null,
  state: 'ready',
  error: null,
  accounts: [],
};
const linear: McpServer = {
  ...notes,
  id: 'linear',
  name: 'Linear',
  vendor: 'linear',
  address: 'https://mcp.linear.app/mcp',
  variables: [],
  approval: 'ask',
  signIn: true,
  mainId: 'a-1',
  accounts: [
    { id: 'a-1', login: 'usagi@example.com', source: 'browser', host: null, state: 'ready' },
  ],
};

function mount(
  Page: typeof McpPage,
  servers: McpServer[],
  answer: (method: string, params: never) => unknown = () => undefined,
) {
  let list = servers;
  const [enabled, setEnabled] = createSignal<Record<string, boolean>>({});
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const listeners: (() => void)[] = [];
  const rpc = {
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === 'mcp.list') return { servers: list };
      calls.push({ method, params });
      const reply = answer(method, params as never);
      if (reply instanceof Error) throw reply;
      return reply ?? {};
    },
    on: (_topic: string, listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    onReconnect: () => () => undefined,
  } as unknown as AppRpc;
  const settings = {
    setting: () => ({
      value: () => ({ enabled: enabled(), projectEnabled: {} }),
      save: async (patch: { enabled: Record<string, boolean> }) => {
        setEnabled(patch.enabled);
        return true;
      },
    }),
  } as unknown as AppSettings;
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <Page openLink={(url) => opened.push(url)} />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return {
    view,
    calls,
    opened,
    enabled,
    show: async (next: McpServer[]) => {
      list = next;
      for (const listener of listeners) listener();
      await settle();
    },
  };
}

const button = (name: string | RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((entry) => {
    const label = (entry.getAttribute('aria-label') ?? entry.textContent ?? '').trim();
    return typeof name === 'string' ? label === name : name.test(label);
  });
  if (!found) throw new Error(`no button ${name}`);
  return found as HTMLButtonElement;
};
const field = (id: string): HTMLInputElement =>
  document.querySelector(`[data-setting-id="${id}"] input`) as HTMLInputElement;
const row = (id: string): string =>
  document.querySelector(`[data-setting-id="${id}"]`)?.textContent ?? '';
const typeIn = (input: HTMLElement, value: string): void => {
  fireEvent.input(input, { target: { value } });
};

afterEach(cleanup);

describe('MCP servers page', () => {
  test('starts empty, refuses an empty form, and adds what was typed', async () => {
    const { view, calls } = mount(McpPage, [], (method) =>
      method === 'mcp.add' ? { id: 's-new' } : undefined,
    );
    await settle();
    expect(view.container.textContent).toContain('No servers yet.');
    fireEvent.click(button('Add server'));
    await settle();
    fireEvent.click(button('Add server'));
    await settle();
    expect(view.container.textContent).toContain('Enter a command or a web address.');
    expect(calls).toEqual([]);

    typeIn(field('mcp.new.name'), 'Team notes');
    typeIn(field('mcp.new.address'), 'https://notes.test/mcp');
    await settle();
    // Where it runs only means something for a command.
    expect(document.querySelector('[data-setting-id="mcp.runsIn"]')).toBeNull();
    fireEvent.click(button('Add server'));
    await settle();
    expect(calls).toEqual([
      {
        method: 'mcp.add',
        params: {
          name: 'Team notes',
          address: 'https://notes.test/mcp',
          runsIn: 'windows',
          variables: [],
        },
      },
    ]);
  });

  test('a server shows how it does, and its switches and tools are saved', async () => {
    const { view, calls, enabled, show } = mount(McpPage, [notes, linear]);
    await settle();
    expect(view.container.textContent).toContain('2 tools');
    // Integrations have their own page.
    expect(view.container.textContent).not.toContain('Linear');
    fireEvent.click(document.querySelector('[role="switch"]') as HTMLElement);
    await settle();
    expect(enabled()).toEqual({ 's-notes': false });
    expect(view.container.textContent).toContain('Off');
    fireEvent.click(document.querySelector('[role="switch"]') as HTMLElement);

    fireEvent.click(button('Notes'));
    await settle();
    const write = [...document.querySelectorAll('[role="switch"]')].find(
      (entry) => entry.getAttribute('aria-label') === 'Write a note',
    ) as HTMLElement;
    fireEvent.click(write);
    await settle();
    expect(calls.at(-1)).toEqual({
      method: 'mcp.edit',
      params: { id: 's-notes', toolsOff: ['write'] },
    });
    expect(row('mcp.server.status')).toContain('1 of 2 tools');

    await show([
      { ...notes, state: 'error', error: { code: 'stopped', detail: 'no database at •••' } },
    ]);
    expect(row('mcp.server.status')).toContain("Doesn't start");
    expect(row('mcp.server.status')).toContain('no database at •••');
    fireEvent.click(button('Try Notes again'));
    await settle();
    expect(calls.at(-1)).toEqual({ method: 'mcp.connect', params: { id: 's-notes' } });
  });

  test('a pasted config and servers of other tools can be copied, ones you have can not', async () => {
    const { calls, view } = mount(McpPage, [notes], (method) =>
      method === 'mcp.found'
        ? {
            groups: [
              {
                from: 'Codex',
                servers: [
                  { name: 'notes', address: 'npx other', variables: [] },
                  { name: 'play', address: 'npx play', variables: ['TOKEN'] },
                ],
              },
            ],
          }
        : undefined,
    );
    await settle();
    fireEvent.click(button('Import'));
    await settle();
    expect(view.container.textContent).toContain('You already have this one.');
    expect(view.container.textContent).toContain('With TOKEN');
    fireEvent.click(document.querySelector('[aria-label="Import play"]') as HTMLElement);
    typeIn(
      document.querySelector('textarea') as HTMLElement,
      '{"mcpServers":{"docs":{"url":"https://docs.test","headers":{"X-Key":"k"}}}}',
    );
    await settle();
    fireEvent.click(button('Import 2'));
    await settle();
    expect(calls.slice(1)).toEqual([
      {
        method: 'mcp.add',
        params: {
          name: 'docs',
          address: 'https://docs.test',
          runsIn: 'windows',
          variables: [{ name: 'X-Key', value: 'k' }],
        },
      },
      { method: 'mcp.import', params: { servers: [{ from: 'Codex', name: 'play' }] } },
    ]);
  });
});

describe('Integrations page', () => {
  test('connecting opens the sign-in page, and the card moves once it is done', async () => {
    const { view, calls, opened, show } = mount(IntegrationsPage, [], (method) =>
      method === 'integrations.connect'
        ? { id: 'linear', url: 'https://linear.app/oauth' }
        : undefined,
    );
    await settle();
    expect(view.container.textContent).not.toContain('Connected');
    fireEvent.click(button('Connect Linear'));
    await settle();
    expect(calls).toEqual([{ method: 'integrations.connect', params: { vendor: 'linear' } }]);
    expect(opened).toEqual(['https://linear.app/oauth']);

    const [account] = linear.accounts;
    if (!account) throw new Error('no account');
    await show([
      {
        ...linear,
        state: 'signing_in',
        accounts: [{ ...account, login: null, state: 'signing_in' }],
      },
    ]);
    expect(view.container.textContent).not.toContain('Connected');
    fireEvent.click(button('Cancel signing in to Linear'));
    expect(calls.at(-1)).toEqual({ method: 'mcp.signOut', params: { id: 'linear' } });

    await show([linear]);
    expect(view.container.textContent).toContain('Connected');
    expect(view.container.textContent).toContain('usagi@example.com');
  });

  test('a refusal is explained, and read only keeps tools that change things off', async () => {
    const { view, calls, show } = mount(IntegrationsPage, [], (method) =>
      method === 'integrations.connect' ? new AppCallError('cli_missing', '') : undefined,
    );
    await settle();
    fireEvent.click(button('Connect GitHub'));
    await settle();
    expect(view.container.textContent).toContain('cli.github.com');

    await show([{ ...linear, approval: 'read' }]);
    fireEvent.click(button(/^Linear/));
    await settle();
    const write = [...document.querySelectorAll('[role="switch"]')].find(
      (entry) => entry.getAttribute('aria-label') === 'Write a note',
    );
    expect(write?.getAttribute('aria-checked')).toBe('false');
    expect(write?.hasAttribute('disabled') || write?.getAttribute('aria-disabled') === 'true').toBe(
      true,
    );
    fireEvent.click(button('Sign out usagi@example.com'));
    await settle();
    expect(calls.at(-1)).toEqual({
      method: 'mcp.signOut',
      params: { id: 'linear', account: 'a-1' },
    });
  });
});
