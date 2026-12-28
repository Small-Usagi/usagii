import './setup-dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { DatePicker } from '../src/primitives';

afterEach(cleanup);
// The wheels swap at once, so their text can be read right after a step.
beforeAll(() => document.documentElement.setAttribute('data-reduced-motion', 'true'));
afterAll(() => document.documentElement.removeAttribute('data-reduced-motion'));

const iso = (days: number): string => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toLocaleDateString(
    'sv-SE',
  );
};

function open(start: string, min?: string) {
  const [value, setValue] = createSignal(start);
  const view = render(() => (
    <DatePicker size="lg" value={value()} min={min} ariaLabel="Date" onChange={setValue} />
  ));
  const shown = () =>
    [...view.container.querySelectorAll('.ura-wheel')].map((wheel) => wheel.textContent);
  const press = (name: string) => fireEvent.click(view.getByRole('button', { name }));
  return { view, value, shown, press };
}

describe('DatePicker as a headline', () => {
  test('its arrows move a day, across months and years', () => {
    const { value, shown, press } = open('2027-12-31');
    expect(shown()).toEqual(['31', 'Dec', 'Friday']);
    press('Next day');
    expect(value()).toBe('2028-01-01');
    expect(shown()).toEqual(['1', 'Jan', 'Saturday']);
    press('Previous day');
    expect(value()).toBe('2027-12-31');
  });

  test('names today and tomorrow, and stops at the first allowed day', () => {
    const { view, value, shown, press } = open(iso(1), iso(0));
    expect(shown().at(-1)).toBe('Tomorrow');
    press('Previous day');
    expect(value()).toBe(iso(0));
    expect(shown().at(-1)).toBe('Today');
    const back = view.getByRole('button', { name: 'Previous day' }) as HTMLButtonElement;
    expect(back.disabled).toBe(true);
  });

  test('opens a calendar on the chosen month, with shortcuts', () => {
    const { view, value, press } = open('2027-12-18');
    press('Date: 2027-12-18');
    expect(view.getByText('December 2027')).toBeTruthy();
    press('Next month');
    press('15');
    expect(value()).toBe('2028-01-15');
    press('Date: 2028-01-15');
    press('In a week');
    expect(value()).toBe(iso(7));
  });
});
