import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { type ProjectOverrides, projectOverridesSchema, SUBAGENT_COLOR_IDS } from '@usagii/shared';
import { flush } from 'solid-js';
import { ProjectMark } from '../src/components/chat/ProjectMark';
import { createI18n } from '../src/i18n/catalog';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { createProjectColoring, pickProjectColor, resetProject } from '../src/lib/project-look';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { ProjectLook } from '../src/pages/settings/project/ProjectLook';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(cleanup);

type Saved = Record<string, Partial<ProjectOverrides>>;

function fakeSetting(initial: Saved, works = true) {
  const [stored, setStored] = createSyncedSignal(initial);
  const [ready, setReady] = createSyncedSignal(false);
  const saves: string[] = [];
  const setting = {
    ready,
    value: (root?: string | null) => projectOverridesSchema.parse(stored()[root ?? ''] ?? {}),
    save: async (patch: Partial<ProjectOverrides>, root?: string | null) => {
      saves.push(root ?? '');
      if (works) setStored({ ...stored(), [root ?? '']: { ...stored()[root ?? ''], ...patch } });
      return works;
    },
  };
  const colorOf = (root: string) => setting.value(root).color;
  return { setting, stored, setReady, saves, colorOf };
}

function coloring(initial: Saved, works = true) {
  const fake = fakeSetting(initial, works);
  const [projects, setProjects] = createSyncedSignal([{ rootPath: 'a' }, { rootPath: 'b' }]);
  render(() => {
    createProjectColoring(projects, fake.setting, () => 0);
    return null;
  });
  flush();
  return { ...fake, setProjects };
}

describe('project colors', () => {
  test('a random color comes from those the fewest projects have', () => {
    const [first, ...rest] = SUBAGENT_COLOR_IDS;
    expect(pickProjectColor(rest)).toBe(first);
    expect(pickProjectColor([], () => 0)).toBe(first);
    expect(pickProjectColor([], () => 0.999)).toBe('slate');
  });

  test('projects without a color get one once the settings are loaded, also when added later', () => {
    const view = coloring({ a: { color: 'honey' } });
    expect(view.saves).toEqual([]);
    view.setReady(true);
    flush();
    expect(view.saves).toEqual(['b']);
    view.setProjects([{ rootPath: 'a' }, { rootPath: 'b' }, { rootPath: 'c' }]);
    flush();
    expect(view.saves).toEqual(['b', 'c']);
    expect(['a', 'b', 'c'].map(view.colorOf)).toEqual(['honey', 'sky', 'emerald']);
  });

  test('a save that fails is not tried again and again', () => {
    const view = coloring({}, false);
    view.setReady(true);
    flush();
    view.setProjects([{ rootPath: 'b' }, { rootPath: 'a' }]);
    flush();
    expect(view.saves).toEqual(['a', 'b']);
  });

  test('a project that follows the app again keeps its icon and color', () => {
    let fields: readonly string[] = [];
    const reset = async (options?: { readonly fields?: readonly string[] }) => {
      fields = options?.fields ?? [];
      return true;
    };
    resetProject('a', { reset }, []);
    expect(fields).toContain('permission');
    expect(fields).not.toContain('color');
    expect(fields).not.toContain('icon');
  });
});

test('the icon and color picked on the settings page show on the project everywhere', async () => {
  const fake = fakeSetting({ a: { color: 'sky' } });
  fake.setReady(true);
  const view = render(() => (
    <AppSettingsContext value={{ setting: () => fake.setting } as unknown as AppSettings}>
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <div data-testid="elsewhere">
          <ProjectMark root="a" class="w-4 h-4" />
        </div>
        <ProjectLook root="a" />
      </PrimitiveI18nProvider>
    </AppSettingsContext>
  ));
  flush();
  const mark = () => view.getByTestId('elsewhere').firstElementChild as HTMLElement;
  expect([mark().dataset.projectIcon, mark().dataset.roleColor]).toEqual(['folder', 'sky']);
  fireEvent.click(view.getByRole('button', { name: 'Icon and color' }));
  fireEvent.click(await view.findByRole('button', { name: 'Rocket' }));
  fireEvent.click(view.getByRole('button', { name: 'Violet' }));
  flush();
  expect(fake.stored().a).toEqual({ color: 'violet', icon: 'rocket' });
  expect([mark().dataset.projectIcon, mark().dataset.roleColor]).toEqual(['rocket', 'violet']);
});

test('without settings a project shows a plain folder', () => {
  const view = render(() => <ProjectMark root="a" class="w-4 h-4" />);
  const mark = view.container.firstElementChild as HTMLElement;
  expect(mark.dataset.projectIcon).toBe('folder');
  expect(mark.dataset.roleColor).toBeUndefined();
});
