import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { IconPillMenu } from '../src/components/chat/composer/IconPillMenu';

afterEach(cleanup);

describe('IconPillMenu', () => {
  test('field trigger names the chosen option and opens the same menu', () => {
    const [value, setValue] = createSignal<'ask' | 'full'>('ask');
    const view = render(() => (
      <IconPillMenu<'ask' | 'full'>
        triggerMode="field"
        icon={<i />}
        label="Permissions"
        sectionLabel="Permissions"
        placement="down"
        align="end"
        value={value()}
        options={[
          { value: 'full', label: 'Full access' },
          { value: 'ask', label: 'Ask on writes' },
        ]}
        onChange={setValue}
      />
    ));
    const trigger = view.getByRole('button', { name: 'Permissions' });
    expect(trigger.textContent).toBe('Ask on writes');
    fireEvent.click(trigger);
    fireEvent.click(view.getByRole('menuitemradio', { name: 'Full access' }));
    expect(trigger.textContent).toBe('Full access');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
