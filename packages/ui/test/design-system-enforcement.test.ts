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
import { readStyles } from './helpers/read-styles';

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

  test('form fields and the message box keep the text settings (roundness, letter shapes)', () => {
    // Declarations only: a comment such as "Interface font: ..." is not a shorthand.
    const css = readStyles().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\n {2}button,\s+input,\s+textarea,\s+select \{\s+font: inherit;/);
    // The shorthand resets both; code text has no such settings.
    const shorthands = [...css.matchAll(/[\s;{]font:\s*([^;]+);/g)].map((match) => match[1] ?? '');
    const resets = shorthands.filter((v) => v !== 'inherit' && !v.includes('--ura-font-code'));
    expect(resets).toEqual([]);
  });
  test('animated accordions (.ura-accordion) never carry backdrop-filter rules', () => {
    const motionCss = readRepoFile('packages/ui/src/styles/motion.css');
    const accordionRule = motionCss.match(/\.ura-accordion\s*\{[^}]*\}/)?.[0] ?? '';
    expect(accordionRule).not.toContain('backdrop-filter');
  });

  test('glass surfaces that animate their transform rest at --ura-glass-rest-scale, never at identity', () => {
    // Chromium renders a backdrop-filter differently at exact identity than under any other transform, so
    // a bloom that lands on scale(1) shows a discrete blur step when it settles.
    const tokens = readRepoFile('packages/ui/src/styles/tokens.css');
    const css = readStyles();
    const value = Number(tokens.match(/--ura-glass-rest-scale:\s*([\d.]+)\s*;/)?.[1]);
    // Above float32's 1 + 1.2e-7 (which rounds to identity) and small enough to be invisible.
    expect(value).toBeGreaterThan(1.000001);
    expect(value).toBeLessThan(1.0001);

    const rule = css.match(/:where\(([^{]*)\)\s*\{\s*scale:\s*var\(--ura-glass-rest-scale\);\s*\}/);
    expect(rule).not.toBeNull();
    const selectors = rule?.[1] ?? '';
    for (const root of [
      '[data-motion-bloom="true"]',
      '.ura-modal-shell:not([data-layout="split"])',
      '[role="menu"].rounded-floating',
      '[role="listbox"].rounded-floating',
      '[data-popover-surface="true"].rounded-floating',
      '[role="tooltip"].rounded-row',
      '[data-global-tooltip="true"].rounded-row',
    ]) {
      expect(selectors).toContain(root);
    }
    // The curtain fallback animates the same `scale` property, so it must end on the rest scale too.
    const curtain =
      css.match(/@keyframes uraCurtainUnfold\s*\{[\s\S]*?100%\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(curtain).toContain('scale: var(--ura-glass-rest-scale)');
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

  test('ThreadSidebar keeps a calm top header: Search, Explorer Settings, collapse (and archived back), with the actions under it', () => {
    const src = readRepoFile('packages/ui/src/components/chat/ThreadSidebar.tsx');
    const headerStart = src.indexOf('class="ura-sidebar-header');
    const actionsStart = src.indexOf('class="ura-sidebar-actions', headerStart);
    const listStart = src.indexOf('overflow-y-auto', actionsStart);
    expect(headerStart).toBeGreaterThan(-1);
    expect(actionsStart).toBeGreaterThan(headerStart);
    // The titlebar row stays clear for the sidebar toggle; Search, Explorer Settings and collapse
    // sit at its right, and the archived pane adds a back button before its title.
    const headerBlock = src.slice(headerStart, actionsStart);
    expect((headerBlock.match(/<button\b|<Button\b/g) ?? []).length).toBe(0);
    expect((headerBlock.match(/<ChromeIconButton\b/g) ?? []).length).toBe(3);
    expect((headerBlock.match(/<SidebarSearch\b/g) ?? []).length).toBe(1);
    expect(headerBlock).toContain('chat.threads.explorerSettings');
    expect(headerBlock).toContain('chat.threads.sortBy');
    expect(headerBlock).toContain('chat.threads.collapsePane');
    expect(headerBlock).toContain('chat.threads.archivedBack');
    expect(headerBlock.indexOf('<SidebarSearch')).toBeLessThan(
      headerBlock.indexOf('chat.threads.explorerSettings'),
    );
    // Under the header: one full-width New session button, then the tool row with the
    // Active | Done switch and New project / New group as toolbar icons.
    const actionsBlock = src
      .slice(actionsStart, listStart)
      .replace(/<AddProjectPopover[\s\S]*?\/>/g, '');
    expect((actionsBlock.match(/<Button\b/g) ?? []).length).toBe(1);
    expect((actionsBlock.match(/<ChromeIconButton\b/g) ?? []).length).toBe(2);
    expect(actionsBlock).toContain('<SegmentedControl');
    expect(actionsBlock).toContain('ura-sidebar-toolrow');
    expect(src).not.toContain('ura-sidebar-filter-btn');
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
