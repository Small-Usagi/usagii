import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type AutoVerifyConfig,
  BUILTIN_AGENTS,
  DEFAULT_AUTO_VERIFY_CONFIG,
  DEFAULT_CONTEXT_SETTINGS,
  projectOverridesSchema,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import { AppCallError, type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import type { ContextSession } from '../src/lib/context-session';
import { createProjectSettings } from '../src/lib/project-settings';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { ProjectPage } from '../src/pages/settings/ProjectPage';
import { HarnessModelsContext } from '../src/pages/settings/shared/HarnessModelField';
import { parseEnvLines } from '../src/pages/settings/shared/VariableList';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(3);
const ONE = 'C:\\one';
const TWO = 'C:\\two';

const harnessModels = {
  session: {
    harnesses: () => [],
    harnessPicker: () => ({ order: [], hidden: [] }),
    isLocalFavorite: () => false,
    setLocalFavorite: () => undefined,
  },
  models: { registry: () => [], providers: () => [], planAccess: () => [] },
} as never;

const APP: Record<string, Record<string, unknown>> = {
  project: projectOverridesSchema.parse({}),
  browser: {
    screenSize: 'responsive',
    agentControl: true,
    agentPasswords: true,
    agentResize: true,
  },
  computer: { enabled: true },
  skills: { enabled: {}, projectEnabled: {} },
  plugins: { enabled: {}, projectEnabled: {} },
  notifications: { when: 'away' },
  mcp: { enabled: {}, projectEnabled: {} },
  agents: { defaultId: 'builder', agents: [...BUILTIN_AGENTS] },
};

function mount(
  options: {
    readonly projects?: boolean;
    readonly rulesFail?: boolean;
    readonly missing?: readonly string[];
    readonly own?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const [own, setOwn] = createSignal<Record<string, Record<string, unknown>>>(options.own ?? {});
  const settings = {
    setting: (key: string) => ({
      value: (project?: string) => ({
        ...APP[key],
        ...(project ? own()[`${key}@${project}`] : {}),
      }),
      own: (project: string) => own()[`${key}@${project}`] ?? {},
      ready: () => true,
      error: () => null,
      save: async (patch: Record<string, unknown>, project: string) => {
        const id = `${key}@${project}`;
        setOwn((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
        return true;
      },
      reset: async (what: { project: string; fields?: string[] }) => {
        const id = `${key}@${what.project}`;
        setOwn((prev) => ({
          ...prev,
          [id]: what.fields
            ? Object.fromEntries(
                Object.entries(prev[id] ?? {}).filter(([field]) => !what.fields?.includes(field)),
              )
            : {},
        }));
        return true;
      },
    }),
  } as unknown as AppSettings;

  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let names: string[] = ['API_URL'];
  const missingNow = () => (options.missing ?? []).filter((name) => !names.includes(name));
  const rpc = {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      switch (method) {
        case 'project.rules':
          return { text: null, revision: 'none' };
        case 'project.saveRules':
          if (options.rulesFail) throw new AppCallError('changed_on_disk', 'changed');
          return { text: params.text, revision: 'r2' };
        case 'project.env':
          return { names, missing: missingNow() };
        case 'project.setEnv':
          names = [...names.filter((name) => name !== params.from), params.name as string];
          return { names, missing: missingNow() };
        case 'project.removeEnv':
          names = names.filter((name) => name !== params.name);
          return { names, missing: missingNow() };
        case 'mcp.list':
          return {
            servers: [
              { id: 'notes', name: 'Notes', vendor: null, address: 'notes.exe', mainId: null },
              { id: 'linear', name: 'Linear', vendor: 'linear', address: '', mainId: null },
            ],
          };
        case 'skills.list':
          return { skills: [] };
        default:
          return { plugins: [] };
      }
    },
    on: () => () => undefined,
  } as unknown as AppRpc;

  const checks: { root: string; config: AutoVerifyConfig }[] = [];
  const context = {
    settings: () => DEFAULT_CONTEXT_SETTINGS,
    load: async () => undefined,
  } as unknown as ContextSession;
  const all = [
    { projectId: '1', name: 'One', rootPath: ONE },
    { projectId: '2', name: 'Two', rootPath: TWO },
  ];
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <HarnessModelsContext value={harnessModels}>
          <PrimitiveI18nProvider i18n={createI18n('en')}>
            <ProjectPage
              projects={() => (options.projects === false ? [] : all)}
              workspace={{} as WorkspaceSession}
              activeProjectId={() => '2'}
              appearance={() => ({ activeTurnSendMode: 'steer', visualResponses: true })}
              newSession={() => ({ model: null, permission: 'ask' })}
              homepage={() => 'https://example.com/'}
              context={context}
              subagents={{
                settings: () =>
                  ({ enableSubagents: true, maxConcurrency: 3, profiles: [] }) as never,
              }}
              checks={(root) =>
                createProjectSettings(root, {
                  getProjectSettings: async (rootPath) => ({
                    rootPath,
                    autoVerify: DEFAULT_AUTO_VERIFY_CONFIG,
                    isDefault: true,
                  }),
                  setProjectSettings: async (rootPath, autoVerify) => {
                    checks.push({ root: rootPath, config: autoVerify });
                    return { rootPath, autoVerify, isDefault: false };
                  },
                })
              }
            />
          </PrimitiveI18nProvider>
        </HarnessModelsContext>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  const row = (id: string) =>
    view.container.querySelector(`[data-setting-id="project.${id}"]`) as HTMLElement;
  return { view, own, calls, checks, row };
}

describe('ProjectPage', () => {
  afterEach(() => cleanup());

  test('says how to begin when there is no project', async () => {
    const page = mount({ projects: false });
    await settle();
    expect(page.view.container.textContent).toContain('A project can have its own model');
    fireEvent.click(page.view.getByRole('button', { name: 'Add project' }));
    await settle();
    expect(document.body.textContent).toContain('Import from local folder');
  });

  test('a row follows the app until changed here, names the app value and goes back to it', async () => {
    const page = mount();
    await settle();
    const label = 'Use the app setting: When agent is busy';
    expect(page.view.queryByRole('button', { name: label })).toBeNull();
    fireEvent.click(page.view.getByRole('button', { name: 'Queue' }));
    await settle();
    expect(page.own()[`project@${TWO}`]).toEqual({ sendMode: 'queue' });
    expect(page.row('sendMode').textContent).toContain('App: Steer');
    expect(page.row('reset').textContent).toContain('(1)');
    fireEvent.click(page.view.getByRole('button', { name: label }));
    await settle();
    expect(page.own()[`project@${TWO}`]).toEqual({});
    expect(page.row('reset').textContent).toContain('follows all your app settings');
  });

  test('following the app again keeps the icon and color of the project', async () => {
    const look = { color: 'violet', icon: 'rocket' };
    const page = mount({ own: { [`project@${TWO}`]: { ...look, sendMode: 'queue' } } });
    await settle();
    expect(page.row('reset').textContent).toContain('(1)');
    // Held down until it confirms.
    fireEvent.pointerDown(page.row('reset').querySelector('button') as Element, {
      button: 0,
      pointerId: 1,
    });
    await waitFor(() => expect(page.own()[`project@${TWO}`]).toEqual(look), { timeout: 3000 });
  });

  test('the model is one row that names the app model and goes back to it', async () => {
    const model = { harnessId: 'codex', modelId: 'gpt-5.6', effort: null };
    const page = mount({ own: { [`project@${TWO}`]: { model } } });
    await settle();
    expect(page.row('model').classList.contains('ura-pick-row')).toBe(true);
    expect(page.row('model').textContent).toContain('App: ');
    const reset = { name: /^Use the app setting: .*[Mm]odel/ };
    fireEvent.click(page.view.getByRole('button', reset));
    await settle();
    expect(page.own()[`project@${TWO}`]).toEqual({});
    expect(page.view.queryByRole('button', reset)).toBeNull();
  });

  test('switches and context choices are saved for this project only', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: 'Notifications' }));
    fireEvent.click(page.view.getByRole('switch', { name: 'Computer use' }));
    fireEvent.click(page.view.getByRole('switch', { name: 'Compact in the background' }));
    await settle();
    expect(page.own()).toEqual({
      [`project@${TWO}`]: { notifications: false, backgroundCompactionEnabled: false },
      [`computer@${TWO}`]: { enabled: false },
    });
  });

  test('agents and MCP servers can be switched for this project', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: 'Use Ask in Two' }));
    fireEvent.click(page.view.getByRole('switch', { name: 'Use Notes in Two' }));
    await settle();
    expect(page.own()[`project@${TWO}`]).toEqual({ agents: { reviewer: false } });
    expect(page.row('reset').textContent).toContain('(2)');
    // The last agent in the menu stays; a service nobody signed in to isn't listed.
    const last = page.view.getByRole('switch', { name: 'Use Build in Two' });
    expect(last.hasAttribute('disabled')).toBe(true);
    expect(page.view.queryByRole('switch', { name: 'Use Linear in Two' })).toBeNull();
  });

  test('AGENTS.md is created on Save, with the revision that was read', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Create' }));
    await settle();
    fireEvent.input(page.view.getByLabelText('AGENTS.md', { selector: 'textarea' }), {
      target: { value: '# Rules' },
    });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Preview' }));
    await settle();
    expect(page.view.getByRole('heading', { name: 'Rules' })).toBeTruthy();
    fireEvent.click(page.view.getByRole('button', { name: 'Save' }));
    await settle();
    expect(page.calls).toContainEqual({
      method: 'project.saveRules',
      params: { project: TWO, text: '# Rules', revision: 'none' },
    });
  });

  test('a file that changed on disk is not overwritten and keeps what was typed', async () => {
    const page = mount({ rulesFail: true });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Create' }));
    await settle();
    const editor = page.view.getByLabelText('AGENTS.md', {
      selector: 'textarea',
    }) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: '# Mine' } });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Save' }));
    await settle();
    expect(page.row('rules').textContent).toContain('The file changed');
    expect(editor.value).toBe('# Mine');
  });

  test('a variable is saved when its row is left, and a saved one never shows its value', async () => {
    const page = mount();
    await settle();
    expect((page.view.getByLabelText('Value of API_URL') as HTMLInputElement).value).toBe('');
    fireEvent.click(page.view.getByRole('button', { name: 'Add' }));
    await settle();
    const names = page.view.getAllByLabelText('Name') as HTMLInputElement[];
    const name = names.at(-1) as HTMLInputElement;
    fireEvent.input(name, { target: { value: 'PATH' } });
    fireEvent.input(page.view.getByLabelText('Value of PATH'), { target: { value: 'x' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await settle();
    expect(page.view.getByRole('alert').textContent).toContain('Usagii sets this one itself');
    fireEvent.input(name, { target: { value: 'STAGE' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await settle();
    expect(page.calls).toContainEqual({
      method: 'project.setEnv',
      params: { project: TWO, name: 'STAGE', value: 'x' },
    });
    expect((page.view.getByLabelText('Value of STAGE') as HTMLInputElement).value).toBe('');
  });

  test('a variable only another profile has asks for its value, and leaves the row alone until then', async () => {
    const page = mount({ missing: ['TOKEN'] });
    await settle();
    const value = page.view.getByLabelText('Value of TOKEN') as HTMLInputElement;
    expect(value.placeholder).toBe('Set in another profile. Enter a value');
    fireEvent.keyDown(value, { key: 'Enter' });
    await settle();
    expect(page.view.queryByRole('alert')).toBeNull();
    expect(page.calls.some((call) => call.method === 'project.setEnv')).toBe(false);
    fireEvent.input(value, { target: { value: 'x' } });
    fireEvent.keyDown(value, { key: 'Enter' });
    await settle();
    expect(page.calls).toContainEqual({
      method: 'project.setEnv',
      params: { project: TWO, name: 'TOKEN', value: 'x' },
    });
    expect((page.view.getByLabelText('Value of TOKEN') as HTMLInputElement).placeholder).toBe(
      'Saved. Type to replace',
    );
  });

  test('checks need a command first and are saved for the shown project', async () => {
    const page = mount();
    await settle();
    const toggle = () =>
      page.view.getByRole('switch', { name: 'Check after edits' }) as HTMLButtonElement;
    expect(toggle().disabled).toBe(true);
    const field = page.view.getByLabelText('Check command') as HTMLInputElement;
    fireEvent.input(field, { target: { value: 'bun test' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.focusOut(field);
    await settle();
    fireEvent.click(toggle());
    await settle();
    expect(page.checks.at(-1)).toEqual({
      root: TWO,
      config: { ...DEFAULT_AUTO_VERIFY_CONFIG, command: 'bun test', enabled: true },
    });
  });

  test('reads .env lines and skips comments', () => {
    expect(parseEnvLines('# note\nA=1\nexport B="two words"\n\nnot a line\nC=')).toEqual([
      { name: 'A', value: '1' },
      { name: 'B', value: 'two words' },
      { name: 'C', value: '' },
    ]);
  });
});
