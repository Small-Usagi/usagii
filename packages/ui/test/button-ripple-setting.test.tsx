import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { appearanceSettingsSchema, DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { GlobalGlassTooltip } from '../src/components/primitives/shared';
import { Button } from '../src/primitives';

function pressButton(): HTMLElement {
  const view = render(() => (
    <>
      <GlobalGlassTooltip />
      <Button>Save</Button>
    </>
  ));
  const button = view.getByRole('button', { name: 'Save' });
  button.getBoundingClientRect = () =>
    ({ x: 0, y: 0, left: 0, top: 0, right: 80, bottom: 28, width: 80, height: 28 }) as DOMRect;
  fireEvent.pointerDown(button, { clientX: 10, clientY: 10 });
  return button;
}

describe('button ripple setting', () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute('data-button-ripple');
    for (const ring of document.querySelectorAll('.ura-kinetic-ring')) ring.remove();
  });

  test('is off by default in appearance settings', () => {
    expect(DEFAULT_APPEARANCE_SETTINGS.buttonRipple).toBe(false);
    expect(
      appearanceSettingsSchema.parse({ ...DEFAULT_APPEARANCE_SETTINGS, buttonRipple: undefined })
        .buttonRipple,
    ).toBe(false);
  });

  test('spawns no click ring unless the root opts in', () => {
    pressButton();
    expect(document.querySelectorAll('.ura-kinetic-ring').length).toBe(0);
  });

  test('spawns a click ring when the root carries data-button-ripple', () => {
    document.documentElement.setAttribute('data-button-ripple', 'true');
    pressButton();
    expect(document.querySelectorAll('.ura-kinetic-ring').length).toBe(1);
  });
});
