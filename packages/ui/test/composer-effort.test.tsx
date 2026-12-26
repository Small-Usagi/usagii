import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { EffortPopover } from '../src/components/chat/composer/EffortPopover';
import { EffortSlider } from '../src/components/chat/composer/EffortSlider';
import {
  computeMagneticDrag,
  MAGNET_MAX_TUG,
  MAGNET_MAX_WIDTH_RATIO,
} from '../src/components/chat/composer/effort-levels';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

test('the thumb tugs before breakaway and snaps after 56% of a step', () => {
  const before = computeMagneticDrag(2, 0.511);
  expect(before.index).toBe(2);
  expect(before.tug).toBeGreaterThan(0);
  expect(before.tug).toBeLessThanOrEqual(MAGNET_MAX_TUG);
  expect(before.widthRatio).toBeGreaterThan(computeMagneticDrag(2, 0.45).widthRatio);
  expect(before.widthRatio).toBeLessThanOrEqual(MAGNET_MAX_WIDTH_RATIO);
  const pullingLeft = computeMagneticDrag(3, 0.489);
  expect(pullingLeft.tug).toBeLessThan(0);
  expect(pullingLeft.widthRatio).toBeCloseTo(before.widthRatio);
  expect(computeMagneticDrag(2, 0.513)).toMatchObject({ index: 3, snapped: true, widthRatio: 1 });
  expect(computeMagneticDrag(3, 0.487)).toMatchObject({ index: 2, snapped: true, widthRatio: 1 });
  expect(computeMagneticDrag(0, 1)).toMatchObject({ index: 5, tug: 0 });
});

test('Arrow, End and Home keys change the announced effort', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  fireEvent.keyDown(slider, { key: 'ArrowRight' });
  expect(slider.getAttribute('aria-valuetext')).toBe('Low');
  // The stops are Low to Max (0 to 4); Default has no stop.
  fireEvent.keyDown(slider, { key: 'End' });
  expect(slider.getAttribute('aria-valuetext')).toBe('Max');
  expect(slider.getAttribute('aria-valuenow')).toBe('4');
  fireEvent.keyDown(slider, { key: 'Home' });
  expect(slider.getAttribute('aria-valuetext')).toBe('Low');
});

test('effort value changes settle the inline position immediately without WAAPI', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  Object.defineProperty(slider, 'animate', { value: undefined });

  setValue(2);
  expect(slider.getAttribute('aria-valuenow')).toBe('1');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.25');
  fireEvent.keyDown(slider, { key: 'End' });
  expect(slider.getAttribute('aria-valuenow')).toBe('4');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('1');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
});

test('dragging applies magnetic tug immediately and releases to the committed value', () => {
  const [value, setValue] = createSignal(2);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  const thumb = slider.querySelector('.ura-effort-thumb');
  if (!thumb) throw new Error('Effort thumb not found');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);

  fireEvent.pointerDown(thumb, { button: 0, pointerId: 1 });
  fireEvent.pointerMove(thumb, { clientX: 70, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('1');
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeGreaterThan(0.25);
  expect(Number(slider.style.getPropertyValue('--ura-effort-width-ratio'))).toBeGreaterThan(1);
  fireEvent.pointerMove(thumb, { clientX: 80, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('2');
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeLessThan(0.5);

  fireEvent.pointerUp(thumb, { pointerId: 1 });
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.5');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
});

test('effort slider latches smooth glide across subsequent drag frames after detent breakaway', () => {
  const [value, setValue] = createSignal(2);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  const thumb = slider.querySelector<HTMLElement>('.ura-effort-thumb')!;

  fireEvent.pointerDown(thumb, { button: 0, clientX: 50, pointerId: 2 });
  // Cross breakaway from Medium (stop 1) -> High (stop 2): latches data-snapping="true".
  fireEvent.pointerMove(thumb, { clientX: 80, pointerId: 2 });
  expect(slider.getAttribute('aria-valuenow')).toBe('2');
  expect(slider.getAttribute('data-snapping')).toBe('true');

  // Immediate follow-up pointermove (8ms later) must keep data-snapping="true" latched so the glide completes.
  fireEvent.pointerMove(thumb, { clientX: 83, pointerId: 2 });
  expect(slider.getAttribute('data-snapping')).toBe('true');

  fireEvent.pointerUp(thumb, { pointerId: 2 });
  expect(slider.getAttribute('data-snapping')).toBeNull();
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.5');
});

test('clicking the track picks the nearest detent and clicking a tick selects its level', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => (
    <EffortPopover open value={value()} onChange={setValue} onClose={() => {}} />
  ));
  const slider = ui.getByRole('slider');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  expect(slider.getBoundingClientRect().width).toBe(200);
  fireEvent.click(slider, { clientX: 151 });
  expect(slider.getAttribute('aria-valuetext')).toBe('XHigh');
  fireEvent.click(ui.getByRole('button', { name: 'Medium' }));
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium');
});

test('Default has no stop: the slider shows no level until one is picked, and reset goes back', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => (
    <EffortPopover open value={value()} onChange={setValue} onClose={() => {}} />
  ));
  const slider = ui.getByRole('slider');
  expect(slider.getAttribute('data-unset')).toBe('true');
  expect(slider.getAttribute('aria-valuetext')).toBe('Default');
  expect(ui.getByText('The harness picks')).toBeTruthy();
  expect(ui.queryByRole('button', { name: 'Default' })).toBeNull();
  expect(ui.queryByRole('button', { name: 'Use default' })).toBeNull();
  // Five stops, Low to Max.
  expect(ui.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
    'Low',
    'Medium',
    'High',
    'XHigh',
    'Max',
  ]);

  // The first click on the track picks a level even where an unpicked thumb would rest.
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  fireEvent.click(slider, { clientX: 1 });
  expect(value()).toBe(1);
  expect(slider.getAttribute('data-unset')).toBeNull();

  fireEvent.click(ui.getByRole('button', { name: 'Use default' }));
  expect(value()).toBe(0);
  expect(slider.getAttribute('data-unset')).toBe('true');
});
