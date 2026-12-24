import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { AttachmentChip } from '../src/primitives/controls/AttachmentChip';

describe('<AttachmentChip />', () => {
  afterEach(() => cleanup());

  test('one pill with the icon, the name and an X that removes it', () => {
    const removed: string[] = [];
    const { container } = render(() => (
      <AttachmentChip
        icon={<svg data-testid="icon" aria-hidden="true" />}
        label="design-spec.md"
        onRemove={() => removed.push('x')}
        removeLabel="Remove design-spec.md"
      />
    ));
    const chip = container.querySelector('.ura-chat-ref-chip');
    expect(chip?.querySelector('.ura-chat-ref-chip-label')?.textContent).toBe('design-spec.md');
    fireEvent.click(screen.getByRole('button', { name: 'Remove design-spec.md' }));
    expect(removed).toEqual(['x']);
  });

  test('pressing the chip opens its preview, and pressing again closes it', () => {
    render(() => (
      <AttachmentChip
        label="#191 Smooth wave"
        previewLabel="Preview #191"
        preview={{ kind: 'Pull request', title: 'Smooth harness wave', meta: ['Open'] }}
      />
    ));
    const button = screen.getByRole('button', { name: 'Preview #191' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    flush();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Pull request');
    expect(dialog?.textContent).toContain('Smooth harness wave');
    fireEvent.click(button);
    flush();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  test('without a preview or open, the label is plain text and data attributes land on the chip', () => {
    const { container } = render(() => (
      <AttachmentChip label="#77" data={{ 'data-failed': 'true' }} />
    ));
    const chip = container.querySelector('.ura-chat-ref-chip');
    expect(chip?.getAttribute('data-failed')).toBe('true');
    expect(container.querySelector('button')).toBeNull();
  });
});
