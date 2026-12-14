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
      'attach-picker',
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

  test('the trigger demo opens the ! menu with workspace context rows', async () => {
    const view = render(() => byId('composer-trigger-popover').playground());
    fireEvent.click(view.getByRole('button', { name: 'Type !' }));
    flush();
    await waitFor(() =>
      expect(document.body.querySelector('[data-command-item="w-diff"]')).toBeTruthy(),
    );
    expect(document.body.querySelector('[data-command-item="a-explore"]')).toBeNull();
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
