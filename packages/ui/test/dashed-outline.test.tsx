import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { DashedAddButton } from '../src/primitives/controls/DashedAddButton';
import {
  DashedLine,
  fitDashLine,
  fitDashPattern,
  roundedRectPerimeter,
} from '../src/primitives/display/DashedOutline';
import { ThemeSwatchPreview } from '../src/primitives/display/ThemeSwatchPreview';

afterEach(cleanup);

describe('DashedOutline', () => {
  test('measures a rounded rectangle', () => {
    // A square with no rounding is four sides.
    expect(roundedRectPerimeter(100, 100, 0)).toBe(400);
    // A 40px circle drawn as a fully rounded square.
    expect(roundedRectPerimeter(40, 40, 20)).toBeCloseTo(Math.PI * 40, 5);
    // A radius larger than half the side is clamped.
    expect(roundedRectPerimeter(40, 40, 99)).toBeCloseTo(Math.PI * 40, 5);
  });

  test('fits a whole number of dashes to the outline', () => {
    const fit = fitDashPattern(301, 5, 4);
    // 301 / 9 is about 33.4, so 33 cycles of 9 units each.
    expect(fit.pathLength).toBe(33 * 9);
    expect(fit.dashArray).toBe('5 4');
    expect(fitDashPattern(3, 5, 4).pathLength).toBe(9);
  });

  test('DashedAddButton draws its outline as SVG, not a CSS dashed border', () => {
    const view = render(() => <DashedAddButton bare label="Add endpoint" onClick={() => {}} />);
    const button = view.getByRole('button', { name: 'Add endpoint' });
    const outline = button.querySelector('svg[data-dashed-outline="true"]');
    expect(outline).not.toBeNull();
    expect(outline?.getAttribute('aria-hidden')).toBe('true');
    expect(button.querySelector('.ura-dashed-add-chip svg')).not.toBeNull();
  });

  test('fits an open line so it starts and ends on a dash', () => {
    // 100px of 4px dashes and 4px gaps: 12 cycles and one closing dash.
    const fit = fitDashLine(100, 4, 4);
    expect(fit.pathLength).toBe(12 * 8 + 4);
    expect(fitDashLine(2, 4, 4).pathLength).toBe(4);
  });

  test('DashedLine marks itself marching only while asked', async () => {
    const [marching, setMarching] = createSignal(true);
    const view = render(() => (
      <div>
        <DashedLine from="end" marching={marching()} />
      </div>
    ));
    const line = view.container.querySelector('svg[data-dashed-line="true"]');
    expect(line?.getAttribute('aria-hidden')).toBe('true');
    expect(line?.getAttribute('data-marching')).toBe('true');
    setMarching(false);
    await waitFor(() => expect(line?.getAttribute('data-marching')).toBeNull());
  });

  test('an empty theme swatch draws its placeholder outline as SVG', () => {
    const view = render(() => <ThemeSwatchPreview palette={null} />);
    expect(view.container.querySelector('svg[data-dashed-outline="true"]')).not.toBeNull();
  });
});
