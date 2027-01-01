import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { inspectorDocs } from '../src/dev/kit/docs/inspector';
import { type BackgroundCommand, BackgroundTasksPill } from '../src/features/background';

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
      'background-tasks-pill',
    ]);
    for (const doc of inspectorDocs) {
      expect(doc.section).toBe('workspace');
      expect(doc.guidelines?.doUse.length).toBeGreaterThan(0);
      expect(doc.guidelines?.avoid.length).toBeGreaterThan(0);
    }
  });

  test('the side box shows the project on its feature branch and both subagent runs', async () => {
    const view = render(() => page('inspector-content').playground());
    await waitFor(() => expect(view.container.textContent).toContain('usagii'));
    expect(view.container.textContent).toContain('feat/composer-redesign');
    // A card is closed until it is clicked.
    expect(view.container.textContent).not.toContain('Scan the composer files');
    fireEvent.click(view.getByRole('button', { name: 'Expand Explore' }));
    expect(view.container.textContent).toContain('Scan the composer files');
    fireEvent.click(view.getByRole('button', { name: 'Expand Review' }));
    expect(view.container.textContent).toContain('Report findings');
  });

  test('the Project card and the Subagents card render on their own', async () => {
    const project = render(() => page('project-details-card').playground());
    await waitFor(() => expect(project.container.textContent).toContain('feat/composer-redesign'));
    expect(project.container.textContent).toContain('plan dock above the composer');
    project.unmount();

    const subagents = render(() => page('subagents-list-card').playground());
    await waitFor(() => expect(subagents.container.textContent).toContain('Gemini 2.5 Flash'));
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
    // Uncommitted changes sit on top of the commits.
    const rows = [...(timeline?.querySelectorAll('.ura-commit-row') ?? [])];
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.map((row) => row.getAttribute('data-kind')).indexOf('work')).toBe(0);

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

  test('the header pill sums up background tasks and opens a list of them', async () => {
    const view = render(() => page('background-tasks-pill').playground());
    const pill = await waitFor(() =>
      view.getByRole('button', { name: 'Background tasks: 2 running, 1 failed' }),
    );
    expect(pill.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(pill);
    const rows = await waitFor(() => {
      const found = [...document.body.querySelectorAll('.ura-bg-task')];
      expect(found).toHaveLength(3);
      return found;
    });
    expect(rows.map((row) => row.getAttribute('data-status'))).toEqual([
      'running',
      'running',
      'failed',
    ]);
    expect(
      rows[2]?.querySelector('.ura-bg-task-mark[data-status="failed"]')?.getAttribute('aria-label'),
    ).toBe('Failed');
    expect(rows[2]?.querySelector('.ura-sa-badge')).toBeNull();
    // The failed build opens onto its error; the running ones stay folded.
    expect(rows[2]?.querySelector('.ura-bg-task-output')?.textContent).toContain(
      'could not compile',
    );
    expect(rows[0]?.querySelector('.ura-bg-task-output')).toBeNull();
    // Only running commands can be stopped.
    expect(view.getAllByRole('button', { name: 'Stop command' })).toHaveLength(2);
    expect(view.getAllByRole('button', { name: 'Open in terminal' })).toHaveLength(3);
    // The list scrolls inside a frame with the app's floating scrollbar, at the panel's edge.
    expect(
      document.body.querySelector(
        '.ura-bg-tasks-scroll > .ura-bg-tasks-list.ura-scrollbar-viewport',
      ),
    ).not.toBeNull();
    expect(
      document.body.querySelector('.ura-bg-tasks-scroll > .ura-scrollbar-track'),
    ).not.toBeNull();
    // The list has no footer row any more.
    expect(view.queryByRole('button', { name: /^Open terminal$/ })).toBeNull();

    const first = rows[0] as HTMLElement;
    const toggle = first.querySelector('button[aria-expanded]') as HTMLButtonElement;
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'));
    expect(first.querySelector('.ura-bg-task-output')?.textContent).toContain('ready in 412 ms');

    fireEvent.click(view.getAllByRole('button', { name: 'Stop command' })[0] as HTMLElement);
    await waitFor(() => expect(first.getAttribute('data-status')).toBe('stopped'));
    // A stopped task shows its mark where the Stop button was.
    expect(
      first.querySelector('.ura-bg-task-mark[data-status="stopped"]')?.getAttribute('aria-label'),
    ).toBe('Stopped');
    expect(
      view.getByRole('button', { name: 'Background tasks: 1 running, 1 failed' }),
    ).toBeTruthy();
  });

  test('an output box fades its top only once it is scrolled down', async () => {
    const view = render(() => page('background-tasks-pill').playground());
    fireEvent.click(
      await waitFor(() =>
        view.getByRole('button', { name: 'Background tasks: 2 running, 1 failed' }),
      ),
    );
    const box = await waitFor(() => {
      const found = document.body.querySelector(
        '.ura-bg-task[data-status="failed"] .ura-bg-task-output',
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    box.scrollTop = 0;
    fireEvent.scroll(box);
    await waitFor(() => expect(box.getAttribute('data-fade-top')).toBeNull());
    Object.defineProperty(box, 'scrollTop', { configurable: true, value: 24 });
    fireEvent.scroll(box);
    await waitFor(() => expect(box.getAttribute('data-fade-top')).toBe('true'));
  });

  test('an output box keeps what the reader scrolled to when new lines arrive', async () => {
    const base: BackgroundCommand = {
      id: 'dev',
      command: 'bun run dev',
      status: 'running',
      startedAt: Date.now() - 5000,
      output: ['one', 'two'],
    };
    const [cmd, setCmd] = createSignal<BackgroundCommand>(base);
    render(() => <BackgroundTasksPill commands={[cmd()]} defaultOpen />);
    const toggle = await waitFor(() => {
      const found = document.body.querySelector('.ura-bg-task button[aria-expanded]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(toggle);
    const box = await waitFor(() => {
      const found = document.body.querySelector('.ura-bg-task-output');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    let top = 100;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 100 });
    Object.defineProperty(box, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    top = 0;
    fireEvent.scroll(box);
    // Scrolled up: new lines wait, so the lines being read stay put.
    setCmd({ ...base, output: ['one', 'two', 'three'] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(box.textContent).toContain('one');
    expect(box.textContent).not.toContain('three');
    expect(top).toBe(0);
    // Back at the end, it catches up and follows again.
    top = 100;
    fireEvent.scroll(box);
    await waitFor(() => expect(box.textContent).toContain('three'));
    setCmd({ ...base, output: ['one', 'two', 'three', 'four'] });
    await waitFor(() => expect(box.textContent).toContain('four'));
    expect(top).toBe(200);
  });

  test('Escape from inside the list puts focus back on the pill', async () => {
    const cmd: BackgroundCommand = {
      id: 'dev',
      command: 'bun run dev',
      status: 'running',
      startedAt: Date.now() - 5000,
      output: ['ready'],
    };
    const view = render(() => <BackgroundTasksPill commands={[cmd]} defaultOpen />);
    const row = await waitFor(() => {
      const found = document.body.querySelector('.ura-bg-task button[aria-expanded]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    row.focus();
    fireEvent.keyDown(row, { key: 'Escape' });
    const trigger = view.container.querySelector('[data-background-tasks="true"] button');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test('the header pill hides itself with nothing to list', async () => {
    const view = render(() => page('background-tasks-pill').playground());
    await waitFor(() =>
      expect(view.container.querySelector('[data-background-tasks="true"]')).not.toBeNull(),
    );
    fireEvent.click(view.getByRole('button', { name: 'None' }));
    await waitFor(() =>
      expect(view.container.querySelector('[data-background-tasks="true"]')).toBeNull(),
    );
  });

  test('with nothing running or failed the pill says how many finished', async () => {
    const view = render(() => page('background-tasks-pill').playground());
    fireEvent.click(view.getByRole('button', { name: 'All finished' }));
    await waitFor(() =>
      expect(view.getByRole('button', { name: 'Background tasks: 1 failed' })).toBeTruthy(),
    );
  });

  test('the side box no longer holds background tasks', async () => {
    const view = render(() => page('inspector-content').playground());
    await waitFor(() => expect(view.container.textContent).toContain('Subagents'));
    expect(view.container.querySelector('.ura-bg-task')).toBeNull();
  });

  test('a command that fails while shown opens onto its output, and stays folded once closed', async () => {
    const base: BackgroundCommand = {
      id: 'build',
      command: 'cargo build',
      status: 'running',
      startedAt: Date.now() - 5000,
      output: ['Compiling usagii'],
    };
    const [cmd, setCmd] = createSignal<BackgroundCommand>(base);
    render(() => <BackgroundTasksPill commands={[cmd()]} defaultOpen />);
    const toggle = (): HTMLElement =>
      document.body.querySelector('.ura-bg-task button[aria-expanded]') as HTMLElement;
    await waitFor(() => expect(toggle()).not.toBeNull());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    setCmd({
      ...base,
      status: 'failed',
      finishedAt: Date.now(),
      exitCode: 101,
      output: ['error[E0425]'],
    });
    await waitFor(() => expect(toggle().getAttribute('aria-expanded')).toBe('true'));
    fireEvent.click(toggle());
    setCmd({ ...cmd(), output: ['error[E0425]', 'aborting'] });
    await waitFor(() =>
      expect(document.body.querySelector('.ura-bg-task')?.getAttribute('data-status')).toBe(
        'failed',
      ),
    );
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });
});
