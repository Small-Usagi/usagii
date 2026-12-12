import './setup-dom';
import { describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { ComponentKitShowcase } from '../src/dev/ComponentKitShowcase';
import { GenUiSecretInput } from '../src/features/genui';

describe('GenUiSecretInput', () => {
  test('uses a host-supplied requestSecret and submits only its reference', async () => {
    const requestSecret = mock(async () => 'genui:abc');
    const submitted: unknown[] = [];
    const view = render(() => (
      <GenUiSecretInput
        title="Staging Stripe API Key"
        envVar="STRIPE_SECRET_KEY"
        placeholder="sk_test_…"
        status="ready"
        turnActive={false}
        requestSecret={requestSecret}
        onSubmit={async (value) => {
          submitted.push(value);
        }}
      />
    ));
    expect(view.container.textContent).toContain('Ephemeral · Never logged');
    expect(view.container.textContent).not.toContain('Warning:');
    fireEvent.click(view.container.querySelector('.ura-masked-field-trigger') as HTMLElement);
    await waitFor(() =>
      expect(submitted).toEqual([{ inputRef: 'genui:abc', envVar: 'STRIPE_SECRET_KEY' }]),
    );
    expect(requestSecret).toHaveBeenCalledTimes(1);
    cleanup();
  });

  test('shows a failed prompt as an inline alert', async () => {
    const view = render(() => (
      <GenUiSecretInput
        title="Key"
        status="ready"
        turnActive={false}
        requestSecret={async () => {
          throw new Error('no native prompt');
        }}
        onSubmit={async () => {}}
      />
    ));
    fireEvent.click(view.container.querySelector('.ura-masked-field-trigger') as HTMLElement);
    await waitFor(() =>
      expect(view.getByRole('alert').textContent).toContain('Could not submit the secret'),
    );
    cleanup();
  });

  test('kit page stand-in prompt lets the flow be tried end to end', async () => {
    window.location.hash = '#genui-secret-input';
    const view = render(() => <ComponentKitShowcase />);
    flush();
    fireEvent.click(view.container.querySelector('.ura-masked-field-trigger') as HTMLElement);
    const field = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="password"]');
      expect(el).toBeTruthy();
      return el as HTMLInputElement;
    });
    fireEvent.input(field, { target: { value: 'sk_test_demo' } });
    flush();
    const ok = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'OK',
    );
    fireEvent.click(ok as HTMLButtonElement);
    await waitFor(() =>
      expect(view.container.querySelector('[data-secret-redacted="true"]')).toBeTruthy(),
    );
    expect(document.body.textContent).not.toContain('sk_test_demo');
    cleanup();
  });
});
