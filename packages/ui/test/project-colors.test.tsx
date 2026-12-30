import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  type ProjectOverrides,
  projectOverridesSchema,
  SUBAGENT_COLOR_IDS,
  type SubagentColorId,
} from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import {
  createProjectColors,
  type ProjectColors,
  pickProjectColor,
} from '../src/lib/project-colors';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { ContextMenu, ContextMenuItem, ContextMenuSwatches } from '../src/primitives/overlay';

afterEach(cleanup);

const project = (id: string) => ({ projectId: id, rootPath: `C:\\${id}` });

function setup(saved: Record<string, SubagentColorId>, works = true) {
  const [stored, setStored] = createSyncedSignal(saved);
  const [ready, setReady] = createSyncedSignal(false);
  const [projects, setProjects] = createSyncedSignal([project('a'), project('b')]);
  const saves: string[] = [];
  let colors: ProjectColors | undefined;
  render(() => {
    colors = createProjectColors(
      projects,
      {
        ready,
        value: (root) => projectOverridesSchema.parse({ color: stored()[root ?? ''] ?? null }),
        save: async (patch: Partial<ProjectOverrides>, root) => {
          saves.push(root ?? '');
          if (works && patch.color) setStored({ ...stored(), [root ?? '']: patch.color });
          return works;
        },
      },
      () => 0,
    );
    return null;
  });
  flush();
  return { colors: colors as ProjectColors, saves, setReady, setProjects };
}

describe('project colors', () => {
  test('a random color comes from those the fewest projects have', () => {
    const [first, ...rest] = SUBAGENT_COLOR_IDS;
    expect(pickProjectColor(rest)).toBe(first);
    expect(pickProjectColor([], () => 0)).toBe(first);
    expect(pickProjectColor([], () => 0.999)).toBe(rest.at(-1) as SubagentColorId);
  });

  test('projects without a color get one once the settings are loaded, also when added later', () => {
    const view = setup({ 'C:\\a': 'honey' });
    expect(view.saves).toEqual([]);
    view.setReady(true);
    flush();
    expect(view.saves).toEqual(['C:\\b']);
    expect(view.colors.of('a')).toBe('honey');
    expect(view.colors.of('b')).toBe('sky');

    view.setProjects([project('a'), project('b'), project('c')]);
    flush();
    expect(view.saves).toEqual(['C:\\b', 'C:\\c']);
    expect(new Set(['a', 'b', 'c'].map(view.colors.of)).size).toBe(3);

    view.colors.set('a', 'rose');
    expect(view.colors.of('a')).toBe('rose');
  });

  test('a save that fails is not tried again and again', () => {
    const view = setup({}, false);
    view.setReady(true);
    flush();
    view.setProjects([project('b'), project('a')]);
    flush();
    expect(view.saves).toEqual(['C:\\a', 'C:\\b']);
    expect(view.colors.of('a')).toBeNull();
  });
});

test('ContextMenuSwatches is one stop for the up and down keys; left and right move inside it', () => {
  const [value, setValue] = createSignal('two');
  const view = render(() => (
    <ContextMenu open onClose={() => {}} ariaLabel="Menu">
      <ContextMenuItem onSelect={() => {}}>Before</ContextMenuItem>
      <ContextMenuSwatches
        heading="Color"
        options={['one', 'two', 'three'].map((id) => ({ id, label: id }))}
        value={value()}
        onSelect={setValue}
      />
      <ContextMenuItem onSelect={() => {}}>After</ContextMenuItem>
    </ContextMenu>
  ));
  flush();
  const swatch = (name: string) => view.getByRole('menuitemradio', { name });
  view.getByRole('menuitem', { name: 'Before' }).focus();
  const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
  press('ArrowDown');
  expect(document.activeElement).toBe(swatch('two'));
  press('ArrowRight');
  expect(document.activeElement).toBe(swatch('three'));
  fireEvent.click(swatch('three'));
  expect(swatch('three').getAttribute('aria-checked')).toBe('true');
  expect(swatch('two').getAttribute('aria-checked')).toBe('false');
  press('ArrowDown');
  expect(document.activeElement).toBe(view.getByRole('menuitem', { name: 'After' }));
  press('ArrowUp');
  expect(document.activeElement).toBe(swatch('three'));
});
