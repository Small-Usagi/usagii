import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  GENUI_MAX_JSON_BYTES,
  type JsonPatchOp,
  type UiCapabilityTier,
  UiInteractionSubmitSchema,
} from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { type GenUiBlockPayload, registerGenUiInlineBlocks } from '../src/features/genui';
import { OPENUI_TEXT_MAX_CHARS } from '../src/features/genui/openui-live-controls';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import {
  createOpenUiVarSaver,
  OPENUI_VAR_SAVE_BUDGET_BYTES,
  type OpenUiVarSaverOptions,
  oversizeVarNames,
} from '../src/lib/openui-var-saver';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TURN_ID = '22222222-2222-4222-8222-222222222222';

/** Wraps patches in the same envelope `dispatchUiLocalPatch` sends and checks the wire schema. */
function fitsInteraction(patches: readonly JsonPatchOp[]): boolean {
  return UiInteractionSubmitSchema.safeParse({
    threadId: THREAD_ID,
    turnId: TURN_ID,
    blockId: 'openui-blk-long-text',
    actionId: `loc-${'z'.repeat(12)}-${'9'.repeat(6)}`,
    interaction: { kind: 'local', patches },
  }).success;
}

function manualTimers() {
  let pending: (() => void) | undefined;
  return {
    setTimer: (fn: () => void) => {
      pending = fn;
      return 1;
    },
    clearTimer: () => {
      pending = undefined;
    },
    fire: () => {
      const fn = pending;
      pending = undefined;
      fn?.();
    },
    get waiting() {
      return pending !== undefined;
    },
  };
}

function saverWith(overrides: Partial<OpenUiVarSaverOptions> & { results?: boolean[] } = {}) {
  const sent: JsonPatchOp[][] = [];
  const timers = manualTimers();
  const results = overrides.results ?? [];
  const oversize: (readonly string[])[] = [];
  const saver = createOpenUiVarSaver({
    initial: { note: '', done: false },
    send: (patches) => {
      sent.push([...patches]);
      return Promise.resolve(results.length > 0 ? results.shift() : true);
    },
    onOversizeChange: (names) => oversize.push(names),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...overrides,
  });
  return { saver, sent, timers, oversize };
}

describe('createOpenUiVarSaver', () => {
  test('saves each changed $variable as its own op, never the whole snapshot', () => {
    const { saver, sent } = saverWith();
    saver.update({ note: '', done: true });
    expect(sent).toEqual([[{ op: 'add', path: '/state/openuiVars/done', value: true }]]);
  });

  test('waits for typing to pause before saving text, and a checkbox takes waiting text with it', () => {
    const { saver, sent, timers } = saverWith();
    saver.update({ note: 'h', done: false });
    saver.update({ note: 'hi', done: false });
    expect(sent).toEqual([]);
    expect(timers.waiting).toBe(true);
    timers.fire();
    expect(sent).toEqual([[{ op: 'add', path: '/state/openuiVars/note', value: 'hi' }]]);

    saver.update({ note: 'hi!', done: false });
    saver.update({ note: 'hi!', done: true });
    expect(timers.waiting).toBe(false);
    expect(sent[1]).toEqual([
      { op: 'add', path: '/state/openuiVars/note', value: 'hi!' },
      { op: 'add', path: '/state/openuiVars/done', value: true },
    ]);
  });

  test('a value too large to save goes in a batch of its own and is reported, while other fields still save', () => {
    const { saver, sent, timers, oversize } = saverWith();
    const huge = 'x'.repeat(GENUI_MAX_JSON_BYTES);
    saver.update({ note: huge, done: false });
    timers.fire();
    // Sent alone, so the session records it as the field's failed save; it never shares a batch.
    expect(sent).toEqual([[{ op: 'add', path: '/state/openuiVars/note', value: huge }]]);
    expect(oversize.at(-1)).toEqual(['note']);

    saver.update({ note: huge, done: true });
    expect(sent.at(-1)).toEqual([{ op: 'add', path: '/state/openuiVars/done', value: true }]);
    expect(fitsInteraction(sent.at(-1) ?? [])).toBe(true);

    saver.update({ note: 'short again', done: true });
    timers.fire();
    expect(oversize.at(-1)).toEqual([]);
    expect(sent.at(-1)).toEqual([
      { op: 'add', path: '/state/openuiVars/note', value: 'short again' },
    ]);
  });

  test('a value already too large when the saver starts counts as too large until it shrinks', () => {
    const huge = 'x'.repeat(GENUI_MAX_JSON_BYTES);
    expect(oversizeVarNames({ note: huge, done: true })).toEqual(['note']);
    const { saver, timers, oversize } = saverWith({ initial: { note: huge, done: true } });
    saver.update({ note: 'short', done: true });
    timers.fire();
    expect(oversize.at(-1)).toEqual([]);
  });

  test('a field at the 16,000 character cap saves within the interaction limit, even in 3-byte text', () => {
    const { saver, sent, timers } = saverWith();
    saver.update({ note: '語'.repeat(OPENUI_TEXT_MAX_CHARS), done: false });
    timers.fire();
    expect(sent).toHaveLength(1);
    expect(fitsInteraction(sent[0] ?? [])).toBe(true);
  });

  test('packs several large fields into separate batches that each fit', () => {
    const sent: JsonPatchOp[][] = [];
    const saver = createOpenUiVarSaver({
      initial: {},
      send: (patches) => {
        sent.push([...patches]);
        return true;
      },
    });
    const big = 'y'.repeat(20_000);
    saver.update({ a: big, b: big, c: big, d: big, flag: true });
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.flat()).toHaveLength(5);
    for (const batch of sent) expect(fitsInteraction(batch)).toBe(true);
    expect(OPENUI_VAR_SAVE_BUDGET_BYTES).toBeLessThan(GENUI_MAX_JSON_BYTES);
  });

  test('saves per field even when the block has no openuiVars object yet', () => {
    const sent: JsonPatchOp[][] = [];
    const saver = createOpenUiVarSaver({
      initial: undefined,
      send: (patches) => {
        sent.push([...patches]);
      },
    });
    saver.update({ done: true });
    saver.update({ done: false });
    expect(sent).toEqual([
      [{ op: 'add', path: '/state/openuiVars/done', value: true }],
      [{ op: 'add', path: '/state/openuiVars/done', value: false }],
    ]);
  });

  test('escapes variable names in the patch path', () => {
    const { saver, sent } = saverWith();
    saver.update({ note: '', done: false, 'a/b~c': 1 });
    expect(sent).toEqual([[{ op: 'add', path: '/state/openuiVars/a~1b~0c', value: 1 }]]);
  });

  test('dispose saves waiting text on the next microtask', async () => {
    const { saver, sent } = saverWith();
    saver.update({ note: 'typed', done: false });
    saver.dispose();
    expect(sent).toEqual([]);
    await Promise.resolve();
    expect(sent).toEqual([[{ op: 'add', path: '/state/openuiVars/note', value: 'typed' }]]);
  });
});

describe('GenUiBlock live OpenUI saves', () => {
  test('a long text field no longer blocks a checkbox in the same block from saving', async () => {
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);
    const openuiSource = [
      '$notes = ""',
      '$risks = ""',
      '$tests = false',
      'root = Calculator("Release", [notes, risks, flag])',
      'notes = TextArea("Notes", $notes)',
      'risks = TextArea("Risks", $risks)',
      'flag = Checkbox("Include tests", $tests)',
    ].join('\n');
    const block: GenUiBlockState = {
      blockId: 'openui-blk-long-text',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: null,
      elements: {},
      state: { openuiSource, openuiVars: { $notes: '', $risks: '', $tests: false } },
      isComplete: true,
      status: 'ready',
    };
    const saves: JsonPatchOp[][] = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-openui-long-text"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async () => undefined,
            onLocalPatch: (patches) => {
              saves.push([...patches]);
              return Promise.resolve(fitsInteraction(patches));
            },
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const notes = view.getByLabelText('Notes') as HTMLTextAreaElement;
    expect(notes.maxLength).toBe(OPENUI_TEXT_MAX_CHARS);
    // Two full fields of 2-byte text: together they are over the 64 KiB limit, each alone is not.
    const full = 'é'.repeat(OPENUI_TEXT_MAX_CHARS);
    fireEvent.input(notes, { target: { value: full } });
    fireEvent.input(view.getByLabelText('Risks'), { target: { value: full } });
    fireEvent.click(view.getByLabelText('Include tests'));

    await waitFor(() => {
      expect(saves.flat().map((op) => op.path)).toContain('/state/openuiVars/$tests');
    });
    for (const batch of saves) expect(fitsInteraction(batch)).toBe(true);
    expect(
      saves
        .flat()
        .map((op) => op.path)
        .sort(),
    ).toEqual(['/state/openuiVars/$notes', '/state/openuiVars/$risks', '/state/openuiVars/$tests']);
    expect(view.getAllByText(`${OPENUI_TEXT_MAX_CHARS} / ${OPENUI_TEXT_MAX_CHARS}`)).toHaveLength(
      2,
    );
    expect(view.container.querySelector('[data-openui-oversize]')).toBeNull();
  });

  test('a field already too large when the block mounts shows the warning, and Retry still works', async () => {
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);
    const openuiSource = [
      '$notes = ""',
      '$tests = false',
      'root = Calculator("Release", [notes, flag])',
      'notes = TextArea("Notes", $notes)',
      'flag = Checkbox("Include tests", $tests)',
    ].join('\n');
    const block: GenUiBlockState = {
      blockId: 'openui-blk-retry-oversize',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: null,
      elements: {},
      // Control characters escape to six bytes each in JSON, so this value cannot fit one save.
      state: {
        openuiSource,
        openuiVars: { $notes: '\u0001'.repeat(OPENUI_TEXT_MAX_CHARS), $tests: false },
      },
      isComplete: true,
      status: 'ready',
      localSaveError: true,
    };
    let retries = 0;
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-openui-retry-oversize"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async () => undefined,
            onLocalPatch: () => Promise.resolve(true),
            onRetryLocalSave: () => {
              retries += 1;
            },
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.container.querySelector('[data-openui-oversize]')).not.toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Retry save' }));
    await waitFor(() => {
      expect(retries).toBe(1);
    });
  });
});
