import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  type ContextXRayMode,
  ContextXRayPanel,
  formatXRayTokens,
  xrayPercent,
  xraySlices,
} from '../src/components/chat/composer/ContextXRay';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const COUNTS = {
  system: 6_200,
  tools: 14_800,
  files: 38_500,
  messages: { lean: 9_000, full: 61_400 },
};

test('token counts read 950, 68.5k, 140k and 1.2M', () => {
  expect(formatXRayTokens(950)).toBe('950');
  expect(formatXRayTokens(68_500)).toBe('68.5k');
  expect(formatXRayTokens(6_000)).toBe('6k');
  expect(formatXRayTokens(140_400)).toBe('140k');
  expect(formatXRayTokens(1_200_000)).toBe('1.2M');
});

test('slices count the messages of the mode shown and the free space left', () => {
  const lean = xraySlices(COUNTS, 'lean', 200_000);
  expect(lean.used).toBe(68_500);
  expect(lean.free).toBe(131_500);
  const full = xraySlices(COUNTS, 'full', 100_000);
  expect(full.used).toBe(120_900);
  expect(full.free).toBe(0);
  expect(xrayPercent(200, 200_000)).toBe(1);
  expect(xrayPercent(0, 200_000)).toBe(0);
});

test('the toggle swaps lean and full, and Compact runs once', () => {
  const [mode, setMode] = createSignal<ContextXRayMode>('lean');
  let compacts = 0;
  const view = render(() => (
    <ContextXRayPanel
      counts={COUNTS}
      contextWindow={200_000}
      mode={mode()}
      onModeChange={setMode}
      onCompact={() => {
        compacts += 1;
      }}
      estimated
    />
  ));
  expect(view.container.textContent).toContain('68.5k');
  expect(view.getByText('Estimated')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Count the full history' }));
  expect(mode()).toBe('full');
  expect(view.container.textContent).toContain('121k');
  fireEvent.click(view.getByRole('button', { name: 'Compact now' }));
  expect(compacts).toBe(1);
});

test('over the window, the free row says how far over', () => {
  const view = render(() => (
    <ContextXRayPanel
      counts={{
        system: 50_000,
        tools: 50_000,
        files: 50_000,
        messages: { lean: 70_000, full: 70_000 },
      }}
      contextWindow={200_000}
      mode="lean"
      onModeChange={() => undefined}
    />
  ));
  expect(view.getByText('Over the limit')).toBeTruthy();
  expect(view.container.textContent).toContain('20k');
  expect(view.queryByRole('button', { name: 'Compact now' })).toBeNull();
});
