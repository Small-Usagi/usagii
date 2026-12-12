import './setup-dom';
import { describe, expect, it } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { genuiDocs } from '../src/dev/kit/docs/genui';

describe('kit GenUI Table page', () => {
  const doc = genuiDocs.find((d) => d.id === 'genui-table');

  it('pages and sorts the sortable playground', () => {
    expect(doc).toBeDefined();
    if (!doc) throw new Error('missing genui-table page');
    const view = render(() => doc.playground());
    expect(view.getByText('Sortable')).toBeTruthy();
    expect(view.getByText('test:core')).toBeTruthy();
    expect(view.queryByText('test:engine')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: /Duration/ }));
    fireEvent.click(view.getByRole('button', { name: /Duration/ }));
    expect(view.getByText('test:e2e')).toBeTruthy();
  });

  it('keeps the static example headers plain', () => {
    const example = doc?.examples?.find((e) => e.title.startsWith('Static'));
    if (!example) throw new Error('missing static example');
    const view = render(() => example.render());
    expect(view.getByText('--ura-radius-pill')).toBeTruthy();
    expect(view.queryByRole('button', { name: /Radius Token/ })).toBeNull();
    expect(view.queryByText('Sortable')).toBeNull();
  });
});
