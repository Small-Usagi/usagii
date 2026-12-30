import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import {
  formatModelThinkingLabel,
  MODEL_THINKING_PHRASE_KEYS,
  pickRandomThinkingPhraseIndex,
  resetThinkingPhraseCacheForTest,
  thinkingPhraseKeyForTurn,
} from '../src/components/chat/thinking/thinking-phrases';
import { translate } from '../src/i18n/catalog';
import { BounceDots, LiveStatusPill } from '../src/primitives/motion';
import type { PrimitiveTranslateFn } from '../src/primitives/shared';
import { readStyles } from './helpers/read-styles';
import './helpers/catalogs';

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
    expect(css).toMatch(
      /\.ura-pane-tab-list,\s*\.ura-browser-tab-strip > \[role="tablist"\] \{[^}]*overflow-y:\s*hidden;/,
    );
  });
});

describe('thinking-phrases helper', () => {
  test('provides a rich unique pool of creative phrases', () => {
    expect(MODEL_THINKING_PHRASE_KEYS.length).toBeGreaterThanOrEqual(30);
    for (const locale of ['en', 'ja', 'zh-Hans', 'zh-Hant'] as const) {
      const lines = MODEL_THINKING_PHRASE_KEYS.map((key) => translate(locale, key, { model: 'M' }));
      expect(new Set(lines).size).toBe(lines.length);
    }
  });

  test('pins a random phrase per turnId and avoids immediate repeats across consecutive turns', () => {
    resetThinkingPhraseCacheForTest();
    const constantRng = () => 0.1;

    const first = thinkingPhraseKeyForTurn('turn-1', constantRng);
    expect(thinkingPhraseKeyForTurn('turn-1', constantRng)).toBe(first);

    const second = thinkingPhraseKeyForTurn('turn-2', constantRng);
    expect(second).not.toBe(first);
  });

  test('pickRandomThinkingPhraseIndex advances on consecutive identical RNG values', () => {
    resetThinkingPhraseCacheForTest();
    const a = pickRandomThinkingPhraseIndex(() => 0);
    const b = pickRandomThinkingPhraseIndex(() => 0);
    expect(a).toBe(0);
    expect(b).toBe(1);
  });

  test('formatModelThinkingLabel speaks the given language and falls back when the name is blank', () => {
    resetThinkingPhraseCacheForTest();
    const en: PrimitiveTranslateFn = (key, params) => translate('en', key, params);
    const ja: PrimitiveTranslateFn = (key, params) => translate('ja', key, params);
    const label = formatModelThinkingLabel(en, 'Claude Opus 4.6', 'turn-a', () => 0);
    expect(label).toBe('Claude Opus 4.6 is chewing on it');
    expect(formatModelThinkingLabel(ja, 'Claude Opus 4.6', 'turn-a')).toBe(
      'Claude Opus 4.6 がじっくり噛み砕いています',
    );

    const fallback = formatModelThinkingLabel(en, '   ', 'turn-b', () => 0);
    expect(fallback).toBe('Default model is connecting the dots');
  });
});
