import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { genuiDocs } from '../src/dev/kit/docs/genui';
import { createI18n } from '../src/i18n/catalog';

afterEach(() => cleanup());

describe('kit Calculator page', () => {
  test('renders the estimator with live read-outs from its $variables', () => {
    const entry = genuiDocs.find((doc) => doc.id === 'genui-calculator');
    if (!entry) throw new Error('missing genui-calculator page');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>{entry.playground()}</PrimitiveI18nProvider>
    ));
    expect(view.getByText('Monthly API Cost Estimator')).toBeTruthy();
    expect(view.getByText('Est. monthly $128')).toBeTruthy();
    expect(view.getByText('Per developer $10.65')).toBeTruthy();
    expect(view.getByText('Cache saves $52')).toBeTruthy();
    expect(view.getByText('Active engineers')).toBeTruthy();
    expect(view.getByText('($tokens)', { exact: false })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Flash ($0.75/M)' })).toBeTruthy();
    expect(view.getAllByRole('progressbar')).toHaveLength(2);

    fireEvent.click(view.getByRole('checkbox', { name: 'Use the frozen prefix cache' }));
    expect(view.getByText('Est. monthly $180')).toBeTruthy();
    expect(view.getByText('Cache saves $0')).toBeTruthy();
  });
});
