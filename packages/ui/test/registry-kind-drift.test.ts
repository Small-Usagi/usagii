import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ensureAutoVerifyInlineBlock } from '../src/features/chat/blocks/AutoVerifyReceipt';
import { ensureInlineScriptBlock } from '../src/features/chat/blocks/InlineScriptCard';
import { ensureInlineShellBlock } from '../src/features/chat/blocks/InlineShellCard';
import { ensureSubagentInlineBlock } from '../src/features/chat/blocks/SubagentCard';
import { ensureDefaultChatInlineBlocks } from '../src/features/chat/ChatInlineBlocks';
import { ensureGenUiInlineBlocks } from '../src/features/genui/GenUiBlock';
import { registerJitInstallBlock } from '../src/features/tools/JitInstallCard';
import {
  BUILT_IN_BOTTOM_PANE_KINDS,
  BUILT_IN_DRAWER_IDS,
  BUILT_IN_INLINE_BLOCK_KINDS,
  BUILT_IN_MODAL_IDS,
  BUILT_IN_PANE_KINDS,
  createInlineBlockRegistry,
} from '../src/registries';

/**
 * Each registry's kind type is its built-in list plus `(string & {})` for plugins. A kind the app
 * registers without listing it still type-checks through that escape hatch, so these tests hold
 * the app's own registrations to the lists.
 */

const shellSource = (file: string): string =>
  readFileSync(resolve(import.meta.dir, '../src/components/shell', file), 'utf8');

/** The `key: '…'` literals of the entries passed to `createXRegistry([ … ])` in `source`. */
function registeredKeys(source: string, factory: string, key: 'kind' | 'id'): string[] {
  const start = source.indexOf(`${factory}([`);
  expect(start).toBeGreaterThan(-1);
  // Entries sit one level inside the array: their own keys are indented 6 spaces.
  const end = source.indexOf('\n  ]);', start);
  const block = source.slice(start, end);
  return [...block.matchAll(new RegExp(`\\n {6}${key}: '([a-z0-9_-]+)'`, 'g'))].map(
    (m) => m[1] ?? '',
  );
}

describe('registry kind lists match what the app registers', () => {
  const panes = shellSource('registerShellPanes.tsx');

  test('workspace panes', () => {
    const kinds = registeredKeys(panes, 'createPaneRegistry', 'kind');
    expect(kinds.length).toBeGreaterThan(5);
    for (const kind of kinds) expect(BUILT_IN_PANE_KINDS as readonly string[]).toContain(kind);
  });

  test('bottom drawer panes', () => {
    const kinds = registeredKeys(panes, 'createBottomPaneRegistry', 'kind');
    expect(kinds.length).toBeGreaterThan(0);
    for (const kind of kinds)
      expect(BUILT_IN_BOTTOM_PANE_KINDS as readonly string[]).toContain(kind);
  });

  test('rail drawers', () => {
    // The two session drawers have their own file, whose list is spread into the registry's.
    const sessionIds = [
      ...shellSource('sessionDrawers.tsx').matchAll(/\n {6}id: '([a-z0-9_-]+)'/g),
    ].map((m) => m[1] ?? '');
    expect(sessionIds).toEqual(['threads', 'archive']);
    const ids = [...sessionIds, ...registeredKeys(panes, 'createDrawerRegistry', 'id')];
    expect(ids.length).toBeGreaterThan(2);
    for (const id of ids) expect(BUILT_IN_DRAWER_IDS as readonly string[]).toContain(id);
  });

  test('modals', () => {
    const ids = registeredKeys(shellSource('registerShellModals.tsx'), 'createModalRegistry', 'id');
    expect(ids.length).toBeGreaterThan(2);
    for (const id of ids) expect(BUILT_IN_MODAL_IDS as readonly string[]).toContain(id);
  });

  test('inline blocks', () => {
    const registry = createInlineBlockRegistry();
    ensureDefaultChatInlineBlocks(registry);
    ensureAutoVerifyInlineBlock(registry);
    ensureSubagentInlineBlock(registry);
    ensureInlineScriptBlock(registry);
    ensureInlineShellBlock(registry);
    ensureGenUiInlineBlocks(registry);
    registerJitInstallBlock(registry, {} as never);
    const kinds = registry.list().map((entry) => entry.kind);
    expect(kinds.length).toBeGreaterThan(8);
    for (const kind of kinds)
      expect(BUILT_IN_INLINE_BLOCK_KINDS as readonly string[]).toContain(kind);
  });
});
