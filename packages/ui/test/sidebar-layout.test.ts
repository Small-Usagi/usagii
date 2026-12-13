import { describe, expect, test } from 'bun:test';
import {
  addGroup,
  EMPTY_LAYOUT,
  groupOfProject,
  moveGroup,
  moveProject,
  normalizeSidebarLayout,
  readSidebarLayout,
  removeGroup,
  renameGroup,
  SIDEBAR_LAYOUT_KEY,
  type SidebarLayout,
  savedTopLevelIndex,
} from '../src/components/chat/sidebar/sidebar-layout';

const ids = ['a', 'b', 'c', 'd'];
const fit = (layout: SidebarLayout) => normalizeSidebarLayout(layout, ids);
const top = (layout: SidebarLayout) => layout.order.map((entry) => `${entry.kind}:${entry.id}`);

describe('sidebar layout', () => {
  test('new projects join the end; gone and repeated projects drop out', () => {
    const stored: SidebarLayout = {
      groups: [{ id: 'g', name: 'Work', projectIds: ['b', 'gone', 'b'] }],
      order: [
        { kind: 'project', id: 'c' },
        { kind: 'project', id: 'b' },
        { kind: 'group', id: 'g' },
        { kind: 'group', id: 'missing' },
      ],
    };
    const layout = fit(stored);
    expect(layout.groups[0]?.projectIds).toEqual(['b']);
    expect(top(layout)).toEqual(['project:c', 'group:g', 'project:a', 'project:d']);
  });

  test('a group that lost its place in the order still shows', () => {
    const layout = fit({ groups: [{ id: 'g', name: 'Work', projectIds: [] }], order: [] });
    expect(top(layout)).toEqual(['group:g', 'project:a', 'project:b', 'project:c', 'project:d']);
  });

  test('moves a project into a group, within it, and back out', () => {
    let layout = addGroup(fit(EMPTY_LAYOUT), 'g', 'Work');
    layout = moveProject(layout, 'c', { groupId: 'g', index: 0 });
    layout = moveProject(layout, 'a', { groupId: 'g', index: 1 });
    expect(layout.groups[0]?.projectIds).toEqual(['c', 'a']);
    expect(groupOfProject(layout, 'a')).toBe('g');
    // Dropping "after the second" moves c behind a (index counts the list before the move).
    layout = moveProject(layout, 'c', { groupId: 'g', index: 2 });
    expect(layout.groups[0]?.projectIds).toEqual(['a', 'c']);
    layout = moveProject(layout, 'a', { groupId: null, index: 1 });
    expect(top(layout)).toEqual(['group:g', 'project:a', 'project:b', 'project:d']);
    expect(groupOfProject(layout, 'a')).toBeNull();
  });

  test('reorders at the top level with before-the-move indexes', () => {
    let layout = fit(EMPTY_LAYOUT);
    layout = moveProject(layout, 'a', { groupId: null, index: 3 });
    expect(top(layout)).toEqual(['project:b', 'project:c', 'project:a', 'project:d']);
    layout = moveProject(layout, 'd', { groupId: null, index: 0 });
    expect(top(layout)).toEqual(['project:d', 'project:b', 'project:c', 'project:a']);
  });

  test('a move into a group that does not exist changes nothing', () => {
    const layout = fit(EMPTY_LAYOUT);
    expect(moveProject(layout, 'a', { groupId: 'nope', index: 0 })).toBe(layout);
  });

  test('moves, renames and removes groups', () => {
    let layout = addGroup(addGroup(fit(EMPTY_LAYOUT), 'g1', 'One'), 'g2', 'Two');
    expect(top(layout).slice(0, 2)).toEqual(['group:g2', 'group:g1']);
    layout = moveGroup(layout, 'g2', 3);
    expect(top(layout).slice(0, 3)).toEqual(['group:g1', 'project:a', 'group:g2']);
    expect(renameGroup(layout, 'g1', '   ')).toBe(layout);
    layout = renameGroup(layout, 'g1', '  Clients ');
    expect(layout.groups.find((group) => group.id === 'g1')?.name).toBe('Clients');
    layout = moveProject(layout, 'b', { groupId: 'g2', index: 0 });
    layout = moveProject(layout, 'c', { groupId: 'g2', index: 1 });
    layout = removeGroup(layout, 'g2');
    // The group's projects stay, in its place.
    expect(top(layout)).toEqual(['group:g1', 'project:a', 'project:b', 'project:c', 'project:d']);
  });

  test('reads only well-formed stored layouts', () => {
    const store = (value: string) => ({
      getItem: (key: string) => (key === SIDEBAR_LAYOUT_KEY ? value : null),
    });
    expect(readSidebarLayout(store('not json'))).toEqual(EMPTY_LAYOUT);
    const layout = readSidebarLayout(
      store(
        JSON.stringify({
          groups: [{ id: 'g', name: 'Work', projectIds: ['a'] }, { id: 7 }],
          order: [
            { kind: 'group', id: 'g' },
            { kind: 'other', id: 'x' },
          ],
        }),
      ),
    );
    expect(layout.groups.map((group) => group.id)).toEqual(['g']);
    expect(top(layout)).toEqual(['group:g']);
  });
});

test('a drop index over the shown entries maps onto the saved order', () => {
  const layout: SidebarLayout = {
    groups: [
      { id: 'a', name: 'A', projectIds: [] },
      { id: 'b', name: 'B', projectIds: [] },
    ],
    order: [
      { kind: 'project', id: 'p' },
      { kind: 'group', id: 'a' },
      { kind: 'group', id: 'b' },
    ],
  };
  const groupsOnly = (entry: { kind: string }): boolean => entry.kind === 'group';
  // The pane shows [A, B]; dropping A after B is shown index 2.
  const to = savedTopLevelIndex(layout, 2, groupsOnly);
  expect(moveGroup(layout, 'a', to).order.map((entry) => entry.id)).toEqual(['p', 'b', 'a']);
  expect(savedTopLevelIndex(layout, 0, groupsOnly)).toBe(1);
});
