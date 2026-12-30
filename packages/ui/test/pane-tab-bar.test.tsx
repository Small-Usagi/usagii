import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { PaneTabBar, type PaneTabItem } from '../src/primitives/tabs/PaneTabBar';

afterEach(cleanup);

test('shares the icon slot with a tabbable named close action and leaves pinned icons alone', () => {
  const closed: string[] = [];
  const { getByRole, getByTestId, queryByRole } = render(() => (
    <PaneTabBar
      ariaLabel="Pane tabs"
      tabs={[
        { id: 'log', kind: 'log', label: 'Log', icon: () => <span data-testid="log-icon" /> },
        { id: 'other', kind: 'log', label: 'Other' },
        {
          id: 'pinned',
          kind: 'pinned',
          label: 'Pinned',
          icon: () => <span />,
          closable: false,
        },
      ]}
      activeTabId="log"
      spawnEntries={[]}
      onSelectTab={() => {}}
      onCloseTab={(id) => closed.push(id)}
      onSpawn={() => {}}
    />
  ));
  const logTab = getByRole('tab', { name: 'Log' });
  const close = getByRole<HTMLButtonElement>('button', { name: 'Close Log' });
  expect(close.tabIndex).toBe(0);
  expect(close.matches('.ura-tab-close')).toBe(true);
  expect(logTab.firstElementChild).toBe(getByTestId('log-icon').closest('.ura-tab-icon-slot'));
  expect(close.parentElement).toBe(logTab.parentElement);
  expect(getByRole('tab', { name: 'Pinned' }).querySelector('.ura-tab-icon-slot')).not.toBeNull();
  expect(queryByRole('button', { name: 'Close Pinned' })).toBeNull();

  const middleClick = () =>
    new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
  fireEvent(getByRole('tab', { name: 'Pinned' }), middleClick());
  fireEvent(getByRole('tab', { name: 'Other' }), middleClick());
  fireEvent(close, middleClick());
  expect(closed).toEqual(['other', 'log']);
});

test('re-creating tab items (same ids) keeps tab DOM nodes, so switching tabs never replays the enter animation', () => {
  // Hosts (PaneContainer, AppShell) rebuild tab item objects on every pane update, e.g. on tab select.
  const makeTabs = (): PaneTabItem[] => [
    { id: 'a', kind: 'chat', label: 'Side chat' },
    { id: 'b', kind: 'chat', label: 'Side chat 2' },
    { id: 'c', kind: 'browser', label: 'Browser' },
  ];
  const [tabs, setTabs] = createSignal(makeTabs());
  const [active, setActive] = createSignal('a');
  const { container } = render(() => (
    <PaneTabBar
      ariaLabel="Pane tabs"
      tabs={tabs()}
      activeTabId={active()}
      spawnEntries={[]}
      onSelectTab={(id) => {
        setActive(id);
        setTabs(makeTabs());
      }}
      onCloseTab={() => {}}
      onSpawn={() => {}}
    />
  ));
  const nodeOf = (id: string) => container.querySelector(`[data-pane-tab="${id}"]`);
  const before = ['a', 'b', 'c'].map(nodeOf);
  expect(before.every(Boolean)).toBe(true);

  fireEvent.click(container.querySelector('[data-pane-tab="c"] [role="tab"]') as HTMLElement);
  flush();
  expect(['a', 'b', 'c'].map(nodeOf)).toEqual(before);
  expect(nodeOf('c')?.getAttribute('data-active')).toBe('true');
  expect(nodeOf('a')?.getAttribute('data-active')).toBe('false');

  // A renamed tab keeps its node and picks up the new label.
  setTabs(makeTabs().map((tab) => (tab.id === 'c' ? { ...tab, label: 'DuckDuckGo' } : tab)));
  flush();
  expect(nodeOf('c')).toBe(before[2] ?? null);
  expect(nodeOf('c')?.textContent).toContain('DuckDuckGo');

  // A genuinely new tab still gets a fresh node.
  setTabs([...makeTabs(), { id: 'd', kind: 'chat', label: 'New' }]);
  flush();
  expect(nodeOf('d')).not.toBeNull();
  expect(nodeOf('a')).toBe(before[0] ?? null);
});

test('a tab that becomes another kind of pane takes its icon as well', () => {
  const newTab = () => <span data-testid="new-tab-icon" />;
  const context = () => <span data-testid="context-icon" />;
  const [tab, setTab] = createSignal<PaneTabItem>({
    id: 'a',
    kind: 'new-tab',
    label: 'New Tab',
    icon: newTab,
  });
  const { getByTestId, queryByTestId } = render(() => (
    <PaneTabBar
      ariaLabel="Pane tabs"
      tabs={[tab()]}
      activeTabId="a"
      spawnEntries={[]}
      onSelectTab={() => {}}
      onCloseTab={() => {}}
      onSpawn={() => {}}
    />
  ));
  getByTestId('new-tab-icon');
  setTab({ id: 'a', kind: 'context', label: 'Context Items', icon: context });
  flush();
  const icon = getByTestId('context-icon');
  expect(queryByTestId('new-tab-icon')).toBeNull();
  // Hosts rebuild their tab items on every update; the icon stays the same element.
  setTab({ id: 'a', kind: 'context', label: 'Context Items', icon: context });
  flush();
  expect(getByTestId('context-icon')).toBe(icon);
});
