import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import {
  ComposerPlanDock,
  currentPlanStep,
} from '../src/components/chat/composer/ComposerPlanDock';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';

afterEach(() => cleanup());

const PLAN = [
  { content: 'Read the composer', status: 'completed', priority: 'medium' },
  { content: 'Dock the plan on top', status: 'in_progress', priority: 'medium' },
  { content: 'Add it to the kit', status: 'pending', priority: 'medium' },
] as const;

const header = (view: ReturnType<typeof render>) => {
  const button = view.container.querySelector('.ura-cmp-plan-head');
  if (!(button instanceof HTMLElement)) throw new Error('missing plan header');
  return button;
};

describe('ComposerPlanDock', () => {
  test('names the step in progress, then the next pending one, then the last', () => {
    expect(currentPlanStep(PLAN)?.index).toBe(1);
    expect(currentPlanStep([PLAN[0], PLAN[2]])?.index).toBe(1);
    expect(currentPlanStep([PLAN[0]])?.index).toBe(0);
    expect(currentPlanStep([])).toBeNull();
  });

  test('is collapsed by default, with the current step and its number in the header', () => {
    const view = render(() => <ComposerPlanDock entries={PLAN} live />);
    expect(header(view).getAttribute('aria-expanded')).toBe('false');
    expect(header(view).textContent).toContain('Dock the plan on top');
    expect(header(view).textContent).toContain('Step 2 of 3');
  });

  test('opens by itself for a decision and closes again once it is made', async () => {
    const [awaiting, setAwaiting] = createSignal(false);
    const decisions: string[] = [];
    const view = render(() => (
      <ComposerPlanDock
        entries={PLAN}
        awaitingDecision={awaiting()}
        onApprove={() => decisions.push('approve')}
        onDecline={() => decisions.push('decline')}
        onAdjust={(note) => decisions.push(`adjust:${note}`)}
      />
    ));
    setAwaiting(true);
    await waitFor(() => expect(header(view).getAttribute('aria-expanded')).toBe('true'));
    expect(header(view).textContent).toContain('Plan ready for your review');
    fireEvent.click(view.getByRole('button', { name: 'Approve' }));
    expect(decisions).toEqual(['approve']);

    setAwaiting(false);
    await waitFor(() => expect(header(view).getAttribute('aria-expanded')).toBe('false'));
  });

  test('stays open after a decision when the person opened it themselves', async () => {
    const [awaiting, setAwaiting] = createSignal(false);
    const view = render(() => (
      <ComposerPlanDock entries={PLAN} awaitingDecision={awaiting()} onApprove={() => {}} />
    ));
    fireEvent.click(header(view));
    expect(header(view).getAttribute('aria-expanded')).toBe('true');
    setAwaiting(true);
    await waitFor(() => expect(view.queryByRole('button', { name: 'Approve' })).not.toBeNull());
    setAwaiting(false);
    await waitFor(() => expect(view.queryByRole('button', { name: 'Approve' })).toBeNull());
    expect(header(view).getAttribute('aria-expanded')).toBe('true');
  });

  test('a decision the person closed opens again for the next one', async () => {
    const [awaiting, setAwaiting] = createSignal(true);
    const view = render(() => (
      <ComposerPlanDock entries={PLAN} awaitingDecision={awaiting()} onApprove={() => {}} />
    ));
    expect(header(view).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(header(view));
    expect(header(view).getAttribute('aria-expanded')).toBe('false');
    setAwaiting(false);
    await waitFor(() => expect(view.queryByRole('button', { name: 'Approve' })).toBeNull());
    expect(header(view).getAttribute('aria-expanded')).toBe('false');
    setAwaiting(true);
    await waitFor(() => expect(header(view).getAttribute('aria-expanded')).toBe('true'));
  });

  test('Adjust takes a note and sends it', () => {
    const notes: string[] = [];
    const view = render(() => (
      <ComposerPlanDock entries={PLAN} awaitingDecision onAdjust={(note) => notes.push(note)} />
    ));
    fireEvent.click(view.getByRole('button', { name: 'Adjust' }));
    const box = view.container.querySelector('.ura-cmp-plan-adjust textarea');
    if (!box) throw new Error('missing adjust box');
    fireEvent.input(box, { target: { value: 'Skip the kit step' } });
    fireEvent.click(view.getByRole('button', { name: 'Send changes' }));
    expect(notes).toEqual(['Skip the kit step']);
  });

  test('Enter that confirms Japanese input does not send the note; a plain Enter does', () => {
    const notes: string[] = [];
    const view = render(() => (
      <ComposerPlanDock entries={PLAN} awaitingDecision onAdjust={(note) => notes.push(note)} />
    ));
    fireEvent.click(view.getByRole('button', { name: 'Adjust' }));
    const box = view.container.querySelector('.ura-cmp-plan-adjust textarea');
    if (!box) throw new Error('missing adjust box');
    fireEvent.input(box, { target: { value: '手順を省く' } });
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(notes).toEqual([]);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(notes).toEqual(['手順を省く']);
  });

  test('the composer docks a plan it is given above its shell', () => {
    const session = createChatSession(
      createEngineIpc(async () => {
        throw new Error('no engine');
      }),
    );
    const view = render(() => <Composer session={session} plan={{ entries: PLAN, live: true }} />);
    const dock = view.container.querySelector('[data-plan-dock]');
    const shell = view.container.querySelector('.ura-chat-composer-shell');
    expect(dock).not.toBeNull();
    expect(shell).not.toBeNull();
    expect(
      dock && shell ? dock.compareDocumentPosition(shell) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
    ).toBeTruthy();
  });
});
