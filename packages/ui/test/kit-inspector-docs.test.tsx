import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { inspectorDocs } from '../src/dev/kit/docs/inspector';
import { KIT_TOOL_CALLS } from '../src/dev/kit/subagent-simulation';

/** The live Explore run shows the tool its running step is using, which the kit changes as it goes. */
const showsExploreTool = (text: string | null): boolean =>
  KIT_TOOL_CALLS.some((call) => (text ?? '').includes(call));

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
    expect(showsExploreTool(view.container.textContent)).toBe(true);
    expect(view.container.textContent).toContain('Report findings');
  });

  test('the Project card and the Subagents card render on their own', async () => {
    const project = render(() => page('project-details-card').playground());
    await waitFor(() => expect(project.container.textContent).toContain('feat/composer-redesign'));
    expect(project.container.textContent).toContain('plan dock above the composer');
    project.unmount();

    const subagents = render(() => page('subagents-list-card').playground());
    await waitFor(() => expect(showsExploreTool(subagents.container.textContent)).toBe(true));
  });

  test('the Project card leads with the status strip, then the timeline', async () => {
    const view = render(() => page('project-details-card').playground());
    const text = () => view.container.textContent ?? '';
    await waitFor(() => expect(text()).toContain('2 uncommitted files'));
    // The uncommitted row opens the changes pane; it doesn't list the files itself.
    expect(text()).not.toContain('Composer.tsx');
    expect(view.getByRole('button', { name: /^Branch: feat\/composer-redesign/ })).toBeTruthy();
    const sync = view.container.querySelector('.ura-git-sync');
    expect(sync?.querySelector('[data-dir="ahead"]')?.textContent).toBe('2');
    expect(sync?.querySelector('[data-dir="behind"]')).toBeNull();
    expect(sync?.getAttribute('aria-label')).toContain('2 ahead');
    expect(view.queryByRole('button', { name: 'Commit changes' })).toBeNull();
    expect(view.getByRole('button', { name: 'Git actions' })).toBeTruthy();
    const timeline = view.container.querySelector('[data-project-timeline]');
    const lanes = [...(timeline?.querySelectorAll('[data-commit-id]') ?? [])].map((node) =>
      node.getAttribute('data-lane'),
    );
    // Uncommitted changes and the two branch commits run on their own lane, then the base line.
    expect(lanes.slice(0, 4)).toEqual(['1', '1', '1', '0']);

    fireEvent.click(view.getByText('Branch not pushed'));
    await waitFor(() =>
      expect(view.container.querySelector('.ura-git-sync')?.getAttribute('aria-label')).toBe(
        'Not pushed',
      ),
    );
    expect(text()).not.toContain('Not pushed');
    expect(text()).not.toContain('uncommitted');
    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    await waitFor(() => expect(view.getByRole('menuitem', { name: /Create PR/ })).toBeTruthy());
    expect(view.queryByRole('menuitem', { name: /Commit changes/ })).toBeNull();
  });
});
