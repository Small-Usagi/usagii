import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { GenUiSecretInput } from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import { Button } from '../src/primitives/controls';
import { Input } from '../src/primitives/controls/Input';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(() => cleanup());

const withI18n = (node: () => unknown) => () => (
  <PrimitiveI18nProvider i18n={createI18n('en')}>{node() as never}</PrimitiveI18nProvider>
);

describe('secret entry polish', () => {
  test('a revealable password Input toggles between hidden and shown', () => {
    const view = render(
      withI18n(() => (
        <Input label="Secret" type="password" revealable value="sk_test_123" onInput={() => {}} />
      )),
    );
    const field = view.getByLabelText('Secret') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.click(view.getByRole('button', { name: 'Show password' }));
    expect(field.type).toBe('text');
    fireEvent.click(view.getByRole('button', { name: 'Hide password' }));
    expect(field.type).toBe('password');
  });

  test('a plain password Input has no eye button', () => {
    const view = render(
      withI18n(() => <Input label="Secret" type="password" value="" onInput={() => {}} />),
    );
    expect(view.queryByRole('button', { name: 'Show password' })).toBeNull();
  });

  test('a loading Button keeps its wait note for screen readers only', () => {
    const view = render(withI18n(() => <Button loading>Submitting…</Button>));
    const note = view.getByRole('status');
    expect(note.closest('.sr-only')).not.toBeNull();
  });

  test('while the secure prompt is open the block says so instead of Submitting', () => {
    const view = render(
      withI18n(() => (
        <GenUiSecretInput
          title="Staging Stripe API Key"
          envVar="STRIPE_SECRET_KEY"
          status="ready"
          turnActive={false}
          requestSecret={() => new Promise<string | null>(() => {})}
          onSubmit={async () => {}}
        />
      )),
    );
    fireEvent.click(view.getByRole('button', { name: /secure prompt/ }));
    expect(view.getByText('Secure prompt open')).toBeTruthy();
    expect(view.getByText('Waiting for prompt…')).toBeTruthy();
    expect(view.queryByText('Submitting…')).toBeNull();
  });
});
