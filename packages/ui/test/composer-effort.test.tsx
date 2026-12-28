import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { EffortPopover } from '../src/components/chat/composer/EffortPopover';
import { EffortSlider } from '../src/components/chat/composer/EffortSlider';
import {
  computeMagneticDrag,
  MAGNET_MAX_TUG,
  MAGNET_MAX_WIDTH_RATIO,
  nextEffortLevel,
} from '../src/components/chat/composer/effort-levels';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Level = string | undefined;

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
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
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
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  Object.defineProperty(slider, 'animate', { value: undefined });

  setValue('medium');
  expect(slider.getAttribute('aria-valuenow')).toBe('1');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.25');
  fireEvent.keyDown(slider, { key: 'End' });
  expect(slider.getAttribute('aria-valuenow')).toBe('4');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('1');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
});

test('dragging applies magnetic tug immediately and releases to the committed value', () => {
  const [value, setValue] = createSignal<Level>('medium');
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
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
  const [value, setValue] = createSignal<Level>('medium');
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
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

test('pressing the track away from the thumb jumps to that stop and keeps dragging', () => {
  const [value, setValue] = createSignal<Level>('low');
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);

  fireEvent.pointerDown(slider, { button: 0, clientX: 151, pointerId: 3 });
  expect(value()).toBe('xhigh');
  expect(slider.getAttribute('data-dragging')).toBe('true');
  fireEvent.pointerMove(slider, { clientX: 200, pointerId: 3 });
  expect(value()).toBe('max');
  fireEvent.pointerUp(slider, { pointerId: 3 });
  // The click that ends the press does not pick a second time.
  fireEvent.click(slider, { clientX: 10 });
  expect(value()).toBe('max');
});

test('clicking the track picks the nearest detent and clicking a tick selects its level', () => {
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => (
    <EffortPopover open levels={LEVELS} value={value()} onChange={setValue} onClose={() => {}} />
  ));
  const slider = ui.getByRole('slider');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  expect(slider.getBoundingClientRect().width).toBe(200);
  fireEvent.click(slider, { clientX: 151 });
  expect(slider.getAttribute('aria-valuetext')).toBe('XHigh');
  fireEvent.click(ui.getByRole('button', { name: 'Medium' }));
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium');
});

test('unknown default: the bar shows no level and a Default button clears a pick', () => {
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => (
    <EffortPopover open levels={LEVELS} value={value()} onChange={setValue} onClose={() => {}} />
  ));
  const slider = ui.getByRole('slider');
  const button = ui.getByRole('button', { name: 'Default' });
  expect(slider.getAttribute('data-unset')).toBe('true');
  expect(slider.getAttribute('aria-valuetext')).toBe('Default');
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(ui.queryByText('def')).toBeNull();
  // Default is not a level: the stops are the levels alone.
  const stops = [...document.querySelectorAll('.ura-effort-tick')];
  expect(stops.map((stop) => stop.getAttribute('aria-label'))).toEqual([
    'Low',
    'Medium',
    'High',
    'XHigh',
    'Max',
  ]);

  // The first click on the track picks a level, even at the very start.
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  fireEvent.click(slider, { clientX: 1 });
  expect(value()).toBe('low');
  expect(slider.getAttribute('data-unset')).toBeNull();
  expect(button.getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(button);
  expect(value()).toBeUndefined();
  expect(slider.getAttribute('data-unset')).toBe('true');
});

test('with no level picked, hovering previews a stop without picking it', () => {
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  fireEvent.pointerMove(slider, { clientX: 151, pointerId: 1 });
  expect(slider.getAttribute('data-preview')).toBe('true');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.75');
  expect(value()).toBeUndefined();
  fireEvent.pointerLeave(slider, { pointerId: 1 });
  expect(slider.getAttribute('data-preview')).toBeNull();

  // Once a level is picked, hovering moves nothing.
  setValue('low');
  fireEvent.pointerMove(slider, { clientX: 151, pointerId: 1 });
  expect(slider.getAttribute('data-preview')).toBeNull();
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0');
});

test('known default: the thumb rests on it, its stop says def, and picking it clears the pick', () => {
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => (
    <EffortPopover
      open
      levels={LEVELS}
      defaultValue="medium"
      value={value()}
      onChange={setValue}
      onClose={() => {}}
    />
  ));
  const slider = ui.getByRole('slider');
  expect(slider.getAttribute('data-unset')).toBeNull();
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium');
  expect(ui.getByRole('button', { name: 'Medium' }).textContent).toContain('def');
  expect(ui.queryByRole('button', { name: 'Default' })).toBeNull();

  fireEvent.click(ui.getByRole('button', { name: 'High' }));
  expect(value()).toBe('high');
  expect(ui.getByRole('button', { name: 'Medium' }).textContent).toContain('def');
  expect(ui.queryByRole('button', { name: 'Default' })).toBeNull();

  fireEvent.click(ui.getByRole('button', { name: 'Medium' }));
  expect(value()).toBeUndefined();
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium');
});

test('a model with fewer levels gets only those stops', () => {
  const ui = render(() => (
    <EffortPopover
      open
      levels={['low', 'high']}
      value={undefined}
      onChange={() => {}}
      onClose={() => {}}
    />
  ));
  expect(ui.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
    null,
    'Low',
    'High',
  ]);
  expect(ui.getByRole('slider').getAttribute('aria-valuemax')).toBe('1');
});

test('a model with one level gets one stop, at the far end', () => {
  const [value, setValue] = createSignal<Level>(undefined);
  const ui = render(() => (
    <EffortPopover open levels={['high']} value={value()} onChange={setValue} onClose={() => {}} />
  ));
  expect(ui.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
    null,
    'High',
  ]);
  const slider = ui.getByRole('slider');
  expect(slider.getAttribute('data-unset')).toBe('true');
  fireEvent.click(slider, { clientX: 10 });
  expect(value()).toBe('high');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('1');
});

test('the click that ends a drag from the thumb does not pick a second stop', () => {
  const [value, setValue] = createSignal<Level>('medium');
  const ui = render(() => <EffortSlider levels={LEVELS} value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  const thumb = slider.querySelector<HTMLElement>('.ura-effort-thumb')!;
  fireEvent.pointerDown(thumb, { button: 0, clientX: 50, pointerId: 4 });
  // Not far enough to break away from Medium.
  fireEvent.pointerMove(slider, { clientX: 76, pointerId: 4 });
  fireEvent.pointerUp(slider, { pointerId: 4 });
  fireEvent.click(slider, { clientX: 76 });
  expect(value()).toBe('medium');
});

test('Ctrl+T steps only through the levels the model takes, plus Default', () => {
  expect(nextEffortLevel('default', { reasoningLevels: ['high'] })).toBe('high');
  expect(nextEffortLevel('high', { reasoningLevels: ['high'] })).toBe('default');
  expect(nextEffortLevel('default', { reasoningLevels: ['low', 'high'] })).toBe('low');
  expect(nextEffortLevel('low', { reasoningLevels: ['low', 'high'] })).toBe('high');
  // With no declared levels, every level is a stop.
  expect(nextEffortLevel('default')).toBe('low');
  expect(nextEffortLevel('max')).toBe('default');
});
