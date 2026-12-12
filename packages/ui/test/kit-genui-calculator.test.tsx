import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { genuiDocs } from '../src/dev/kit/docs/genui';
import { createI18n } from '../src/i18n/catalog';

afterEach(() => cleanup());

describe('kit Calculator page', () => {
  test('renders the estimator with live figures from its $variables', () => {
    const entry = genuiDocs.find((doc) => doc.id === 'genui-calculator');
    if (!entry) throw new Error('missing genui-calculator page');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>{entry.playground()}</PrimitiveI18nProvider>
    ));
    expect(view.getByText('Monthly API Cost Estimator')).toBeTruthy();
    expect(view.getByText('$128')).toBeTruthy();
    expect(view.getByText('$10.65')).toBeTruthy();
    expect(view.getByText('−$52')).toBeTruthy();
    expect(view.getByText('$52 (29%)')).toBeTruthy();
    expect(view.getByText('Active engineers')).toBeTruthy();
    expect(view.getByText('($seats)', { exact: false })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Flash ($0.75/M)' })).toBeTruthy();
  });
});
