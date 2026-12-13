import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { ShimmerText } from '../src/primitives/motion';

afterEach(() => cleanup());

describe('ShimmerText', () => {
  test('marks the text only while active', async () => {
    const [active, setActive] = createSignal(true);
    const view = render(() => <ShimmerText active={active()}>Thinking…</ShimmerText>);
    const span = view.getByText('Thinking…');
    expect(span.classList.contains('ura-shimmer-text')).toBe(true);
    expect(span.getAttribute('data-shimmer')).toBe('true');
    setActive(false);
    await Promise.resolve();
    expect(span.hasAttribute('data-shimmer')).toBe(false);
  });

  test('the app keeps a single text shimmer style', () => {
    const css = readFileSync(join(import.meta.dir, '../src/styles/index.css'), 'utf8');
    // Text shimmers clip a gradient to the glyphs; skeleton bars are not text and don't count.
    const textClipRules = css.match(/background-clip: text;[^}]*animation: [\w-]+/g) ?? [];
    const names = new Set(textClipRules.map((rule) => rule.split('animation: ').pop()));
    expect([...names]).toEqual(['ura-shimmer']);
    expect(css).toContain('prefers-reduced-motion: no-preference');
  });
});
