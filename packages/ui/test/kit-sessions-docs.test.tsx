import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import { sessionsDocs } from '../src/dev/kit/docs/sessions';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const entry = sessionsDocs[0];
if (!entry) throw new Error('missing kit page thread-sidebar');

describe('kit sessions page', () => {
  test('documents ThreadSidebar under Workspace Panes and DraftTargetBar under Composer', () => {
    expect(sessionsDocs.map((doc) => doc.id)).toEqual(['thread-sidebar', 'draft-target-bar']);
    expect(entry.section).toBe('workspace');
    expect(sessionsDocs[1]?.section).toBe('chat');
  });

  test('the playground groups the sample chats under their projects and keeps other stored entries', () => {
    window.localStorage.setItem('usagii.threadProjects', JSON.stringify({ real: 'mine' }));
    const view = render(() => entry.playground());
    const stored = JSON.parse(window.localStorage.getItem('usagii.threadProjects') ?? '{}');
    expect(stored.real).toBe('mine');
    expect(stored['kit-composer']).toBe('kit-usagii');

    expect(view.getByRole('button', { name: /Composer and model picker redesign/ })).toBeTruthy();
    expect(view.getByRole('button', { name: /Release checklist/ })).toBeTruthy();
    expect(view.queryByRole('button', { name: /Old CI timeout investigation/ })).toBeNull();
  });

  test('archiving a chat takes it out of the list', async () => {
    const view = render(() => entry.playground());
    const row = view
      .getByRole('button', { name: /Quick question about Solid effects/ })
      .closest('li');
    if (!row) throw new Error('missing row');
    fireEvent.click(
      within(row as HTMLElement).getByRole('button', { name: 'More session actions' }),
    );
    const archive = await waitFor(() => view.getByRole('menuitem', { name: /Archive/ }));
    fireEvent.click(archive);
    await waitFor(() =>
      expect(view.queryByRole('button', { name: /Quick question about Solid effects/ })).toBeNull(),
    );
  });
});
