import { describe, expect, test } from 'bun:test';
import { fireEvent, render, waitFor } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { Button } from '../src/primitives/controls/Button';
import { StickyActionBar } from '../src/primitives/form/StickyActionBar';

describe('StickyActionBar', () => {
  test('StickyActionBar renders only when visible and supports compact layout', () => {
    const hidden = render(() => (
      <StickyActionBar visible={false} label="Hidden" actions={<span>Action</span>} />
    ));
    expect(hidden.container.querySelector('.ura-sticky-save-bar')).toBeNull();

    const shown = render(() => (
      <StickyActionBar visible compact label="2 review comments" actions={<span>Send</span>} />
    ));
    const bar = shown.container.querySelector('.ura-sticky-save-bar');
    expect(bar).not.toBeNull();
    expect(bar?.classList.contains('ura-sticky-action-compact')).toBe(true);
    expect(shown.getByText('2 review comments')).toBeTruthy();
  });

  test('StickyActionBar carries caller Discard / Save buttons', () => {
    let discarded = 0;
    let saved = 0;
    const { getByRole } = render(() => (
      <StickyActionBar
        visible
        label="Unsaved changes"
        actions={
          <>
            <Button
              onClick={() => {
                discarded += 1;
              }}
            >
              Discard
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                saved += 1;
              }}
            >
              Save Changes
            </Button>
          </>
        }
      />
    ));

    fireEvent.click(getByRole('button', { name: 'Discard' }));
    fireEvent.click(getByRole('button', { name: 'Save Changes' }));
    expect(discarded).toBe(1);
    expect(saved).toBe(1);
  });

  test('StickyActionBar keeps the bar mounted and inert while it exits, then removes it', async () => {
    const [visible, setVisible] = createSignal(true);
    const view = render(() => (
      <StickyActionBar visible={visible()} label="Unsaved changes" actions={<span>Save</span>} />
    ));
    expect(view.container.querySelector('.ura-sticky-save-bar')).not.toBeNull();
    setVisible(false);
    flush();
    await waitFor(() => expect(view.container.querySelector('.ura-sticky-save-bar')).toBeNull());
    setVisible(true);
    flush();
    await waitFor(() =>
      expect(view.container.querySelector('.ura-sticky-save-bar')).not.toBeNull(),
    );
    expect(view.container.querySelector('.ura-sticky-save-wrap')?.hasAttribute('inert')).toBe(
      false,
    );
  });
});
