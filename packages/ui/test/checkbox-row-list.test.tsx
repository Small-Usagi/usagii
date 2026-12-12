import './setup-dom';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import {
  CheckboxRowList,
  type CheckboxRowOption,
} from '../src/primitives/controls/CheckboxRowList';

afterEach(() => {
  cleanup();
});

const options: readonly CheckboxRowOption[] = [
  { id: 'read', label: 'Read files', description: 'Inspect source under packages/ui' },
  { id: 'tests', label: 'Run tests', description: 'Runs changed UI specs only' },
  { id: 'push', label: 'Push branches', disabledReason: 'Needs a connected GitHub account.' },
];

type OnChange = (next: readonly string[], id: string, checked: boolean) => void;

function renderControlled(initial: readonly string[] = [], onChange?: OnChange) {
  const [value, setValue] = createSignal<readonly string[]>(initial);
  const [disabled, setDisabled] = createSignal(false);
  const spy = mock<OnChange>((next, id, checked) => {
    if (onChange) {
      onChange(next, id, checked);
      return;
    }
    setValue(next);
  });
  const view = render(() => (
    <CheckboxRowList
      label="Subagent capabilities"
      options={options}
      value={value()}
      disabled={disabled()}
      onChange={spy}
    />
  ));
  const group = view.getByRole('group', { name: 'Subagent capabilities' });
  const box = (label: string) =>
    within(group).getByRole('checkbox', { name: label }) as HTMLInputElement;
  const row = (label: string) => box(label).closest('label') as HTMLElement;
  return { ...view, group, box, row, spy, setValue, setDisabled };
}

describe('CheckboxRowList multi-select primitive', () => {
  test('renders one named checkbox per option in a named group, with description and reason wired', () => {
    const view = renderControlled(['tests']);
    expect(within(view.group).getAllByRole('checkbox')).toHaveLength(options.length);
    expect(view.queryAllByRole('radio')).toHaveLength(0);

    const read = view.box('Read files');
    const description = view.getByText('Inspect source under packages/ui');
    expect(read.getAttribute('aria-describedby')).toBe(description.id);
    expect(view.box('Run tests').checked).toBe(true);
    expect(view.row('Run tests').getAttribute('data-checked')).toBe('true');
    expect(view.row('Read files').getAttribute('data-checked')).toBeNull();

    // Text column first, trailing check second, so the check lines up at the row's end.
    const tests = view.row('Run tests');
    expect(tests.firstElementChild?.classList.contains('ura-check-row-text')).toBe(true);
    expect(tests.lastElementChild?.classList.contains('ura-check-box')).toBe(true);
  });

  test('toggling rows reports the next set in pick order and the toggled row', () => {
    const view = renderControlled();
    fireEvent.click(view.box('Run tests'));
    fireEvent.click(view.box('Read files'));
    expect(view.spy.mock.calls).toEqual([
      [['tests'], 'tests', true],
      [['tests', 'read'], 'read', true],
    ]);
    expect(view.row('Read files').getAttribute('data-checked')).toBe('true');

    fireEvent.click(view.box('Run tests'));
    expect(view.spy.mock.calls[2]).toEqual([['read'], 'tests', false]);
    expect(view.box('Run tests').checked).toBe(false);
  });

  test('clicking anywhere on the row toggles it', () => {
    const view = renderControlled();
    fireEvent.click(view.getByText('Runs changed UI specs only'));
    expect(view.spy.mock.calls).toEqual([[['tests'], 'tests', true]]);
  });

  test('keeps the stored picks when the consumer ignores a change', () => {
    const view = renderControlled([], () => {});
    fireEvent.click(view.box('Read files'));
    expect(view.spy).toHaveBeenCalledTimes(1);
    expect(view.box('Read files').checked).toBe(false);
    expect(view.row('Read files').getAttribute('data-checked')).toBeNull();
  });

  test('rows with a reason are disabled and show it; a disabled group blocks every row', () => {
    const view = renderControlled();
    const push = view.box('Push branches');
    expect(push.disabled).toBe(true);
    expect(view.getByText('Needs a connected GitHub account.')).toBeTruthy();
    expect(view.row('Push branches').getAttribute('data-disabled')).toBe('true');

    view.setDisabled(true);
    flush();
    expect(view.group.getAttribute('aria-disabled')).toBe('true');
    expect(view.box('Read files').disabled).toBe(true);
    fireEvent.click(view.box('Read files'));
    expect(view.spy).not.toHaveBeenCalled();
  });
});
