import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { inspectorDocs } from '../src/dev/kit/docs/inspector';

afterEach(() => cleanup());

const page = (id: string) => {
  const entry = inspectorDocs.find((doc) => doc.id === id);
  if (!entry) throw new Error(`missing kit page ${id}`);
  return entry;
};

describe('kit Inspector pages', () => {
  test('documents the side box and both of its cards under layout', () => {
    expect(inspectorDocs.map((doc) => doc.id)).toEqual([
      'inspector-content',
      'project-details-card',
      'subagents-list-card',
    ]);
    for (const doc of inspectorDocs) {
      expect(doc.section).toBe('layout');
      expect(doc.guidelines?.doUse.length).toBeGreaterThan(0);
      expect(doc.guidelines?.avoid.length).toBeGreaterThan(0);
    }
  });

  test('the side box shows the project on its feature branch and both subagent runs', async () => {
    const view = render(() => page('inspector-content').playground());
    await waitFor(() => expect(view.container.textContent).toContain('usagii'));
    expect(view.container.textContent).toContain('feat/composer-redesign');
    expect(view.container.textContent).toContain('Read the plan state');
    expect(view.container.textContent).toContain('Report findings');
  });

  test('the Project card and the Subagents card render on their own', async () => {
    const project = render(() => page('project-details-card').playground());
    await waitFor(() => expect(project.container.textContent).toContain('feat/composer-redesign'));
    expect(project.container.textContent).toContain('plan dock above the composer');
    project.unmount();

    const subagents = render(() => page('subagents-list-card').playground());
    await waitFor(() =>
      expect(subagents.container.textContent).toContain('Scan the composer files'),
    );
  });

  test('the Project card leads with the status strip, one next step and the timeline', async () => {
    const view = render(() => page('project-details-card').playground());
    const text = () => view.container.textContent ?? '';
    await waitFor(() => expect(text()).toContain('Uncommitted changes · 2 files'));
    // The top dot starts open, so the changed files show without a click.
    expect(text()).toContain('Composer.tsx');
    expect(view.getByRole('button', { name: /^Branch: feat\/composer-redesign/ })).toBeTruthy();
    expect(text()).toContain('↑2 ↓0');
    expect(view.getByRole('button', { name: 'Commit changes' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Create PR' })).toBeNull();
    const timeline = view.container.querySelector('[data-project-timeline]');
    const kinds = [...(timeline?.querySelectorAll('[data-tl-kind]') ?? [])].map((node) =>
      node.getAttribute('data-tl-kind'),
    );
    expect(kinds.slice(0, 4)).toEqual(['uncommitted', 'branch', 'branch', 'fork']);

    fireEvent.click(view.getByText('Branch not pushed'));
    await waitFor(() => expect(view.queryByRole('button', { name: 'Create PR' })).not.toBeNull());
    expect(text()).toContain('Not pushed');
    expect(text()).not.toContain('Uncommitted changes');

    fireEvent.click(view.getByText('On dev, up to date'));
    await waitFor(() => expect(text()).toContain('Up to date'));
    expect(view.queryByRole('button', { name: 'Create PR' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Commit changes' })).toBeNull();
  });
});
