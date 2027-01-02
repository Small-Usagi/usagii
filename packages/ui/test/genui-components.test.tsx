import './setup-dom';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import { CHOICE_CUSTOM_ANSWER_ID, type JsonPatchOp, type UiCapabilityTier } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { Timeline } from '../src/components/chat/Timeline';
import { ComponentKitShowcase } from '../src/dev/ComponentKitShowcase';
import { CHOICE_CARDS_PROGRAM, genuiDocs } from '../src/dev/kit/docs/genui';
import {
  formatQuotedReferencesForPrompt,
  type GenUiBlockPayload,
  GenUiMultiChoice,
  GenUiPagedPrompt,
  type GenUiQuotedReference,
  GenUiQuotePopover,
  type GenUiQuoteRequest,
  GenUiReferenceChips,
  GenUiSecretInput,
  registerGenUiInlineBlocks,
  sanitizeMediaSrc,
  usagiiOpenUiLibrary,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import type { ChatSessionIpc, PayloadOf } from '../src/lib/engine-ipc';
import type { GenUiBlockState, GenUiBlockStatus } from '../src/lib/genui-store';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { InlineBlockHost } from '../src/primitives';
import { OpenUiRenderer } from '../src/primitives/genui/openui-solid';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';
import { readStyles } from './helpers/read-styles';

afterEach(cleanup);

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TURN_ID = '22222222-2222-4222-8222-222222222222';

function renderBlock(block: GenUiBlockState, overrides: Partial<GenUiBlockPayload> = {}) {
  const i18n = createI18n('en');
  const registry = createInlineBlockRegistry();
  registerGenUiInlineBlocks(registry);

  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <InlineBlockHost<GenUiBlockPayload>
        id={`test-${block.blockId}`}
        kind="genui-block"
        registry={registry}
        payload={{
          block,
          turnActive: true,
          onSubmit: async () => undefined,
          onLocalPatch: () => undefined,
          ...overrides,
        }}
      />
    </PrimitiveI18nProvider>
  ));
}

function makeBlock(
  macro: GenUiBlockState['elements'][string],
  overrides: Partial<GenUiBlockState> = {},
): GenUiBlockState {
  return {
    blockId: 'blk-1',
    turnId: TURN_ID,
    threadId: THREAD_ID,
    sourceTier: 'frontier-spec' as UiCapabilityTier,
    root: 'main',
    elements: { main: macro },
    state: {},
    isComplete: true,
    status: 'ready',
    ...overrides,
  };
}

describe('GenUI frontend macro components', () => {
  test('Diagram renders SVG for flowchart/sequence/er and toggles Source view', () => {
    const flow = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: {
          kind: 'flowchart',
          code: 'flowchart LR\nA[Start] --> B{Check}\nB -->|ok| C[Done]',
        },
      }),
    );
    expect(flow.getByRole('img', { name: 'Flowchart diagram' })).toBeTruthy();
    expect(flow.getByText('Start')).toBeTruthy();
    expect(flow.getByText('Check')).toBeTruthy();

    fireEvent.click(flow.getByRole('button', { name: 'Source' }));
    expect(flow.container.querySelector('pre code')?.textContent).toContain('flowchart LR');
    fireEvent.click(flow.getByRole('button', { name: 'Visual' }));
    expect(flow.getByRole('img', { name: 'Flowchart diagram' })).toBeTruthy();

    cleanup();

    const seq = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: {
          kind: 'sequence',
          code: 'sequenceDiagram\nparticipant U as User\nU->>Engine: Run',
        },
      }),
    );
    expect(seq.getByRole('img', { name: 'Sequence diagram' })).toBeTruthy();
    expect(seq.getAllByText('User').length).toBeGreaterThan(0);
    expect(seq.getByText('Run')).toBeTruthy();

    cleanup();

    const er = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: { kind: 'er', code: 'erDiagram\nTHREAD ||--o{ TURN : owns' },
      }),
    );
    expect(er.getByRole('img', { name: 'ER Diagram diagram' })).toBeTruthy();
    expect(er.getByText('THREAD')).toBeTruthy();
    expect(er.getByText('TURN')).toBeTruthy();
  });

  test('Diagram shows its title, highlights an accent node and keeps the Visual / Source switch', () => {
    const view = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: {
          kind: 'flowchart',
          title: 'GenUI Stream Pipeline',
          code: 'flowchart LR\n  A["Stream Parser<br/>openui"] --> B["ui_spec_patch<br/>RFC 6902"]\n  class B accent',
        },
      }),
    );
    expect(view.getByText('GenUI Stream Pipeline')).toBeTruthy();
    expect(view.queryByText('Flowchart')).toBeNull();
    expect(view.container.querySelector('.ura-embedded-heading')?.textContent).toContain('Visual');
    expect(view.container.querySelector('.ura-embedded-actions')?.textContent).not.toContain(
      'Visual',
    );
    expect(view.container.querySelector('.pele-node.accent')?.textContent).toContain(
      'ui_spec_patch',
    );
    expect(view.getByText('RFC 6902')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Visual' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByRole('button', { name: 'Source' }));
    expect(view.container.querySelector('.ura-genui-diagram-source')?.textContent).toContain(
      'class B accent',
    );
  });

  test('Diagram and EmbeddedSection styles derive colors from theme tokens with matched ghost contrast', () => {
    const css = readStyles();
    expect(css).not.toContain('.ura-embedded-quote-btn');
    expect(css).toContain('.ura-embedded-header .ura-btn[data-variant="ghost"]');
    expect(css).toContain('.ura-genui-pele-host .pele [fill="var(--_s)"]');
    expect(css).toContain('.ura-genui-pele-host .pele [fill="var(--_a)"]');
    expect(css).toContain('.ura-genui-pele-host .pele [fill="var(--_bg)"]');
    expect(css).toContain('.ura-genui-pele-host .pele [stroke="var(--_l)"]');
    expect(css).toContain('.ura-genui-pele-host .pele [stroke="none"]');
    expect(css).not.toContain('.ura-genui-pele-host .pele-marker');
    expect(css).not.toContain(
      '.ura-genui-pele-host .pele-node > :is(rect, polygon, path, circle, ellipse)',
    );
    expect(css).toContain('fill: var(--ura-accent-subtle);');
    const archInfoStart = css.indexOf('.ura-genui-arch-layer[data-tone="info"]');
    const archInfoEnd = css.indexOf('}', archInfoStart);
    const archSuccessStart = css.indexOf('.ura-genui-arch-layer[data-tone="success"]');
    const archSuccessEnd = css.indexOf('}', archSuccessStart);
    expect(css.slice(archInfoStart, archInfoEnd + 1)).toContain('var(--ura-status-info-border)');
    expect(css.slice(archInfoStart, archInfoEnd + 1)).not.toContain('#3b82f6');
    expect(css.slice(archSuccessStart, archSuccessEnd + 1)).toContain(
      'var(--ura-status-success-border)',
    );
    expect(css.slice(archSuccessStart, archSuccessEnd + 1)).not.toContain('#22c55e');
  });

  test('a streaming block with no root yet shows the calm skeleton without a tier pill', () => {
    const view = renderBlock(
      makeBlock(undefined as unknown as GenUiBlockState['elements'][string], {
        elements: {},
        isComplete: false,
        status: 'streaming',
      }),
    );
    expect(view.getByText('Generating view…')).toBeTruthy();
    expect(view.queryByText('frontier-spec')).toBeNull();
    expect(view.container.querySelectorAll('.ura-genui-streaming-skeleton').length).toBe(3);
  });

  test('Table sorts via DataTable and emits non-blocking /state patches', () => {
    const patches: JsonPatchOp[][] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Table',
        props: {
          cols: ['Model', 'Latency'],
          rows: [
            ['Slow', '400'],
            ['Fast', '12'],
          ],
          sortable: true,
        },
      }),
      {
        onLocalPatch: (ops) => {
          patches.push([...ops]);
        },
      },
    );

    fireEvent.click(view.getByRole('button', { name: 'Latency' }));
    expect(patches).toEqual([
      [
        { op: 'add', path: '/state/sortCol', value: 1 },
        { op: 'add', path: '/state/sortDir', value: 'asc' },
      ],
    ]);
  });

  test('Choice selects option, submits choiceId, locks when submitted, and displays rejections', async () => {
    const submitted: unknown[] = [];
    const [block, setBlock] = createSignal(
      makeBlock({
        type: 'Choice',
        props: {
          q: 'Deploy target?',
          opts: [
            { id: 'staging', label: 'Staging', desc: 'Pre-prod' },
            { id: 'prod', label: 'Production', desc: 'Live traffic' },
          ],
        },
      }),
    );

    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="choice-1"
          kind="genui-block"
          registry={registry}
          payload={{
            block: block(),
            turnActive: true,
            onSubmit: async (val) => {
              submitted.push(val);
              setBlock((prev) => ({
                ...prev,
                status: 'submitted',
                submittedValue: val,
              }));
            },
            onLocalPatch: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const submitBtn = view.getByRole('button', { name: 'Submit' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(view.getByText('Production'));
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitted).toEqual([{ choiceId: 'prod' }]);
      expect(view.getByText('Submitted')).toBeTruthy();
      expect(view.getByText('Selected: Production')).toBeTruthy();
    });

    cleanup();

    const rejectedView = renderBlock(
      makeBlock(
        {
          type: 'Choice',
          props: { q: 'Pick?', opts: [{ id: 'a', label: 'A' }] },
        },
        { status: 'rejected', rejectionCode: 'invalid_value' },
      ),
    );
    expect(rejectedView.getByRole('alert').textContent).toBe(
      'Please check your input and try again.',
    );
  });

  test('Form validates numbers and submits typed field values', async () => {
    const submitted: unknown[] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Form',
        props: {
          title: 'Release Config',
          fields: [
            { name: 'tag', label: 'Tag', type: 'text', def: 'v1.0' },
            { name: 'replicas', label: 'Replicas', type: 'number', def: 2 },
            {
              name: 'region',
              label: 'Region',
              type: 'select',
              def: 'us-east',
              opts: ['us-east', 'eu-west'],
            },
            { name: 'canary', label: 'Canary', type: 'boolean', def: false },
          ],
        },
      }),
      {
        onSubmit: async (val) => {
          submitted.push(val);
        },
      },
    );

    const replicasInput = view.getByLabelText('Replicas') as HTMLInputElement;
    fireEvent.input(replicasInput, { target: { value: 'abc' } });
    fireEvent.click(view.getByRole('button', { name: 'Submit' }));
    expect(view.getByText('Enter a valid number.')).toBeTruthy();
    expect(submitted).toHaveLength(0);

    // Legacy select and boolean fields render as a SegmentedControl and a Checkbox (no Select, no Switch).
    expect(view.queryByRole('switch')).toBeNull();
    expect(view.queryByRole('combobox')).toBeNull();
    expect(view.getByRole('button', { name: 'eu-west' })).toBeTruthy();
    fireEvent.input(replicasInput, { target: { value: '4' } });
    fireEvent.click(view.getByRole('checkbox', { name: 'Canary' }));
    fireEvent.click(view.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(submitted).toEqual([{ tag: 'v1.0', replicas: 4, region: 'us-east', canary: true }]);
    });
  });

  test('Tabs sanitizes markdown XSS and dispatches /state/activeTab patch', () => {
    const patches: JsonPatchOp[][] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Tabs',
        props: {
          items: [
            { label: 'Overview', body: 'Safe text <script>alert(1)</script>' },
            { label: 'Notes', body: '**Bold** note' },
          ],
        },
      }),
      {
        onLocalPatch: (ops) => {
          patches.push([...ops]);
        },
      },
    );

    expect(view.container.querySelector('script')).toBeNull();
    expect(view.getByText(/Safe text/)).toBeTruthy();

    fireEvent.click(view.getByRole('tab', { name: 'Notes' }));
    expect(patches).toEqual([[{ op: 'add', path: '/state/activeTab', value: 1 }]]);
    expect(view.getByText('Bold').tagName).toBe('STRONG');
  });

  test('KeyValueCard renders rows cleanly', () => {
    const view = renderBlock(
      makeBlock({
        type: 'KeyValueCard',
        props: {
          title: 'Build Info',
          items: [
            { k: 'status', v: 'passing' },
            { k: 'duration', v: '120ms' },
          ],
        },
      }),
    );
    expect(view.getByText('Build Info')).toBeTruthy();
    expect(view.getByText('status')).toBeTruthy();
    expect(view.getByText('passing')).toBeTruthy();
  });

  test('Timeline + ChatSession end-to-end live subscribeGenUi and submitUiInteraction', async () => {
    let emitPatch: ((payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void) | undefined;
    const openedThreads: string[] = [];
    const otherThreadId = '33333333-3333-4333-8333-333333333333';
    const delayedSubmit = Promise.withResolvers<never>();
    let failSubmit = false;
    const submittedFrames: Array<PayloadOf<'ui_interaction_submit'>> = [];

    const ipc: ChatSessionIpc = {
      createThread: async () => ({
        threadId: THREAD_ID,
        turnId: null,
        firstSeq: '1',
        lastSeq: '1',
      }),
      listThreads: async () => ({
        items: [
          {
            threadId: THREAD_ID,
            title: 'GenUI Live Thread',
            archived: false,
            pinned: false,
            activeTurnId: TURN_ID,
            lastSeq: '2',
            updatedAt: 1000,
          },
        ],
        nextCursor: null,
      }),
      openThread: async (threadId) => {
        openedThreads.push(threadId);
        return {
          threadId,
          title: 'GenUI Live Thread',
          archived: false,
          pinned: false,
          nextAfterSeq: null,
          rows: [
            {
              seq: '1',
              turnId: TURN_ID,
              kind: 'turn.started',
              presetId: 'builder',
              presetVersion: 1,
              createdAt: 1000,
              payloadJson: JSON.stringify({
                prompt: 'Show choices',
                agent: { route: 'openrouter', model: 'deepseek/deepseek-v3', harnessId: null },
              }),
            },
            {
              seq: '2',
              turnId: TURN_ID,
              kind: 'text.range',
              presetId: 'builder',
              presetVersion: 1,
              createdAt: 1005,
              payloadJson: JSON.stringify({ startByte: 0, text: 'Please select an option:' }),
            },
          ],
        };
      },
      sendTurn: async () => ({ threadId: THREAD_ID, turnId: TURN_ID, firstSeq: '1', lastSeq: '2' }),
      stopTurn: async () => ({ threadId: THREAD_ID, turnId: TURN_ID, firstSeq: '1', lastSeq: '2' }),
      retryTurn: async () => ({
        threadId: THREAD_ID,
        turnId: TURN_ID,
        firstSeq: '1',
        lastSeq: '2',
      }),
      getTurnDisplay: async () => ({
        threadId: THREAD_ID,
        turnId: TURN_ID,
        batch: 1,
        committedSeq: '2',
        delivery: { kind: 'unchanged' },
      }),
      archiveThread: async () => ({
        threadId: THREAD_ID,
        turnId: null,
        firstSeq: '1',
        lastSeq: '2',
      }),
      pinThread: async () => ({ threadId: THREAD_ID, turnId: null, firstSeq: '1', lastSeq: '2' }),
      setThreadFilter: async (f) => f,
      getThreadFilter: async () => 'active',
      searchThreads: async () => [],
      getMessageParts: async () => [],
      readAttachment: async (threadId, refId) => ({ threadId, refId, granted: false }),
      issueGrant: async (refId) => ({ threadId: THREAD_ID, refId, granted: false }),
      revokeGrant: async (refId) => ({ threadId: THREAD_ID, refId, granted: false }),
      getChecklist: async () => [],
      toggleChecklist: async (input) => ({
        kind: 'accepted',
        payload: { threadId: input.threadId, turnId: input.turnId, firstSeq: '1', lastSeq: '2' },
      }),
      splitTurn: async () => ({
        threadId: THREAD_ID,
        sourceThreadId: THREAD_ID,
        sourceTurnId: TURN_ID,
        caretByte: 0,
        firstSeq: '1',
        lastSeq: '2',
      }),
      putBlob: async (input) => ({
        digest: '0'.repeat(64),
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        byteLength: 1,
      }),
      getBlob: async (digest) => ({
        digest,
        mediaType: 'image/png',
        width: 1,
        height: 1,
        contentBase64: '',
      }),
      listHarnesses: async () => [],
      removeCustomHarness: async () => [],
      upsertCustomHarness: async () => [],
      setThreadWorktree: async (threadId, rootPath) => ({
        threadId,
        rootPath,
        envKind: 'windows',
        distro: null,
        updatedAt: 0,
      }),
      switchHarness: async (input) => ({
        threadId: input.threadId,
        packetId: 'pkt-1',
        digest: '0'.repeat(64),
        prefixHash: '0'.repeat(64),
        selectedCount: 0,
        omittedCount: 0,
        targetRoute: input.targetRoute,
        targetHarnessId: input.targetHarnessId ?? null,
      }),
      listApprovals: async () => [],
      respondApproval: async (input) => ({
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
        applied: false,
      }),
      subscribeGenUi: (listener) => {
        emitPatch = listener;
        return () => {
          emitPatch = undefined;
        };
      },
      submitUiInteraction: async (input) => {
        submittedFrames.push(input);
        if (failSubmit) await delayedSubmit.promise;
        return {
          threadId: input.threadId,
          turnId: input.turnId,
          blockId: input.blockId,
          actionId: input.actionId,
          status: 'ok',
        };
      },
    };

    const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
    await session.load();
    await session.selectThread(THREAD_ID);

    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Timeline session={session} inlineBlocks={registry} />
      </PrimitiveI18nProvider>
    ));

    emitPatch?.(
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'tool-live-1',
        sourceTier: 'guided-tools',
        patches: [
          { op: 'add', path: '/root', value: 'main' },
          {
            op: 'add',
            path: '/elements/main',
            value: {
              type: 'Choice',
              props: {
                q: 'Which mode?',
                opts: [
                  { id: 'fast', label: 'Fast Mode' },
                  { id: 'safe', label: 'Safe Mode' },
                ],
              },
            },
          },
        ],
        isComplete: true,
      },
      'genui-live-1',
    );

    await waitFor(() => {
      expect(view.getByText('Which mode?')).toBeTruthy();
    });

    // A saved local patch replaces the block object; the block must stay mounted.
    const host = view.container.querySelector('[data-inline-block-kind="genui-block"]');
    expect(host).not.toBeNull();
    await session.dispatchUiLocalPatch?.({
      threadId: THREAD_ID,
      turnId: TURN_ID,
      blockId: 'tool-live-1',
      patches: [{ op: 'add', path: '/state/scratch', value: 1 }],
    });
    expect(view.container.querySelector('[data-inline-block-kind="genui-block"]')).toBe(host);
    submittedFrames.length = 0;

    fireEvent.click(view.getByText('Safe Mode'));
    fireEvent.click(view.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(submittedFrames).toHaveLength(1);
      expect(submittedFrames[0]?.blockId).toBe('tool-live-1');
      expect(submittedFrames[0]?.interaction).toEqual({
        kind: 'submit',
        value: { choiceId: 'safe' },
      });
      expect(view.getByText('Submitted')).toBeTruthy();
    });

    failSubmit = true;
    const pending = session.submitUiInteraction?.({
      turnId: TURN_ID,
      blockId: 'tool-live-1',
      value: { choiceId: 'safe' },
    });
    expect(pending).toBeDefined();
    await session.selectThread(otherThreadId);
    const opensBeforeFailure = openedThreads.length;
    delayedSubmit.reject(new Error('Mock IPC failure'));
    await pending;
    expect(session.activeThreadId()).toBe(otherThreadId);
    expect(openedThreads).toHaveLength(opensBeforeFailure);

    session.dispose();
  });

  test('Steps suppresses redundant ordinal badges while preserving semantic badges', () => {
    const view = renderBlock(
      makeBlock({
        type: 'Steps',
        props: {
          title: 'How Rust Works',
          items: [
            { title: 'Compile', description: 'Native binary', badge: '1' },
            { title: 'Ownership', description: 'One owner', badge: '#2' },
            { title: 'Borrowing', description: '&T or &mut T', badge: 'Step 3' },
            { title: 'Concurrency', description: 'Compile-time safety', badge: 'compile-time' },
          ],
        },
      }),
    );

    const nums = Array.from(view.container.querySelectorAll('.ura-genui-step-num')).map((el) =>
      el.textContent?.trim(),
    );
    expect(nums).toEqual(['1', '2', '3', '4']);

    expect(view.getByText('compile-time')).toBeTruthy();
    expect(view.queryByText('Step 3')).toBeNull();
    expect(view.queryByText('#2')).toBeNull();
  });

  test('Choice supports multi-select, Add note, and Dismiss payloads inside EmbeddedSection', async () => {
    const submitted: unknown[] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Choice',
        props: {
          q: 'Select verification gates',
          multiple: true,
          opts: [
            { id: 'tokens', label: 'UI Tokens' },
            { id: 'oxlint', label: 'Oxlint' },
            { id: 'integration', label: 'Integration' },
          ],
        },
      }),
      {
        onSubmit: async (value) => {
          submitted.push(value);
        },
      },
    );

    expect(view.container.querySelector('[data-embedded-section="true"]')).toBeTruthy();
    fireEvent.click(view.getByLabelText('UI Tokens'));
    fireEvent.click(view.getByLabelText('Oxlint'));
    fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    const noteBox = view.getByLabelText('Additional note') as HTMLTextAreaElement;
    fireEvent.input(noteBox, { target: { value: 'Skip on docs PRs' } });
    fireEvent.click(view.getByRole('button', { name: /Submit \(2\)/i }));

    await waitFor(() => {
      expect(submitted).toEqual([{ choiceIds: ['tokens', 'oxlint'], note: 'Skip on docs PRs' }]);
    });

    cleanup();

    const dismissed: unknown[] = [];
    const [dismissBlock, setDismissBlock] = createSignal(
      makeBlock({
        type: 'Choice',
        props: {
          q: 'Pick layout',
          layout: 'cards',
          opts: [
            { id: 'focused', label: 'Focused' },
            { id: 'split', label: 'Split' },
          ],
        },
      }),
    );
    const i18nDismiss = createI18n('en');
    const registryDismiss = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registryDismiss);
    const dismissView = render(() => (
      <PrimitiveI18nProvider i18n={i18nDismiss}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-dismiss-choice"
          kind="genui-block"
          registry={registryDismiss}
          payload={{
            block: dismissBlock(),
            turnActive: true,
            onSubmit: async (value) => {
              dismissed.push(value);
              setDismissBlock((prev) => ({
                ...prev,
                status: 'submitted',
                submittedValue: value,
              }));
            },
            onLocalPatch: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(dismissView.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => {
      expect(dismissed).toEqual([{ dismissed: true }]);
    });
    expect(dismissView.getByText('Dismissed')).toBeTruthy();
  });

  test('Table paginates rows when pageSize is smaller than row count and MetricBars uses ProgressBar', () => {
    const tableView = renderBlock(
      makeBlock({
        type: 'Table',
        props: {
          title: 'Suites',
          cols: ['Suite'],
          rows: [['core'], ['ui'], ['integration'], ['tokens']],
          pageSize: 2,
        },
      }),
    );

    expect(tableView.getByText('core')).toBeTruthy();
    expect(tableView.queryByText('integration')).toBeNull();
    fireEvent.click(tableView.getByRole('button', { name: 'Next page' }));
    expect(tableView.getByText('integration')).toBeTruthy();

    cleanup();

    const barsView = renderBlock(
      makeBlock({
        type: 'MetricBars',
        props: {
          title: 'Prompt Budget',
          items: [{ label: 'OpenUI prefix', value: 88, tone: 'accent' }],
        },
      }),
    );
    const progress = barsView.getByRole('progressbar', { name: 'OpenUI prefix' });
    expect(progress.getAttribute('aria-valuenow')).toBe('88');
  });
});

describe('GenUI Choice card grid', () => {
  const radios = (root: HTMLElement): HTMLElement[] =>
    Array.from(root.querySelectorAll<HTMLElement>('.ura-genui-choice-card[role="radio"]'));

  test('kit playground shows cards with a meta and tag footer and selects by click and arrows', () => {
    const entry = genuiDocs.find((doc) => doc.id === 'genui-choice-cards');
    if (!entry) throw new Error('missing genui-choice-cards page');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>{entry.playground()}</PrimitiveI18nProvider>
    ));
    const cards = radios(view.container);
    expect(cards.length).toBe(3);
    // One shared accent ring slides between cards, as in ChoiceCardGrid.
    expect(view.container.querySelectorAll('.ura-genui-choice-card-highlight').length).toBe(1);
    expect(view.getByText('2 panes')).toBeTruthy();
    expect(view.getByText('Default')).toBeTruthy();
    expect(view.getByText('Use layout')).toBeTruthy();
    expect(cards.every((card) => card.getAttribute('aria-checked') === 'false')).toBe(true);

    fireEvent.click(cards[1] as HTMLElement);
    expect(cards[1]?.getAttribute('aria-checked')).toBe('true');
    expect(cards[1]?.tabIndex).toBe(0);
    expect(cards[0]?.tabIndex).toBe(-1);

    fireEvent.keyDown(cards[1] as HTMLElement, { key: 'ArrowRight' });
    expect(cards[2]?.getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(cards[2] as HTMLElement, { key: 'ArrowRight' });
    expect(cards[0]?.getAttribute('aria-checked')).toBe('true');
  });

  test('OpenUI Lang Choice passes meta and tag through to the cards', () => {
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <OpenUiRenderer
          library={usagiiOpenUiLibrary}
          streamText={CHOICE_CARDS_PROGRAM}
          isStreaming={false}
        />
      </PrimitiveI18nProvider>
    ));
    expect(radios(view.container).length).toBe(3);
    expect(view.getByText('3 panes')).toBeTruthy();
    expect(view.getByText('Preview')).toBeTruthy();
  });
});

describe('GenUiMultiChoice', () => {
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
    const [status, setStatus] = createSyncedSignal<GenUiBlockStatus>('ready');
    const [value, setValue] = createSyncedSignal<unknown>(undefined);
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
    const submitted: Record<string, unknown>[] = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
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

describe('Slice 5: Quote-to-Composer flow', () => {
  test('clicking Quote opens GlassPopover, commits comment to an inline chip, shows it on hover, and supports remove', () => {
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const block = makeBlock(
      {
        type: 'StatRow',
        props: {
          title: '2025 YTD Summary',
          items: [{ value: '$7.30Mn', label: 'Total spend', delta: '+4.8%', deltaDir: 'up' }],
        },
      },
      { blockId: 'blk-quote-1' },
    );

    const [quoteReq, setQuoteReq] = createSignal<GenUiQuoteRequest | null>(null);
    const [refs, setRefs] = createSignal<readonly GenUiQuotedReference[]>([]);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="quote-test"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async () => undefined,
            onLocalPatch: () => undefined,
            onQuote: (req) => setQuoteReq(req),
          }}
        />
        <GenUiQuotePopover
          request={quoteReq()}
          onClose={() => setQuoteReq(null)}
          onCommit={(ref) => setRefs((prev) => [...prev, ref])}
        />
        <GenUiReferenceChips
          references={refs()}
          onRemove={(id) => setRefs((prev) => prev.filter((r) => r.id !== id))}
        />
      </PrimitiveI18nProvider>
    ));

    const commentBtn = view.getByRole('button', { name: 'Comment' });
    expect(commentBtn.classList.contains('ura-embedded-quote-btn')).toBe(false);
    fireEvent.click(commentBtn);
    expect(view.getByRole('dialog', { name: 'Comment on block' }).textContent).toContain('StatRow');
    const commentBox = view.getByLabelText('Comment on referenced block') as HTMLTextAreaElement;
    fireEvent.input(commentBox, { target: { value: 'Break this down by region' } });
    fireEvent.click(view.getByRole('button', { name: 'Add to composer' }));

    const chips = view.getByRole('list', { name: 'Referenced blocks (1)' });
    expect(chips.textContent).toContain('2025 YTD Summary');
    expect(view.queryByText('Break this down by region')).toBeNull();

    const label = view.getByRole('button', { name: '2025 YTD Summary' });
    fireEvent.pointerEnter(label);
    const tooltip = view.getByRole('tooltip');
    expect(tooltip.textContent).toContain('Break this down by region');
    expect(label.getAttribute('aria-describedby')).toBe(tooltip.id);
    expect(formatQuotedReferencesForPrompt(refs())).toContain('Break this down by region');

    fireEvent.click(view.getByRole('button', { name: 'Remove reference 2025 YTD Summary' }));
    expect(view.queryByRole('list', { name: 'Referenced blocks (1)' })).toBeNull();
  });

  test('the quote peek is padded once, snugly, by its own surface', () => {
    const css = readStyles();
    expect(css).toMatch(
      /\[data-popover-surface="true"\]\[role="tooltip"\]\.rounded-floating:has\(\s*> \.ura-chat-ref-popover-body\s*\) \{\s*padding: var\(--ura-space-2\) var\(--ura-space-2_5\);/,
    );
    const body = css.slice(css.indexOf('.ura-chat-ref-popover-body {'));
    expect(body.slice(0, body.indexOf('}'))).not.toContain('padding');
  });
});

describe('GenUiSecretInput', () => {
  test('uses a host-supplied requestSecret and submits only its reference', async () => {
    const requestSecret = mock(async () => 'genui:abc');
    const submitted: unknown[] = [];
    const view = render(() => (
      <GenUiSecretInput
        title="Staging Stripe API Key"
        envVar="STRIPE_SECRET_KEY"
        placeholder="sk_test_…"
        status="ready"
        turnActive={false}
        requestSecret={requestSecret}
        onSubmit={async (value) => {
          submitted.push(value);
        }}
      />
    ));
    expect(view.container.textContent).toContain('Ephemeral · Never logged');
    expect(view.container.textContent).not.toContain('Warning:');
    fireEvent.click(view.container.querySelector('.ura-masked-field-trigger') as HTMLElement);
    await waitFor(() =>
      expect(submitted).toEqual([{ inputRef: 'genui:abc', envVar: 'STRIPE_SECRET_KEY' }]),
    );
    expect(requestSecret).toHaveBeenCalledTimes(1);
  });

  test('shows a failed prompt as an inline alert', async () => {
    const view = render(() => (
      <GenUiSecretInput
        title="Key"
        status="ready"
        turnActive={false}
        requestSecret={async () => {
          throw new Error('no native prompt');
        }}
        onSubmit={async () => {}}
      />
    ));
    fireEvent.click(view.container.querySelector('.ura-masked-field-trigger') as HTMLElement);
    await waitFor(() =>
      expect(view.getByRole('alert').textContent).toContain('Could not submit the secret'),
    );
  });

  test('kit page stand-in prompt lets the flow be tried end to end', async () => {
    window.location.hash = '#genui-secret-input';
    const view = render(() => <ComponentKitShowcase />);
    flush();
    fireEvent.click(view.container.querySelector('.ura-masked-field-trigger') as HTMLElement);
    const field = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="password"]');
      expect(el).toBeTruthy();
      return el as HTMLInputElement;
    });
    fireEvent.input(field, { target: { value: 'sk_test_demo' } });
    flush();
    const ok = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'OK',
    );
    fireEvent.click(ok as HTMLButtonElement);
    await waitFor(() =>
      expect(view.container.querySelector('[data-secret-redacted="true"]')).toBeTruthy(),
    );
    expect(document.body.textContent).not.toContain('sk_test_demo');
  });
});

describe('Slice 4 GenUI components', () => {
  function renderSlice4Block(
    macro: GenUiBlockState['elements'][string],
    overrides: Partial<GenUiBlockPayload> & { readonly autoAcceptSubmit?: boolean } = {},
  ) {
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);
    const { autoAcceptSubmit, onSubmit, ...rest } = overrides;
    const [block, setBlock] = createSyncedSignal<GenUiBlockState>(
      makeBlock(macro, { blockId: 'blk-s4' }),
    );

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="test-s4"
          kind="genui-block"
          registry={registry}
          payload={{
            block: block(),
            turnActive: true,
            onSubmit: async (val) => {
              await onSubmit?.(val);
              if (autoAcceptSubmit !== false) {
                setBlock((prev) => ({ ...prev, status: 'submitted', submittedValue: val }));
              }
            },
            onLocalPatch: () => undefined,
            ...rest,
          }}
        />
      </PrimitiveI18nProvider>
    ));
    return { ...view, setBlock };
  }

  test('SecretInput invokes native credential entry and submits only its reference', async () => {
    const globals = window as unknown as Record<string, unknown>;
    const previous = globals.__TAURI_INTERNALS__;
    const inputRef = 'genui:0123456789abcdef0123456789abcdef';
    const nativePrompt = mock(async (_command: string) => inputRef);
    globals.__TAURI_INTERNALS__ = { invoke: nativePrompt };
    const submitted: unknown[] = [];
    try {
      const view = renderSlice4Block(
        {
          type: 'SecretInput',
          props: { title: 'Staging Stripe Key', envVar: 'STRIPE_SECRET_KEY' },
        },
        {
          onSubmit: async (value) => {
            submitted.push(value);
          },
        },
      );
      expect(view.container.querySelector('input[type="password"]')).toBeNull();
      fireEvent.click(view.getByRole('button', { name: 'Provide secret' }));
      await waitFor(() => {
        expect(submitted).toEqual([{ inputRef, envVar: 'STRIPE_SECRET_KEY' }]);
        expect(view.container.querySelector('[data-secret-redacted="true"]')).toBeTruthy();
      });
      expect(nativePrompt).toHaveBeenCalledTimes(1);
      expect(nativePrompt.mock.calls[0]?.[0]).toBe('genui_secret_prompt');
      expect(view.container.textContent).not.toContain(inputRef);
    } finally {
      if (previous === undefined) delete globals.__TAURI_INTERNALS__;
      else globals.__TAURI_INTERNALS__ = previous;
    }
  });

  test('SecretInput masked field shows the placeholder and opens the native prompt', async () => {
    const globals = window as unknown as Record<string, unknown>;
    const previous = globals.__TAURI_INTERNALS__;
    const inputRef = 'genui:fedcba9876543210fedcba9876543210';
    const nativePrompt = mock(async (_command: string) => inputRef);
    globals.__TAURI_INTERNALS__ = { invoke: nativePrompt };
    const submitted: unknown[] = [];
    try {
      const view = renderSlice4Block(
        {
          type: 'SecretInput',
          props: {
            title: 'Staging Stripe API Key',
            envVar: 'STRIPE_SECRET_KEY',
            placeholder: 'sk_test_…',
          },
        },
        {
          onSubmit: async (value) => {
            submitted.push(value);
          },
        },
      );
      const field = view.container.querySelector<HTMLButtonElement>('.ura-masked-field-trigger');
      expect(field).toBeTruthy();
      expect(field?.textContent).toContain('sk_test_…');
      expect(view.container.textContent).toContain('redacted immediately after submit');
      expect(view.container.querySelector('input')).toBeNull();
      fireEvent.click(field as HTMLButtonElement);
      await waitFor(() => {
        expect(submitted).toEqual([{ inputRef, envVar: 'STRIPE_SECRET_KEY' }]);
      });
      expect(nativePrompt).toHaveBeenCalledTimes(1);
      expect(view.container.textContent).not.toContain(inputRef);
    } finally {
      if (previous === undefined) delete globals.__TAURI_INTERNALS__;
      else globals.__TAURI_INTERNALS__ = previous;
    }
  });

  test('PagedPrompt steps through multi-page grill session and submits all answers', async () => {
    const submitted: unknown[] = [];
    const view = renderSlice4Block(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Architecture Grill',
          pages: [
            {
              id: 'routing',
              question: 'Pick quote wiring',
              kind: 'choice',
              opts: [
                { id: 'callback', label: 'Host callback' },
                { id: 'context', label: 'Shared context' },
              ],
            },
            {
              id: 'notes',
              question: 'Any hard constraint?',
              kind: 'text',
              placeholder: 'Type constraint...',
            },
          ],
        },
      },
      {
        onSubmit: async (val) => {
          submitted.push(val);
        },
      },
    );

    expect(view.getByText('Question 1 of 2')).toBeTruthy();
    fireEvent.click(view.getByText('Host callback'));
    fireEvent.click(view.getByRole('button', { name: 'Next' }));
    expect(view.getByText('Question 2 of 2')).toBeTruthy();
    const ta = view.getByLabelText('Any hard constraint?') as HTMLTextAreaElement;
    fireEvent.input(ta, { target: { value: 'Zero chart deps' } });
    fireEvent.click(view.getByRole('button', { name: 'Submit all (2/2)' }));

    await waitFor(() => {
      expect(submitted).toEqual([{ answers: { routing: 'callback', notes: 'Zero chart deps' } }]);
    });
    expect(view.getByText('Completed (2/2)')).toBeTruthy();
  });

  test('PagedPrompt stays open and retryable if engine rejects submission', async () => {
    const view = renderSlice4Block(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Single Page',
          pages: [
            {
              id: 'p1',
              question: 'Pick one',
              kind: 'choice',
              opts: [{ id: 'a', label: 'Option A' }],
            },
          ],
        },
      },
      {
        autoAcceptSubmit: false,
        onSubmit: async () => {
          view.setBlock((prev) => ({
            ...prev,
            status: 'rejected',
            rejectionCode: 'invalid_value',
          }));
        },
      },
    );

    fireEvent.click(view.getByText('Option A'));
    fireEvent.click(view.getByRole('button', { name: 'Submit all (1/1)' }));

    await waitFor(() => {
      expect(view.queryByText('Completed (1/1)')).toBeNull();
    });
    expect(view.getByRole('button', { name: 'Submit all (1/1)' })).toBeTruthy();
  });

  test('StatRow, Chart (bar/line/donut/radar), InfoCardGrid, MediaCards, and CodeSnippet render cleanly', async () => {
    const stat = renderSlice4Block({
      type: 'StatRow',
      props: {
        items: [
          { value: '$7.30Mn', label: 'Total spend', delta: '+4.8%', deltaDir: 'up' },
          { value: '121.8%', label: 'ROI' },
        ],
      },
    });
    expect(stat.getByText('$7.30Mn')).toBeTruthy();
    expect(stat.getByText('+4.8%')).toBeTruthy();
    cleanup();

    for (const kind of ['bar', 'line', 'donut', 'radar'] as const) {
      const chart = renderSlice4Block({
        type: 'Chart',
        props: {
          title: `Demo ${kind}`,
          kind,
          labels: ['Jan', 'Feb', 'Mar'],
          series: [{ name: 'Revenue', values: [10, 20, 30], tone: 'accent' }],
        },
      });
      expect(chart.getByRole('img', { name: `Demo ${kind}` })).toBeTruthy();
      cleanup();
    }

    const donut = renderSlice4Block({
      type: 'Chart',
      props: {
        title: 'Revenue by region',
        kind: 'donut',
        labels: ['North America', 'EMEA', 'APAC', 'LATAM'],
        series: [{ name: 'Revenue', values: [7_420_000, 4_860_000, 2_750_000, 1_160_000] }],
        caption: 'Regional revenue breakdown',
        valuePrefix: '$',
        totalLabel: 'Total sales',
        itemsLabel: 'regions',
      },
    });
    expect(donut.getByText('$16.19M')).toBeTruthy();
    expect(donut.getByText('Total sales')).toBeTruthy();
    expect(donut.getByText('$7.42M · 46%')).toBeTruthy();
    expect(donut.getByText('$1.16M · 7%')).toBeTruthy();
    expect(donut.getByText('Regional revenue breakdown')).toBeTruthy();
    expect(donut.getByText('4 regions · 100%')).toBeTruthy();
    cleanup();

    const radar = renderSlice4Block({
      type: 'Chart',
      props: {
        title: 'Embedded cards vs legacy',
        kind: 'radar',
        labels: ['Speed', 'Contrast', 'Density'],
        series: [
          { name: 'Embedded', values: [88, 96, 50], tone: 'accent' },
          { name: 'Legacy', values: [64, 78, 58], tone: 'info' },
        ],
        caption: 'Embedded redesign vs legacy cards',
        max: 100,
        scaleLabel: '0–100 score',
      },
    });
    const speedRow = radar.container.querySelector('.ura-genui-radar-row');
    expect(speedRow?.textContent).toBe('Speed88 vs 64');
    expect(speedRow?.querySelector('.ura-genui-radar-val[data-tone="accent"]')?.textContent).toBe(
      '88',
    );
    expect(radar.getByText('Embedded redesign vs legacy cards')).toBeTruthy();
    expect(radar.getByText('3 axes · 0–100 score')).toBeTruthy();
    // Only the lead series marks its points, and it draws last so it sits on top.
    const polys = radar.container.querySelectorAll('.ura-genui-radar-poly');
    expect(polys[polys.length - 1]?.getAttribute('data-lead')).toBe('true');
    expect(radar.container.querySelectorAll('.ura-genui-radar-dot')).toHaveLength(3);
    // With max 100, a score of 50 sits halfway out along its spoke: 74 * 0.5 = 37.
    const [cx, cy] = [120, 108];
    const density = radar.container.querySelectorAll('.ura-genui-radar-dot')[2];
    const dx = Number(density?.getAttribute('cx')) - cx;
    const dy = Number(density?.getAttribute('cy')) - cy;
    expect(Math.round(Math.hypot(dx, dy))).toBe(37);
    // The radar names its series in the caption and rows, so it shows no header legend.
    expect(radar.container.querySelector('.ura-genui-chart-legend')).toBeNull();
    fireEvent.pointerEnter(speedRow as Element);
    expect(speedRow?.getAttribute('data-active')).toBe('true');
    expect(
      radar.container.querySelector('.ura-genui-radar-axis[data-active="true"]')?.textContent,
    ).toBe('Speed');
    cleanup();

    // Without a caption, the footer names the series so the rows still say whose value is whose.
    const uncaptioned = renderSlice4Block({
      type: 'Chart',
      props: {
        kind: 'radar',
        labels: ['Speed', 'Contrast', 'Density'],
        series: [
          { name: 'Alice', values: [88, 96, 50] },
          { name: 'Bob', values: [64, 78, 58] },
        ],
      },
    });
    expect(uncaptioned.getByText('Alice vs Bob')).toBeTruthy();
    cleanup();

    const grid = renderSlice4Block({
      type: 'InfoCardGrid',
      props: {
        title: 'Release Snapshot',
        chips: ['dev', '0 errors'],
        items: [
          {
            title: 'Primitives',
            metric: '42',
            metricContext: 'zero classList',
            tone: 'info',
            icon: 'grid',
          },
        ],
      },
    });
    expect(grid.getByText('Release Snapshot')).toBeTruthy();
    expect(grid.getByText('42')).toBeTruthy();
    // Chips sit above the section header, not inside its body.
    const chipRow = grid.container.querySelector('.ura-genui-info-chips');
    const section = grid.container.querySelector('.ura-genui-info-chips + *');
    expect(chipRow?.textContent).toContain('0 errors');
    expect(section?.textContent).toContain('Release Snapshot');
    expect(grid.container.querySelector('.ura-genui-info-icon[data-tone="info"] svg')).toBeTruthy();
    cleanup();

    expect(sanitizeMediaSrc('https://evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('//evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('/\\evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview\t1.png')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview\n1.png')).toBeNull();
    expect(sanitizeMediaSrc('javascript:alert(1)')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview.png')).toBe('/assets/preview.png');
    expect(sanitizeMediaSrc('asset://localhost/thumb.webp')).toBe('asset://localhost/thumb.webp');

    const media = renderSlice4Block({
      type: 'MediaCards',
      props: {
        title: 'Snapshots',
        layout: 'stack',
        items: [
          { variant: 'split', title: 'Dark Mode', src: '/assets/dark.png', chips: ['Dark'] },
          {
            variant: 'split',
            title: 'Remote Shot',
            src: 'https://evil.example/shot.png',
            badge: '1440 × 900',
          },
          { variant: 'overlay', title: 'Linked', href: 'javascript:alert(1)' },
          { variant: 'overlay', title: 'Docs', href: 'https://example.com/docs' },
        ],
      },
    });
    expect(media.getByText('Dark Mode')).toBeTruthy();
    expect(media.container.querySelector('.ura-media-chip')?.textContent).toBe('Dark');
    // A blocked source shows the placeholder glyph instead of loading the remote image.
    const remote = media.getByText('Remote Shot').closest('article');
    expect(remote?.querySelector('img')).toBeNull();
    expect(remote?.querySelector('.ura-media-placeholder svg')).toBeTruthy();
    expect(remote?.querySelector('.ura-media-badge')?.textContent).toBe('1440 × 900');
    // Only an http(s) link gets the overlay arrow.
    expect(media.getByText('Linked').closest('article')?.querySelector('a')).toBeNull();
    expect(
      media.getByText('Docs').closest('article')?.querySelector('a')?.getAttribute('href'),
    ).toBe('https://example.com/docs');
    cleanup();

    const code = renderSlice4Block({
      type: 'CodeSnippet',
      props: {
        filename: 'EmbeddedSection.tsx',
        language: 'TSX',
        code: 'const a = 1;\nconst b = 2;',
        highlightLines: [2],
      },
    });
    // The path is cut in the middle when it doesn't fit, with a file-type icon in place of the language badge.
    const head = code.container.querySelector('.ura-genui-snippet-head');
    expect(head?.querySelector('[data-middle-truncate="true"]')?.getAttribute('title')).toBe(
      'EmbeddedSection.tsx',
    );
    // The vendored Material icon once the set has loaded, its extension badge until then.
    const icon = head?.querySelector('.ura-file-icon, .ura-file-ext-icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    if (icon?.classList.contains('ura-file-ext-icon')) expect(icon.textContent).toBe('TX');
    expect(code.queryByText('TSX')).toBeNull();
    expect(code.container.querySelectorAll('[data-highlighted="true"]').length).toBe(1);
    cleanup();

    const midFile = renderSlice4Block({
      type: 'CodeSnippet',
      props: {
        filename: 'EmbeddedSection.tsx',
        language: 'tsx',
        code: "export function A() {\n  return 'a';\n}",
        highlightLines: [13],
        startLine: 12,
      },
    });
    const box = midFile.container.querySelector('.ura-genui-snippet-box');
    expect(box?.getAttribute('data-wrapped')).toBe('true');
    const numbers = Array.from(
      midFile.container.querySelectorAll('.ura-genui-snippet-ln'),
      (el) => el.textContent,
    );
    expect(numbers).toEqual(['12', '13', '14']);
    const marked = midFile.container.querySelector('[data-highlighted="true"]');
    expect(marked?.querySelector('.ura-genui-snippet-ln')?.textContent).toBe('13');
    await waitFor(
      () => {
        flush();
        const tokens = Array.from(
          midFile.container.querySelectorAll('.ura-shiki-tok[data-token-color]'),
          (element) => element.textContent,
        );
        expect(tokens).toContain('export');
        expect(tokens).toContain('a');
      },
      { timeout: 8000 },
    );
    const wrap = midFile.getByRole('button', { name: 'Wrap lines' });
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(wrap);
    flush();
    expect(box?.getAttribute('data-wrapped')).toBe('false');
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
  });
});
