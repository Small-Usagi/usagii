import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The browser view only ever mounts through the shell pane registry, i.e. inside a
// `<PaneTabBar />`-backed pane. That bar (or its leading slot, for a lone browser tab) already
// shows the browser tabs, so the view must never draw its own `BrowserTabStrip` as well: that was
// the duplicate strip seen when a right pane held browser tabs next to other tabs.
describe('browser views hosted in PaneTabBar panes', () => {
  test('the view draws no tab strip of its own', () => {
    const view = readFileSync(
      join(import.meta.dir, '../src/pages/BrowserPreviewPanel.tsx'),
      'utf8',
    );
    expect(view).not.toContain('BrowserTabStrip');
  });

  test('no single-tab-only rule is left to bring the duplicate strip back', () => {
    // The pane header the rule drew lives in AppShell.tsx (`renderPaneLeading`), so check every
    // file the shell is built from, not only the registrations.
    const shellDir = join(import.meta.dir, '../src/components/shell');
    const sources = [
      join(import.meta.dir, '../src/AppShell.tsx'),
      ...readdirSync(shellDir).map((name) => join(shellDir, name)),
    ];
    for (const path of sources) {
      expect(readFileSync(path, 'utf8')).not.toContain('hasSingleEmbeddedPreviewHeaderForPane');
    }
  });
});
