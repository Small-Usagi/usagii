import { beforeEach, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  type ContextReplayMode,
  ContextXRayPanel,
  formatXRayTokens,
  xrayPercent,
  xrayTotals,
} from '../src/components/chat/composer/ContextXRay';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

// Strings fall back to the page language, which another test file can leave set to Japanese.
beforeEach(() => {
  document.documentElement.lang = 'en';
});

const COUNTS = { system: 6_200, tools: 14_800, files: 38_500, messages: 9_000 };

test('token counts read 950, 68.5k, 140k and 1.2M', () => {
  expect(formatXRayTokens(950)).toBe('950');
  expect(formatXRayTokens(68_500)).toBe('68.5k');
  expect(formatXRayTokens(6_000)).toBe('6k');
  expect(formatXRayTokens(140_400)).toBe('140k');
  expect(formatXRayTokens(1_200_000)).toBe('1.2M');
});

test('totals add the four categories and leave the rest free', () => {
  expect(xrayTotals(COUNTS, 200_000)).toEqual({ used: 68_500, free: 131_500 });
  expect(xrayTotals(COUNTS, 50_000).free).toBe(0);
  expect(xrayPercent(200, 200_000)).toBe(1);
  expect(xrayPercent(0, 200_000)).toBe(0);
});

test('the toggle flips the Summary and Full history replay setting without changing a count', () => {
  const [mode, setMode] = createSignal<ContextReplayMode>('lean');
  let compacts = 0;
  const view = render(() => (
    <ContextXRayPanel
      counts={COUNTS}
      contextWindow={200_000}
      replayMode={mode()}
      onReplayModeChange={setMode}
      onCompact={() => {
        compacts += 1;
      }}
      estimated
    />
  ));
  expect(view.container.textContent).toContain('68.5k');
  expect(view.getByText('Estimated')).toBeTruthy();
  fireEvent.click(
    view.getByRole('button', { name: 'Model switch replay: Summary. Change to Full history' }),
  );
  expect(mode()).toBe('full');
  expect(
    view.getByRole('button', { name: 'Model switch replay: Full history. Change to Summary' }),
  ).toBeTruthy();
  expect(view.container.textContent).toContain('68.5k');
  fireEvent.click(view.getByRole('button', { name: 'Compact now' }));
  expect(compacts).toBe(1);
});

test('the bar is the StackedProgressBar primitive with a segment per category', () => {
  const view = render(() => (
    <ContextXRayPanel
      counts={COUNTS}
      contextWindow={200_000}
      replayMode="lean"
      onReplayModeChange={() => undefined}
    />
  ));
  const bar = view.container.querySelector('[data-progress-bar="stacked"]');
  expect(bar?.getAttribute('aria-valuenow')).toBe('34');
  expect(bar?.querySelectorAll('.ura-progress-segment').length).toBe(4);
});

test('over the window, the free row says how far over', () => {
  const view = render(() => (
    <ContextXRayPanel
      counts={{ system: 50_000, tools: 50_000, files: 50_000, messages: 70_000 }}
      contextWindow={200_000}
      replayMode="lean"
      onReplayModeChange={() => undefined}
    />
  ));
  expect(view.getByText('Over the limit')).toBeTruthy();
  expect(view.container.textContent).toContain('20k');
  expect(view.queryByRole('button', { name: 'Compact now' })).toBeNull();
});
