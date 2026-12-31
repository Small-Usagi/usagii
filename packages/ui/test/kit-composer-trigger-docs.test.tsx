import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { composerTriggerDocs } from '../src/dev/kit/docs/composerTriggers';

afterEach(() => {
  cleanup();
});

const byId = (id: string) => {
  const entry = composerTriggerDocs.find((doc) => doc.id === id);
  if (!entry) throw new Error(`missing kit page ${id}`);
  return entry;
};

describe('kit composer trigger pages', () => {
  test('documents the composer trigger components and the command list', () => {
    expect(composerTriggerDocs.map((doc) => doc.id)).toEqual([
      'composer-trigger-popover',
      'composer-attach-menu',
      'composer-arguments-bar',
      'queued-follow-up-strip',
      'pending-steers-list',
      'command',
      'command-palette',
    ]);
    for (const doc of composerTriggerDocs) {
      expect(doc.guidelines === undefined || doc.guidelines.doUse.length > 0).toBe(true);
      expect(doc.props?.length ?? 0).toBeGreaterThan(0);
    }
  });

  test('every playground renders', () => {
    for (const doc of composerTriggerDocs) {
      const view = render(() => doc.playground());
      expect(view.container.textContent?.length ?? 0).toBeGreaterThan(0);
      cleanup();
    }
  });

  test('the trigger demo opens the @ menu with files and kinds of context', async () => {
    const view = render(() => byId('composer-trigger-popover').playground());
    fireEvent.click(view.getByRole('button', { name: 'Type @' }));
    flush();
    await waitFor(() =>
      expect(document.body.querySelector('[data-command-item="w-diff"]')).toBeTruthy(),
    );
    expect(document.body.querySelector('[data-command-item="s-tests"]')).toBeNull();
  });

  test('the trigger demo menu works from the keyboard', async () => {
    const view = render(() => byId('composer-trigger-popover').playground());
    const button = view.getByRole('button', { name: 'Type @' });
    fireEvent.click(button);
    flush();
    // A menu from an earlier test can still be closing, so read the newest row.
    const row = (id: string) =>
      [...document.body.querySelectorAll(`[data-command-item="${id}"]`)].at(-1);
    await waitFor(() => expect(row('w-auth')?.getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    flush();
    await waitFor(() => expect(row('w-diff')?.getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    flush();
    // ArrowUp from the first row wraps to the last.
    await waitFor(() => expect(row('w-docs')?.getAttribute('aria-selected')).toBe('true'));
    // The last row is not available, so Enter on it does nothing; the one before it is picked.
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    flush();
    await waitFor(() => expect(row('a-agent')?.getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(button, { key: 'Enter' });
    flush();
    await waitFor(() => expect(view.getByText('Picked @agent:')).toBeTruthy());
  });

  test('Enter on a disabled trigger row is cancelled and keeps the menu open', async () => {
    const view = render(() => byId('composer-trigger-popover').playground());
    const button = view.getByRole('button', { name: 'Type @' });
    fireEvent.click(button);
    flush();
    const row = (id: string) =>
      [...document.body.querySelectorAll(`[data-command-item="${id}"]`)].at(-1);
    await waitFor(() => expect(row('w-auth')?.getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    flush();
    await waitFor(() => expect(row('w-docs')?.getAttribute('aria-selected')).toBe('true'));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    button.dispatchEvent(enter);
    flush();
    expect(enter.defaultPrevented).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(view.queryByText(/^Picked/)).toBeNull();
  });

  test('the @ tabs demo switches with Tab, keeps the typed text and attaches with Enter', async () => {
    const example = byId('composer-trigger-popover').examples?.[0];
    if (!example) throw new Error('missing example');
    const view = render(() => example.render());
    const field = view.getByRole('textbox') as HTMLInputElement;
    const refs = () =>
      [...document.body.querySelectorAll('[data-trigger-menu="@"]')]
        .at(-1)
        ?.querySelectorAll('[data-trigger-ref]');
    const shown = () => [...(refs() ?? [])].map((el) => el.getAttribute('data-trigger-ref'));
    await waitFor(() => expect(shown()[0]).toBe('@file:src/auth/login.ts'));
    fireEvent.keyDown(field, { key: 'Tab' });
    fireEvent.keyDown(field, { key: 'Tab' });
    await waitFor(() =>
      expect(shown()).toEqual([
        '@diff',
        '@staged',
        '@commit:a1b2c3d4e5f6',
        '@commit:b7c8d9e0f1a2',
        '@branch:dev',
        '@branch:feat/login',
      ]),
    );
    expect(field.value).toBe('Look at @');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(view.getByText('Attached @diff')).toBeTruthy());
    expect(field.value).toBe('Look at @diff ');
  });

  test('the arguments demo runs with the default for a cleared field', async () => {
    const view = render(() => byId('composer-arguments-bar').playground());
    const inputs = view.container.querySelectorAll('input');
    const [number, focus] = [inputs[0], inputs[1]];
    if (!number || !focus) throw new Error('missing argument fields');
    fireEvent.input(number, { target: { value: '91' } });
    fireEvent.input(focus, { target: { value: '' } });
    flush();
    fireEvent.click(view.getByRole('button', { name: /Run/ }));
    await waitFor(() => expect(view.getByText(/"focus":"tests"/)).toBeTruthy());
    expect(view.getByText(/"number":"91"/)).toBeTruthy();
  });

  test('the queued strip demo drops an item when it is cancelled', async () => {
    const view = render(() => byId('queued-follow-up-strip').playground());
    expect(view.getByText(/Then add a test for the redirect/)).toBeTruthy();
    const cancel = view.getAllByTitle('Delete follow-up')[0];
    if (!cancel) throw new Error('missing cancel button');
    fireEvent.click(cancel);
    await waitFor(() => expect(view.queryByText(/Then add a test for the redirect/)).toBeNull());
  });
});
