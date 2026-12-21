import { describe, expect, test } from 'bun:test';
import { PersistedTabKindSchema, PersistedTabSchema } from '@usagii/shared';
import { migrateSplitPanelId, parseWorkspaceLayoutSnapshot } from '../src/lib/workspace-layout';

// 'parallel-chat' folded into the one 'side-chat' pane: layouts saved by older builds must still load.
describe('legacy parallel-chat pane kind', () => {
  test('a persisted tab of kind parallel-chat loads as side-chat', () => {
    expect(PersistedTabKindSchema.parse('parallel-chat')).toBe('side-chat');
    expect(PersistedTabKindSchema.parse('side-chat')).toBe('side-chat');
    expect(
      PersistedTabSchema.parse({ id: 'split-tab-3', kind: 'parallel-chat', title: 'Parallel chat' })
        .kind,
    ).toBe('side-chat');
    expect(PersistedTabKindSchema.safeParse('not-a-kind').success).toBe(false);
  });

  test('a saved split layout on parallel-chat keeps its layout and opens side-chat', () => {
    expect(migrateSplitPanelId('parallel-chat')).toBe('side-chat');
    expect(migrateSplitPanelId('preview')).toBe('preview');
    const snapshot = parseWorkspaceLayoutSnapshot({
      version: 1,
      leftOpen: false,
      leftPanel: 'threads',
      leftWidthPx: 300,
      splitOpen: true,
      splitTab: 'parallel-chat',
      splitRatio: 0.4,
      inspectorOpen: false,
      terminalOpen: false,
      terminalHeightPx: 220,
      byWorkspace: { ws1: { splitOpen: true, splitTab: 'parallel-chat', updatedAt: 1 } },
    });
    expect(snapshot.splitTab).toBe('side-chat');
    // The rest of the saved layout survives instead of falling back to the defaults.
    expect(snapshot.leftOpen).toBe(false);
    expect(snapshot.leftWidthPx).toBe(300);
    expect(snapshot.byWorkspace.ws1?.splitTab).toBe('side-chat');
  });
});
