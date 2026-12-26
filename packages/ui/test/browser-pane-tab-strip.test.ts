import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The browser view only ever mounts through the shell pane registry, i.e. inside a
// `<PaneTabBar />`-backed pane. That bar (or its leading slot, for a lone browser tab) already
// shows the browser tabs, so the view must never draw its own `BrowserTabStrip` as well: that was
// the duplicate strip seen when a right pane held browser tabs next to other tabs, and AGENTS.md
// forbids feature-owned tab strips.
const SHELL_PANES = readFileSync(
  join(import.meta.dir, '../src/components/shell/registerShellPanes.tsx'),
  'utf8',
).replace(/\r\n/g, '\n');

function registration(kind: string): string {
  const start = SHELL_PANES.indexOf(`kind: '${kind}',`);
  if (start < 0) throw new Error(`no '${kind}' registration in registerShellPanes.tsx`);
  const next = SHELL_PANES.indexOf('\n    {\n      kind:', start);
  return SHELL_PANES.slice(start, next < 0 ? undefined : next);
}

describe('browser views hosted in PaneTabBar panes', () => {
  test.each(['browser', 'preview'])(
    'the %s registration always hides the view tab strip',
    (kind) => {
      const body = registration(kind);
      expect(body).toContain('LazyBrowserPreviewPanel');
      expect(body).toContain('hideTabStrip: true');
      expect(body).not.toMatch(/get hideTabStrip\(\)/);
    },
  );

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
