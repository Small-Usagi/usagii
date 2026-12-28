import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { HeadlineField, NumberStepper, QuickPicks, StackedChoice } from '../src/primitives';

afterEach(cleanup);

describe('headline field parts', () => {
  test('a stepper with its unit beside it steps, and the unit is one choice', () => {
    const [value, setValue] = createSignal(30);
    const [unit, setUnit] = createSignal<'m' | 'h'>('m');
    const view = render(() => (
      <HeadlineField label="Every">
        <NumberStepper
          size="lg"
          ariaLabel="Every"
          value={value()}
          min={5}
          max={40}
          step={5}
          onChange={setValue}
          aside={
            <StackedChoice
              ariaLabel="Unit"
              options={[
                { value: 'm', label: 'Minutes' },
                { value: 'h', label: 'Hours' },
              ]}
              value={unit()}
              onChange={setUnit}
            />
          }
        />
      </HeadlineField>
    ));
    const more = view.getByRole('button', { name: 'Increase Every' }) as HTMLButtonElement;
    fireEvent.click(more);
    fireEvent.click(more);
    expect(value()).toBe(40);
    expect(more.disabled).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Decrease Every' }));
    expect(value()).toBe(35);

    fireEvent.click(view.getByRole('radio', { name: 'Hours' }));
    expect(unit()).toBe('h');
    expect((view.getByRole('radio', { name: 'Hours' }) as HTMLInputElement).checked).toBe(true);
    expect((view.getByRole('radio', { name: 'Minutes' }) as HTMLInputElement).checked).toBe(false);
  });

  test('quick picks light the set value, or none, and skip disabled ones', () => {
    const [value, setValue] = createSignal(30);
    const view = render(() => (
      <QuickPicks
        ariaLabel="Quick picks"
        options={[
          { value: 15, label: '15 min' },
          { value: 30, label: '30 min' },
          { value: 60, label: '1 hour', disabled: true },
        ]}
        value={value()}
        onPick={setValue}
      />
    ));
    const lit = () =>
      view.getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true');
    expect(lit().map((b) => b.textContent)).toEqual(['30 min']);
    fireEvent.click(view.getByRole('button', { name: '15 min' }));
    expect(lit().map((b) => b.textContent)).toEqual(['15 min']);
    fireEvent.click(view.getByRole('button', { name: '1 hour' }));
    expect(value()).toBe(15);
    setValue(20);
    flush();
    expect(lit()).toEqual([]);
  });
});
