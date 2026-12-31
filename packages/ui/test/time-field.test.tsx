import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { TimeField } from '../src/primitives';

afterEach(cleanup);

function open(start: string, extra: { stepMinutes?: number; disabled?: boolean } = {}) {
  const [value, setValue] = createSignal(start);
  const view = render(() => (
    <TimeField
      value={value()}
      ariaLabel="Time"
      hourLabel="Hour"
      minuteLabel="Minute"
      onChange={setValue}
      {...extra}
    />
  ));
  const shown = () =>
    [...view.container.querySelectorAll('.ura-wheel')].map((wheel) => wheel.textContent).join(':');
  return { view, value, shown };
}

describe('TimeField primitive', () => {
  test('steps the whole time by 30 minutes and wraps around midnight', () => {
    const { view, value } = open('23:45');
    fireEvent.click(view.getByRole('button', { name: '30 min later' }));
    expect(value()).toBe('00:15');
    fireEvent.click(view.getByRole('button', { name: '30 min earlier' }));
    expect(value()).toBe('23:45');
  });

  test('takes its step from stepMinutes', () => {
    const { view, value } = open('09:00', { stepMinutes: 15 });
    fireEvent.click(view.getByRole('button', { name: '15 min later' }));
    expect(value()).toBe('09:15');
  });

  test('a press counts once, and holding it repeats until release', async () => {
    const { view, value } = open('09:00');
    const later = view.getByRole('button', { name: '30 min later' });
    fireEvent.pointerDown(later, { button: 0, pointerId: 1 });
    expect(value()).toBe('09:30');
    fireEvent.pointerUp(later);
    fireEvent.click(later, { detail: 1 });
    expect(value()).toBe('09:30');

    fireEvent.pointerDown(later, { button: 0, pointerId: 1 });
    await Bun.sleep(560);
    fireEvent.pointerUp(later);
    const held = value();
    expect(held > '10:00').toBe(true);
    await Bun.sleep(300);
    expect(value()).toBe(held);
  });

  test('arrow keys move an hour or 5 minutes, and minutes carry into the hour', () => {
    const { view, value } = open('09:58');
    fireEvent.keyDown(view.getByRole('textbox', { name: 'Minute' }), { key: 'ArrowUp' });
    expect(value()).toBe('10:03');
    fireEvent.keyDown(view.getByRole('textbox', { name: 'Hour' }), { key: 'ArrowDown' });
    expect(value()).toBe('09:03');
  });

  test('typed digits count at once and the wheel shows them', () => {
    const { view, value, shown } = open('09:00');
    expect(shown()).toBe('09:00');
    fireEvent.input(view.getByRole('textbox', { name: 'Hour' }), { target: { value: '88' } });
    expect(value()).toBe('23:00');
    expect(shown()).toBe('23:00');
  });

  test('does nothing while disabled', () => {
    const { view, value } = open('09:00', { disabled: true });
    fireEvent.click(view.getByRole('button', { name: '30 min later' }));
    expect(value()).toBe('09:00');
  });
});
