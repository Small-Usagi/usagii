import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { Composer } from '../src/components/chat/Composer';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createOrderedDraft, insertTextAt, toPlainPrompt } from '../src/lib/ordered-draft';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

afterEach(() => cleanup());

const newSession = () =>
  createChatSession(
    createEngineIpc(async () => {
      throw new Error('no engine');
    }),
  );

/** Opens the attach picker on its commands tab and picks `/<command>`. */
async function pickCommand(view: ReturnType<typeof render>, command: string) {
  fireEvent.click(view.getByRole('button', { name: 'Attach context' }));
  const tabs = await view.findByRole('group', { name: 'Attach from' });
  const commandsTab = [...tabs.querySelectorAll<HTMLElement>('button')].find(
    (el) => el.textContent === '/',
  );
  if (!commandsTab) throw new Error('missing commands tab');
  fireEvent.click(commandsTab);
  const row = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-attach-rows] [aria-label="/${command}"]`);
    if (!el) throw new Error(`missing /${command}`);
    return el;
  });
  fireEvent.click(row);
}

describe('commands picked from the attach picker (PR 9, round 4)', () => {
  test('cancelling the arguments bar puts the draft text back', async () => {
    const runs: string[] = [];
    const slashCommands = createSlashCommandRegistry([
      {
        id: 'scan',
        command: 'scan',
        group: { id: 'commands', label: () => 'Commands' },
        argumentsSchema: [{ name: 'depth', default: 'shallow' }],
        run: ({ text }) => {
          runs.push(text);
        },
      },
    ]);
    const session = newSession();
    session.updateCurrentDraft(() => insertTextAt(createOrderedDraft(''), 'keep this'));
    const view = render(() => <Composer session={session} slashCommands={slashCommands} />);
    await pickCommand(view, 'scan');
    await waitFor(() =>
      expect(view.container.querySelector('[data-arguments-bar="scan"]')).not.toBeNull(),
    );
    expect(toPlainPrompt(session.currentDraft()).trim()).toBe('/scan');
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(toPlainPrompt(session.currentDraft())).toBe('keep this');
    expect(runs).toEqual([]);
  });

  test('Rewind from the picker leaves the draft as it is', async () => {
    const rewound: string[] = [];
    const reg = createSlashCommandRegistry();
    const session = newSession();
    session.updateCurrentDraft(() => insertTextAt(createOrderedDraft(''), 'half-written note'));
    const view = render(() => (
      <Composer
        session={session}
        slashCommands={reg}
        onRewindTurn={(turnId) => {
          rewound.push(turnId);
        }}
      />
    ));
    await pickCommand(view, 'rewind');
    expect(toPlainPrompt(session.currentDraft())).toBe('half-written note');
  });

  test("one project's arguments bar closes when another project's blank draft opens", async () => {
    const runs: string[] = [];
    const slashCommands = createSlashCommandRegistry([
      {
        id: 'scan',
        command: 'scan',
        group: { id: 'commands', label: () => 'Commands' },
        argumentsSchema: [{ name: 'depth', default: 'shallow' }],
        run: ({ text }) => {
          runs.push(text);
        },
      },
    ]);
    const session = newSession();
    session.startNewSession('project-a');
    const view = render(() => <Composer session={session} slashCommands={slashCommands} />);
    await pickCommand(view, 'scan');
    await waitFor(() =>
      expect(view.container.querySelector('[data-arguments-bar="scan"]')).not.toBeNull(),
    );
    session.startNewSession('project-b');
    await waitFor(() =>
      expect(view.container.querySelector('[data-arguments-bar="scan"]')).toBeNull(),
    );
    expect(runs).toEqual([]);
  });
});
