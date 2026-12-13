import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ACCORDION_CLOSE_DURATION_MS,
  ACCORDION_OPEN_DURATION_MS,
  BLOOM_CLOSE_DURATION_MS,
  BLOOM_FROM_SCALE,
  BLOOM_OPEN_DURATION_MS,
} from '../src/primitives/motion';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

describe('Design System & Primitive Enforcement', () => {
  test('motion pacing enforces expressive popovers and slower smooth accordions', () => {
    expect(BLOOM_OPEN_DURATION_MS).toBeLessThanOrEqual(400);
    expect(BLOOM_CLOSE_DURATION_MS).toBeLessThan(BLOOM_OPEN_DURATION_MS);
    expect(BLOOM_FROM_SCALE).toBeLessThanOrEqual(0.9);
    expect(ACCORDION_OPEN_DURATION_MS).toBeGreaterThanOrEqual(380);
    expect(ACCORDION_CLOSE_DURATION_MS).toBeLessThan(ACCORDION_OPEN_DURATION_MS);
    expect(BLOOM_OPEN_DURATION_MS).toBeLessThan(ACCORDION_OPEN_DURATION_MS);
  });

  test('animated accordions (.ura-accordion) never carry backdrop-filter rules', () => {
    const motionCss = readRepoFile('packages/ui/src/styles/motion.css');
    const accordionRule = motionCss.match(/\.ura-accordion\s*\{[^}]*\}/)?.[0] ?? '';
    expect(accordionRule).not.toContain('backdrop-filter');
  });

  test('ThinkingBlock uses OrbitalIconSpinner with BrainIcon and without yellow circle or repeating Sparkles icons', () => {
    const src = readRepoFile('packages/ui/src/components/chat/thinking/ThinkingBlock.tsx');
    expect(src).toContain('OrbitalIconSpinner');
    expect(src).toContain('BrainIcon');
    expect(src).not.toContain('ura-thinking-orb');
    expect(src).not.toContain('ura-thinking-orb-settled');
    expect(src).not.toMatch(/\bSparkles\b/);
  });

  test('ModelPicker does not render a redundant Use as default for new sessions toggle', () => {
    const src = readRepoFile('packages/ui/src/components/chat/composer/ModelPicker.tsx');
    expect(src).not.toContain('setNewDefault');
    expect(src).not.toContain('isNewDefault');
    expect(src).not.toContain('onToggleNewSessionDefault');
  });

  test('Timeline footer Retry button is an icon-only action matching the rest of the footer', () => {
    const src = readRepoFile('packages/ui/src/components/chat/Timeline.tsx');
    expect(src).toContain('ura-chat-icon-action ura-chat-retry-action');
    expect(src).not.toContain('ura-chat-retry-pill');
  });

  test('ThreadSidebar keeps a calm top header with only display mode, collapse (and archived back) buttons, actions under search, and GlassPopover filter/sort', () => {
    const src = readRepoFile('packages/ui/src/components/chat/ThreadSidebar.tsx');
    const headerStart = src.indexOf('class="ura-sidebar-header');
    const searchStart = src.indexOf('class="ura-sidebar-search', headerStart);
    const actionsStart = src.indexOf('class="ura-sidebar-actions', searchStart);
    const listStart = src.indexOf('overflow-y-auto', actionsStart);
    expect(headerStart).toBeGreaterThan(-1);
    expect(searchStart).toBeGreaterThan(headerStart);
    // The titlebar row stays clear for the sidebar toggle; only the display mode and collapse
    // buttons sit at its right, and the archived pane adds a back button before its title.
    const headerBlock = src.slice(headerStart, searchStart);
    expect((headerBlock.match(/<button\b|<Button\b/g) ?? []).length).toBe(0);
    expect((headerBlock.match(/<ChromeIconButton\b/g) ?? []).length).toBe(3);
    expect(headerBlock).toContain('chat.threads.displayMode');
    expect(headerBlock).toContain('chat.threads.collapsePane');
    expect(headerBlock).toContain('chat.threads.archivedBack');
    // New project + New group, then New session: three buttons, under the search box.
    expect(actionsStart).toBeGreaterThan(searchStart);
    const actionsBlock = src
      .slice(actionsStart, listStart)
      .replace(/<AddProjectPopover[\s\S]*?\/>/g, '');
    expect((actionsBlock.match(/<Button\b/g) ?? []).length).toBe(3);
    expect(src).toContain('ura-sidebar-filter-btn');
    expect(src).not.toContain('needsReviewFilter');
  });

  test('docs/PRIMITIVES.md and docs/DESIGN_SYSTEM.md document the enforced primitives and timings', () => {
    const primitivesDoc = readRepoFile('docs/PRIMITIVES.md');
    const designDoc = readRepoFile('docs/DESIGN_SYSTEM.md');
    for (const doc of [primitivesDoc, designDoc]) {
      expect(doc).toContain('OrbitalIconSpinner');
      expect(doc).toContain('BLOOM_OPEN_DURATION_MS');
      expect(doc).toContain('ACCORDION_OPEN_DURATION_MS');
      expect(doc).toContain('ACCORDION_CLOSE_DURATION_MS');
    }
  });
});
