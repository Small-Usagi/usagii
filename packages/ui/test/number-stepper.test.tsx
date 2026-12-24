import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { NumberStepper } from '../src/primitives/controls/NumberStepper';

afterEach(() => {
  cleanup();
});

describe('NumberStepper primitive', () => {
  test('increments, decrements, clamps to bounds, and resets to defaultValue', () => {
    const [val, setVal] = createSignal(100);
    const changes: number[] = [];
    const view = render(() => (
      <NumberStepper
        ariaLabel="Interface font size"
        value={val()}
        min={90}
        max={110}
        step={5}
        unit="%"
        defaultValue={100}
        resetLabel="Reset size"
        onChange={(next) => {
          changes.push(next);
          setVal(next);
        }}
      />
    ));

    const dec = view.getByRole('button', { name: 'Decrease Interface font size' });
    const inc = view.getByRole('button', { name: 'Increase Interface font size' });
    const reset = view.getByRole('button', { name: 'Reset size' });

    // The value is an editable field now, so it is read from the input, not the text.
    const field = view.getByRole('textbox', { name: 'Interface font size' }) as HTMLInputElement;
    expect(field.value).toBe('100');
    // The unit sits inside the pill with the number; the reset leads the pill.
    const track = view.container.querySelector('.ura-stepper-track') as HTMLElement;
    expect(track.textContent).toBe('%');
    expect(reset.compareDocumentPosition(track) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((reset as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(inc);
    expect(val()).toBe(105);
    expect((reset as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(inc);
    expect(val()).toBe(110);
    expect((inc as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(reset);
    expect(val()).toBe(100);

    fireEvent.click(dec);
    fireEvent.click(dec);
    expect(val()).toBe(90);
    expect((dec as HTMLButtonElement).disabled).toBe(true);
    expect(changes).toEqual([105, 110, 100, 95, 90]);
  });

  test('renders error note and blocks interactions when disabled', () => {
    let called = false;
    const view = render(() => (
      <NumberStepper
        ariaLabel="Spacing density"
        value={100}
        min={80}
        max={120}
        step={5}
        disabled
        error="Invalid density"
        onChange={() => {
          called = true;
        }}
      />
    ));

    const group = view.getByRole('group', { name: 'Spacing density' });
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(view.container.textContent).toContain('Invalid density');

    fireEvent.click(view.getByRole('button', { name: 'Increase Spacing density' }));
    expect(called).toBe(false);
  });

  test('keeps the precision of exponent steps and of the starting value', () => {
    const [tiny, setTiny] = createSignal(0);
    const [quarter, setQuarter] = createSignal(0.25);
    const view = render(() => (
      <>
        <NumberStepper
          ariaLabel="Tiny"
          value={tiny()}
          min={0}
          max={1}
          step={1e-7}
          onChange={setTiny}
        />
        <NumberStepper
          ariaLabel="Quarter"
          value={quarter()}
          min={0.25}
          max={2}
          step={0.5}
          onChange={setQuarter}
        />
      </>
    ));
    fireEvent.click(view.getByRole('button', { name: 'Increase Tiny' }));
    expect(tiny()).toBe(1e-7);
    fireEvent.click(view.getByRole('button', { name: 'Increase Quarter' }));
    expect(quarter()).toBe(0.75);
    fireEvent.click(view.getByRole('button', { name: 'Decrease Quarter' }));
    expect(quarter()).toBe(0.25);
  });
});
