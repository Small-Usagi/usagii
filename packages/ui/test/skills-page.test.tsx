import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { SkillItem, SkillText } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { SkillsPage } from '../src/pages/settings/SkillsPage';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

const SKILL: SkillItem = {
  id: 'a'.repeat(24),
  key: 'code-review',
  name: 'code-review',
  description: 'Reviews a change.',
  scope: 'user',
  origins: ['claude', 'codex'],
};

const TEXT: SkillText = {
  id: SKILL.id,
  name: 'code-review',
  description: 'Reviews a change.',
  instructions: '# Code review\n\nRead the whole change first.',
  revision: 'b'.repeat(64),
  copies: 2,
};

function mount() {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const settingSaves: unknown[] = [];
  let text = { ...TEXT };
  let revision = 0;
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'skills.list') return { skills: [SKILL] };
      if (method === 'skills.read') return text;
      if (method === 'skills.save') {
        text = {
          ...text,
          name: String(params.name),
          description: String(params.description),
          instructions: String(params.instructions),
          revision: (++revision).toString(16).padStart(64, 'd'),
        };
        return text;
      }
      if (method === 'skills.openFolder') return {};
      throw new Error(`unexpected ${method}`);
    },
    on: () => () => {},
    onReconnect: () => () => {},
  } as unknown as AppRpc;
  const settings = {
    setting: () => ({
      value: () => ({ enabled: {}, projectEnabled: {} }),
      own: () => ({}),
      ready: () => true,
      error: () => null,
      save: async (patch: unknown) => {
        settingSaves.push(patch);
        return true;
      },
      reset: async () => true,
    }),
  } as unknown as AppSettings;
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={i18n}>
          <SkillsPage />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { view, calls, settingSaves };
}

describe('SkillsPage', () => {
  test('lists skills with where they came from, and switches one off', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('code-review');
    expect(page.view.container.textContent).toContain(
      'Reviews a change. From Claude Code and Codex.',
    );
    fireEvent.click(page.view.getByRole('switch', { name: 'Use code-review' }));
    await settle();
    expect(page.settingSaves).toEqual([{ enabled: { 'code-review': false } }]);
  });

  test('opens a skill, saves the edited text with Ctrl+S, and shows the copies note', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /code-review/ }));
    await settle();
    expect(page.calls.some((call) => call.method === 'skills.read')).toBe(true);
    const description = page.view.getByLabelText('Description') as HTMLTextAreaElement;
    expect(description.value).toBe('Reviews a change.');
    expect(page.view.container.textContent).toContain('All 2 copies are changed.');
    expect(page.view.queryByRole('button', { name: 'Save' })).toBeNull();

    fireEvent.input(description, { target: { value: 'Reviews a change for bugs and style.' } });
    await settle();
    expect(page.view.container.textContent).toContain('Not saved yet');
    const save = page.view.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.keyDown(description, { key: 's', ctrlKey: true });
    await settle();
    const saved = page.calls.find((call) => call.method === 'skills.save');
    expect(saved?.params).toEqual({
      id: SKILL.id,
      revision: TEXT.revision,
      name: 'code-review',
      description: 'Reviews a change for bugs and style.',
      instructions: TEXT.instructions,
    });
    // Saved: the actions close again and the list is read once more.
    expect(page.view.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(page.calls.filter((call) => call.method === 'skills.list').length).toBeGreaterThan(1);
  });

  test('refuses a bad name and opens the skills folder', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Open folder' }));
    await settle();
    expect(page.calls.some((call) => call.method === 'skills.openFolder')).toBe(true);

    fireEvent.click(page.view.getByRole('button', { name: /code-review/ }));
    await settle();
    fireEvent.input(page.view.getByLabelText('Name'), { target: { value: 'Bad Name' } });
    await settle();
    expect(page.view.container.textContent).toContain(
      'Use small letters, numbers and dashes, like code-review.',
    );
    expect((page.view.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
