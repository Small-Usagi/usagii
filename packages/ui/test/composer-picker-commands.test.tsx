import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { Composer } from '../src/components/chat/Composer';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { toPlainPrompt } from '../src/lib/ordered-draft';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

afterEach(() => cleanup());

const newSession = () =>
  createChatSession(
    createEngineIpc(async () => {
      throw new Error('no engine');
    }),
  );

/** Types into the composer's message box: replaces its text (chips stay) and fires input. */
function typeComposer(box: HTMLElement, text: string): void {
  for (const node of Array.from(box.childNodes)) if (node.nodeType === 3) node.remove();
  box.insertBefore(document.createTextNode(text), box.firstChild);
  fireEvent.input(box);
}

/** Types `typed` (a `/` prefix) into the composer and picks `/<command>` from the typed `/` menu. */
async function pickCommand(view: ReturnType<typeof render>, typed: string, command: string) {
  typeComposer(view.getByLabelText('Message composer'), typed);
  const row = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-slash-menu] [data-slash-command="${command}"]`,
    );
    if (!el) throw new Error(`missing /${command}`);
    return el;
  });
  // The menu picks on press so focus stays in the composer.
  fireEvent.pointerDown(row);
}

describe('commands picked from the typed `/` menu (PR 9, round 4)', () => {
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
    const view = render(() => <Composer session={session} slashCommands={slashCommands} />);
    await pickCommand(view, '/sc', 'scan');
    await waitFor(() =>
      expect(view.container.querySelector('[data-arguments-bar="scan"]')).not.toBeNull(),
    );
    expect(toPlainPrompt(session.currentDraft()).trim()).toBe('/scan');
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    // The text the command token replaced (what was typed) comes back, not the command.
    expect(toPlainPrompt(session.currentDraft())).toBe('/sc');
    expect(runs).toEqual([]);
  });

  test('Rewind from the menu with nothing to rewind clears the command and never sends it', async () => {
    const rewound: string[] = [];
    const reg = createSlashCommandRegistry();
    const session = newSession();
    const view = render(() => (
      <Composer
        session={session}
        slashCommands={reg}
        onRewindTurn={(turnId) => {
          rewound.push(turnId);
        }}
      />
    ));
    await pickCommand(view, '/rew', 'rewind');
    expect(rewound).toEqual([]);
    expect(toPlainPrompt(session.currentDraft())).toBe('');
    expect(session.activeThread()?.turns ?? []).toEqual([]);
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
    await pickCommand(view, '/sc', 'scan');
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
