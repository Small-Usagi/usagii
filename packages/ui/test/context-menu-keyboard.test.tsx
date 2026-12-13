import { expect, test } from 'bun:test';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from '../src/primitives/overlay';

function menu() {
  return render(() => (
    <ContextMenu open onClose={() => undefined} ariaLabel="Session actions">
      <ContextMenuItem onSelect={() => undefined}>Rename</ContextMenuItem>
      <ContextMenuItem onSelect={() => undefined} disabled>
        Pin
      </ContextMenuItem>
      <ContextMenuSub menuOpen label="Move to">
        <ContextMenuItem onSelect={() => undefined}>Inbox</ContextMenuItem>
        <ContextMenuItem onSelect={() => undefined}>Archive</ContextMenuItem>
      </ContextMenuSub>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => undefined}>Delete</ContextMenuItem>
    </ContextMenu>
  ));
}

test('arrow keys move through enabled rows and wrap', () => {
  menu();
  const rename = screen.getByRole('menuitem', { name: 'Rename' });
  rename.focus();
  fireEvent.keyDown(rename, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toBe('Move to');
  fireEvent.keyDown(document.activeElement as Element, { key: 'End' });
  expect(document.activeElement?.textContent).toBe('Delete');
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(rename);
  fireEvent.keyDown(rename, { key: 'ArrowUp' });
  expect(document.activeElement?.textContent).toBe('Delete');
});

test('ArrowRight focuses the nested menu and ArrowLeft returns to its row', async () => {
  menu();
  const sub = screen.getByRole('menuitem', { name: 'Move to' });
  sub.focus();
  fireEvent.keyDown(sub, { key: 'ArrowRight' });
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Inbox'));
  expect(sub.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toBe('Archive');
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(sub);
  expect(sub.getAttribute('aria-expanded')).toBe('false');
});

test('ArrowRight focuses a nested menu that hover already opened', async () => {
  menu();
  const sub = screen.getByRole('menuitem', { name: 'Move to' });
  fireEvent.pointerEnter(sub);
  await waitFor(() => expect(sub.getAttribute('aria-expanded')).toBe('true'));
  await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Inbox' })).toBeTruthy());
  sub.focus();
  fireEvent.keyDown(sub, { key: 'ArrowRight' });
  expect(document.activeElement?.textContent).toBe('Inbox');
});

test('the pointer leaving keeps a nested menu open while it holds focus', async () => {
  menu();
  const sub = screen.getByRole('menuitem', { name: 'Move to' });
  sub.focus();
  fireEvent.keyDown(sub, { key: 'ArrowRight' });
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Inbox'));
  fireEvent.pointerLeave(sub);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(sub.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement?.textContent).toBe('Inbox');
});

test('focus that moves on before the nested menu shows stays where the user put it', async () => {
  menu();
  const sub = screen.getByRole('menuitem', { name: 'Move to' });
  sub.focus();
  fireEvent.keyDown(sub, { key: 'ArrowRight' });
  fireEvent.keyDown(sub, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toBe('Delete');
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.activeElement?.textContent).toBe('Delete');
});

test('arrow keys on the trigger move focus into a menu opened from the keyboard', () => {
  let trigger: HTMLButtonElement | undefined;
  render(() => (
    <>
      <button ref={trigger} type="button">
        More
      </button>
      <ContextMenu
        open
        onClose={() => undefined}
        ariaLabel="Session actions"
        anchorEl={() => trigger}
      >
        <ContextMenuItem onSelect={() => undefined}>Rename</ContextMenuItem>
        <ContextMenuItem onSelect={() => undefined}>Delete</ContextMenuItem>
      </ContextMenu>
    </>
  ));
  const button = trigger as HTMLButtonElement;
  button.focus();
  fireEvent.keyDown(button, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toBe('Rename');
  button.focus();
  fireEvent.keyDown(button, { key: 'ArrowUp' });
  expect(document.activeElement?.textContent).toBe('Delete');
  button.focus();
  fireEvent.keyDown(button, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(button);
});
