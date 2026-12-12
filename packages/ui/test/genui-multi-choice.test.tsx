import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import { CHOICE_CUSTOM_ANSWER_ID } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { GenUiMultiChoice, GenUiPagedPrompt } from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockStatus } from '../src/lib/genui-store';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

afterEach(cleanup);

const GATES = [
  {
    id: 'tokens',
    label: 'UI token & motion guardrails',
    desc: 'Runs check:ui-tokens and check:motion-boundaries (< 2s).',
  },
  {
    id: 'oxlint',
    label: 'Oxlint type-aware + @shadcn/lint',
    desc: 'Enforces SolidJS reactivity and per-primitive restyle contracts.',
  },
  {
    id: 'integration',
    label: 'Full integration test suite',
    desc: 'Spawns real git, ConPTY, and SQLite worker processes (~50s).',
  },
];

function renderMultiChoice(opts: { readonly allowCustomAnswer?: boolean } = {}) {
  const i18n = createI18n('en');
  const submitted: Record<string, unknown>[] = [];
  const [status, setStatus] = createSignal<GenUiBlockStatus>('ready');
  const [value, setValue] = createSignal<unknown>(undefined);
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <GenUiMultiChoice
        question="Select pre-PR verification gates"
        submitLabel="Continue"
        options={GATES}
        allowCustomAnswer={opts.allowCustomAnswer}
        status={status()}
        submittedValue={value()}
        turnActive
        onSubmit={async (val) => {
          submitted.push(val);
          setValue(val);
          setStatus('submitted');
        }}
      />
    </PrimitiveI18nProvider>
  ));
  const group = view.getByRole('group', { name: 'Select pre-PR verification gates' });
  const box = (label: string) =>
    within(group).getByRole('checkbox', { name: label }) as HTMLInputElement;
  const row = (label: string) => box(label).closest('label') as HTMLElement;
  return { ...view, group, box, row, submitted };
}

describe('GenUiMultiChoice', () => {
  test('renders title + description rows with a live selected count and a counted Continue pill', () => {
    const view = renderMultiChoice();
    expect(view.getByText('0 selected')).toBeTruthy();
    const continueButton = view.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);
    expect(
      view.getByText('Spawns real git, ConPTY, and SQLite worker processes (~50s).'),
    ).toBeTruthy();

    fireEvent.click(view.box('UI token & motion guardrails'));
    fireEvent.click(view.box('Oxlint type-aware + @shadcn/lint'));

    expect(view.getByText('2 selected')).toBeTruthy();
    expect(view.row('UI token & motion guardrails').getAttribute('data-checked')).toBe('true');
    expect(view.row('Full integration test suite').getAttribute('data-checked')).toBeNull();
    const counted = view.getByRole('button', { name: 'Continue (2)' }) as HTMLButtonElement;
    expect(counted.disabled).toBe(false);
  });

  test('submits the picked ids in pick order with a note, then settles with the picked labels', async () => {
    const view = renderMultiChoice();
    fireEvent.click(view.box('Full integration test suite'));
    fireEvent.click(view.box('UI token & motion guardrails'));
    fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    fireEvent.input(view.getByLabelText('Additional note'), {
      target: { value: 'Skip on docs PRs' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Continue (2)' }));

    await waitFor(() => {
      expect(view.submitted).toEqual([
        { choiceIds: ['integration', 'tokens'], note: 'Skip on docs PRs' },
      ]);
    });
    await waitFor(() => {
      expect(
        view.getByText(/Full integration test suite, UI token & motion guardrails/),
      ).toBeTruthy();
    });
    expect(view.box('Oxlint type-aware + @shadcn/lint').disabled).toBe(true);
  });

  test('Dismiss submits a dismissed payload', async () => {
    const view = renderMultiChoice();
    fireEvent.click(view.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => {
      expect(view.submitted).toEqual([{ dismissed: true }]);
    });
  });

  test('the Other… row opens a custom answer that is submitted alongside the picks', async () => {
    const view = renderMultiChoice({ allowCustomAnswer: true });
    const other = view.box('Other…');
    expect(other.value).toBe(CHOICE_CUSTOM_ANSWER_ID);
    fireEvent.click(other);
    expect(view.row('Other…').getAttribute('data-checked')).toBe('true');
    // The custom row is not a listed pick, so the count stays on listed options.
    expect(view.getByText('0 selected')).toBeTruthy();

    fireEvent.input(view.getByLabelText('Custom answer'), {
      target: { value: 'Run the Rust tests too' },
    });
    fireEvent.click(view.box('UI token & motion guardrails'));
    fireEvent.click(view.getByRole('button', { name: 'Continue (1)' }));

    await waitFor(() => {
      expect(view.submitted).toEqual([
        { choiceIds: ['tokens'], customAnswer: 'Run the Rust tests too' },
      ]);
    });
  });
});

describe('GenUiPagedPrompt multi-choice page', () => {
  test('uses the CheckboxRowList rows and submits the picks for that page', async () => {
    const i18n = createI18n('en');
    const submitted: Record<string, unknown>[] = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <GenUiPagedPrompt
          title="New Subagent Wizard"
          status="ready"
          turnActive
          pages={[
            {
              id: 'tools',
              question: 'Which capabilities should be enabled?',
              kind: 'multi-choice',
              opts: [
                { id: 'read', label: 'Read files', desc: 'Inspect source under packages/ui' },
                { id: 'tests', label: 'Run tests', desc: 'Runs changed UI specs only' },
                { id: 'diff', label: 'Git diff', desc: 'Reads uncommitted hunks' },
              ],
            },
          ]}
          onSubmit={async (val) => {
            submitted.push(val);
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const group = view.getByRole('group', { name: 'Which capabilities should be enabled?' });
    expect(group.classList.contains('ura-check-row-list')).toBe(true);
    const gitDiff = within(group).getByRole('checkbox', { name: 'Git diff' });
    fireEvent.click(gitDiff);
    fireEvent.click(within(group).getByRole('checkbox', { name: 'Read files' }));
    expect(gitDiff.closest('label')?.getAttribute('data-checked')).toBe('true');
    expect(view.getByText('Reads uncommitted hunks').classList).toContain(
      'ura-check-row-description',
    );

    fireEvent.click(view.getByRole('button', { name: 'Submit all (1/1)' }));
    await waitFor(() => {
      expect(submitted).toEqual([{ answers: { tools: ['diff', 'read'] } }]);
    });
  });
});
