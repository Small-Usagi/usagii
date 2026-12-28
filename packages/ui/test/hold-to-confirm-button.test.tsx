import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { HoldToConfirmButton } from '../src/primitives/controls/HoldToConfirmButton';
import { holdButton } from './helpers/hold-button';

describe('HoldToConfirmButton', () => {
  afterEach(() => cleanup());

  test('HoldToConfirmButton primitive renders invisible grid sizers and respects early release', () => {
    let confirmed = 0;
    let canceled = 0;
    const { getByRole } = render(() => (
      <HoldToConfirmButton
        label="Hold to delete"
        holdingLabel="Keep holding…"
        confirmedLabel="Deleted"
        durationMs={600}
        onConfirm={() => (confirmed += 1)}
        onCancel={() => (canceled += 1)}
      />
    ));
    const btn = getByRole('button', { name: 'Hold to delete' });
    expect(btn.querySelectorAll('.ura-hold-sizer').length).toBe(3);

    holdButton(btn, 200, true);
    expect(confirmed).toBe(0);
    expect(canceled).toBe(1);

    holdButton(btn, 800);
    expect(confirmed).toBe(1);
    expect(btn.getAttribute('data-confirmed')).toBe('true');
  });

  test('HoldToConfirmButton shows only its icon and a loader ring with iconOnly', () => {
    const view = render(() => (
      <HoldToConfirmButton
        iconOnly="circle"
        label="Hold to delete"
        icon={<i />}
        onConfirm={() => true}
      />
    ));
    const button = view.getByRole('button', { name: 'Hold to delete' });
    expect(button.textContent).toBe('');
    expect(button.getAttribute('title')).toBe('Hold to delete');
    expect(button.querySelector('.ura-hold-ring > rect')).toBeTruthy();
    expect(button.querySelector('.ura-hold-fill-layer')).toBeNull();
  });

  test('HoldToConfirmButton resets to idle when onConfirm returns false', () => {
    let calls = 0;
    const { getByRole } = render(() => (
      <HoldToConfirmButton
        label="Hold to delete"
        durationMs={400}
        onConfirm={() => {
          calls += 1;
          return false;
        }}
      />
    ));
    const btn = getByRole('button', { name: 'Hold to delete' });
    holdButton(btn, 600);
    expect(calls).toBe(1);
    expect(btn.getAttribute('data-confirmed')).toBe('false');
    // Can be held again immediately since it reset to idle.
    holdButton(btn, 600);
    expect(calls).toBe(2);
  });
});
