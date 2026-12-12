import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { usageDocs } from '../src/dev/kit/docs/usage';

afterEach(() => cleanup());

function page(id: string) {
  const entry = usageDocs.find((doc) => doc.id === id);
  if (!entry) throw new Error(`missing kit page ${id}`);
  return entry;
}

describe('kit usage pages', () => {
  test('documents the rail, the card, the lab and the meter primitive on their own pages', () => {
    expect(usageDocs.map((doc) => doc.id)).toEqual([
      'usage-limit-rings',
      'usage-provider-card',
      'usage-meter-lab',
      'usage-meter',
    ]);
    for (const doc of usageDocs) expect(doc.section).toBe('usage');
  });

  test('the rail page shows a ring per sample provider beside an open card', () => {
    const view = render(() => page('usage-limit-rings').playground());
    expect(view.container.querySelectorAll('.ura-usage-meter').length).toBeGreaterThanOrEqual(4);
    expect(view.container.querySelector('.ura-usage-popover')).not.toBeNull();
    expect(view.getByText('Pay-as-you-go / overflow active')).toBeTruthy();
  });

  test('the lab gallery lists eight states and loads one into the lab', () => {
    const view = render(() => page('usage-meter-lab').playground());
    const gallery = view.container.querySelector('ul[aria-label="Usage meter states"]');
    const cards = gallery?.querySelectorAll(':scope > li') ?? [];
    expect(cards.length).toBe(8);
    expect(view.getByText('Monthly limit active')).toBeTruthy();
    fireEvent.click(view.getByText('Pay-as-you-go API'));
    expect(view.getByText('Unbounded pay-as-you-go')).toBeTruthy();
    fireEvent.click(view.getByText('Monthly 0% → overflow'));
    expect(view.getAllByText('Overflow active').length).toBeGreaterThan(0);
  });
});
