import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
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
});
