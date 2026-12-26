import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import {
  formatModelThinkingLabel,
  MODEL_THINKING_PHRASES,
  pickRandomThinkingPhraseIndex,
  resetThinkingPhraseCacheForTest,
  thinkingPhraseForTurn,
} from '../src/components/chat/thinking/thinking-phrases';
import { BounceDots, LiveStatusPill } from '../src/primitives/motion';
import { readStyles } from './helpers/read-styles';

describe('BounceDots and LiveStatusPill primitives', () => {
  test('BounceDots renders three dots and toggles data-active', () => {
    const host = document.createElement('div');
    const [active, setActive] = createSignal(true);
    const dispose = render(() => <BounceDots active={active()} />, host);

    try {
      const root = host.querySelector('.ura-bounce-dots');
      expect(root).not.toBeNull();
      expect(root?.getAttribute('data-active')).toBe('true');
      expect(root?.getAttribute('aria-hidden')).toBe('true');
      expect(host.querySelectorAll('.ura-bounce-dot').length).toBe(3);

      setActive(false);
      flush();
      expect(root?.getAttribute('data-active')).toBe('false');
    } finally {
      dispose();
    }
  });

  test('LiveStatusPill renders status semantics, BounceDots, and ShimmerText', () => {
    const host = document.createElement('div');
    const [active, setActive] = createSignal(true);
    const dispose = render(
      () => <LiveStatusPill active={active()} label="Claude Opus 4.6 is chewing on it" />,
      host,
    );

    try {
      const pill = host.querySelector('[data-live-status-pill="true"]');
      expect(pill).not.toBeNull();
      expect(pill?.getAttribute('role')).toBe('status');
      expect(pill?.getAttribute('aria-live')).toBe('polite');
      expect(pill?.getAttribute('data-active')).toBe('true');
      expect(pill?.textContent).toBe('Claude Opus 4.6 is chewing on it');
      expect(pill?.querySelectorAll('.ura-bounce-dot').length).toBe(3);
      expect(pill?.querySelector('.ura-shimmer-text')?.getAttribute('data-shimmer')).toBe('true');

      setActive(false);
      flush();
      expect(pill?.getAttribute('data-active')).toBe('false');
      expect(pill?.querySelector('.ura-shimmer-text')?.getAttribute('data-shimmer')).toBeNull();
    } finally {
      dispose();
    }
  });

  test('activity-indicators CSS defines in-place bounce keyframes with zero horizontal drift', () => {
    const css = readStyles();
    const match = css.match(/@keyframes\s+uraBounceInPlace\s*\{[\s\S]*?\n\}/);
    expect(match).not.toBeNull();
    expect(match?.[0]).toContain('translateY(');
    expect(match?.[0]).toContain('scaleX(');
    expect(match?.[0]).toContain('scaleY(');
    expect(match?.[0]).not.toContain('translateX(');
  });

  test('tab strip CSS clips vertical overflow for baseline rise/drop tab motion', () => {
    const css = readStyles();
    expect(css).toMatch(/\.ura-pane-tab-list[\s\S]*?overflow-y:\s*hidden;/);
  });
});

describe('thinking-phrases helper', () => {
  test('provides a rich unique pool of creative phrases', () => {
    expect(MODEL_THINKING_PHRASES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(MODEL_THINKING_PHRASES).size).toBe(MODEL_THINKING_PHRASES.length);
  });

  test('pins a random phrase per turnId and avoids immediate repeats across consecutive turns', () => {
    resetThinkingPhraseCacheForTest();
    const constantRng = () => 0.1;

    const first = thinkingPhraseForTurn('turn-1', constantRng);
    expect(thinkingPhraseForTurn('turn-1', constantRng)).toBe(first);

    const second = thinkingPhraseForTurn('turn-2', constantRng);
    expect(second).not.toBe(first);
  });

  test('pickRandomThinkingPhraseIndex advances on consecutive identical RNG values', () => {
    resetThinkingPhraseCacheForTest();
    const a = pickRandomThinkingPhraseIndex(() => 0);
    const b = pickRandomThinkingPhraseIndex(() => 0);
    expect(a).toBe(0);
    expect(b).toBe(1);
  });

  test('formatModelThinkingLabel pairs model name with phrase and falls back when blank', () => {
    resetThinkingPhraseCacheForTest();
    const label = formatModelThinkingLabel('Claude Opus 4.6', 'turn-a', () => 0);
    expect(label).toBe(`Claude Opus 4.6 ${MODEL_THINKING_PHRASES[0]}`);

    const fallback = formatModelThinkingLabel('   ', 'turn-b', () => 0);
    expect(fallback).toBe(`Assistant ${MODEL_THINKING_PHRASES[1]}`);
  });
});
