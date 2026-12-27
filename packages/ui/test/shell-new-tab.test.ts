import { describe, expect, test } from 'bun:test';
import { createSignal, flush } from 'solid-js';
import { type ReplaceNewTabDeps, replaceNewTab } from '../src/components/shell/shellNewTab';
import { parseLauncherUrl } from '../src/lib/workspace-panes';
import type { PaneTabState, RightPaneColumnState, RightPaneTabState } from '../src/primitives';

function setup(tabs: readonly RightPaneTabState[], main: readonly PaneTabState[] = []) {
  const log: string[] = [];
  const [mainTabs, setMainTabs] = createSignal<readonly PaneTabState[]>(main);
  const [, setMainActiveTabId] = createSignal('');
  const [extras, setPrimaryExtraTabs] = createSignal<readonly RightPaneTabState[]>(tabs.slice(1));
  const [, setPrimaryActiveTabId] = createSignal('');
  const [, setExtraRightPane] = createSignal<RightPaneColumnState | null>(null);
  const [, setActivePaneId] = createSignal('');
  const deps: ReplaceNewTabDeps = {
    rightPanes: () => [{ id: 'primary', activeTabId: null, tabs: [...tabs] }],
    isPrimaryPane: (id) => id === 'primary',
    primaryRootTabId: () => tabs[0]?.id ?? '',
    mainTabs,
    openSplit: (panel) => log.push(`split:${panel}`),
    setMainTabs,
    setMainActiveTabId,
    setPrimaryExtraTabs,
    setPrimaryActiveTabId,
    setExtraRightPane,
    setActivePaneId,
    closeMainTab: (id) => log.push(`closeMain:${id}`),
    closeRightTab: (_pane, id) => log.push(`close:${id}`),
    selectRightTab: (_pane, id) => log.push(`select:${id}`),
    openBrowserTab: (_pane, url) => log.push(`browser:${url ?? ''}`),
  };
  return { deps, log, extras };
}

describe('replaceNewTab', () => {
  test('selects the existing tab of a single-instance view instead of duplicating it', () => {
    const right = setup([
      { id: 'a', kind: 'git' },
      { id: 'b', kind: 'new-tab' },
    ]);
    replaceNewTab(right.deps, 'primary', 'b', 'git', { singleInstance: true });
    expect(right.log).toEqual(['close:b', 'select:a']);

    const main = setup(
      [],
      [
        { id: 'm1', kind: 'git' },
        { id: 'm2', kind: 'new-tab' },
      ],
    );
    replaceNewTab(main.deps, 'main', 'm2', 'git', { singleInstance: true });
    expect(main.log).toEqual(['closeMain:m2']);
  });

  test('opens a URL inside the pane’s existing browser tab', () => {
    const { deps, log } = setup([
      { id: 'a', kind: 'preview' },
      { id: 'b', kind: 'new-tab' },
    ]);
    replaceNewTab(deps, 'primary', 'b', 'preview', { url: 'http://localhost:1' });
    expect(log).toEqual(['close:b', 'browser:http://localhost:1', 'select:a']);
  });

  test('opens the URL before the pane turns into Browser, so no homepage tab joins it', () => {
    const { deps, log } = setup([{ id: 'a', kind: 'new-tab' }]);
    replaceNewTab(deps, 'primary', 'a', 'preview', { url: 'http://localhost:1' });
    expect(log).toEqual(['browser:http://localhost:1', 'split:preview']);
  });

  test('replaces in place, and lets multi-instance views repeat', () => {
    const { deps, log, extras } = setup([
      { id: 'a', kind: 'terminal' },
      { id: 'b', kind: 'new-tab' },
    ]);
    replaceNewTab(deps, 'primary', 'b', 'terminal');
    flush();
    expect(log).toEqual([]);
    expect(extras()).toEqual([{ id: 'b', kind: 'terminal' }]);
  });
});

test('parseLauncherUrl picks the scheme and rejects search terms', () => {
  expect(parseLauncherUrl('https://a.dev/x')).toBe('https://a.dev/x');
  expect(parseLauncherUrl('localhost:4173?x=1')).toBe('http://localhost:4173?x=1');
  expect(parseLauncherUrl('app.localhost:3000')).toBe('http://app.localhost:3000');
  expect(parseLauncherUrl('192.168.1.5:3000/a')).toBe('http://192.168.1.5:3000/a');
  expect(parseLauncherUrl('example.com')).toBe('https://example.com');
  for (const term of ['git', '1.5', 'https://', 'two words', '']) {
    expect(parseLauncherUrl(term)).toBeNull();
  }
});
