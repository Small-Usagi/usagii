import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  CHOICE_CUSTOM_ANSWER_ID,
  MAX_INLINE_ATTACHMENT_DATA_URL_CHARS,
  UiActionResultSchema,
  UiSpecPatchSchema,
} from '@usagii/shared';
import { encode } from 'gpt-tokenizer';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { HandoffCompiler } from '../src/context/handoff-compiler';
import { TokenCounter } from '../src/context/tokenizer';
import {
  assembleStaticSystemPrefix,
  buildGenUiMcpTools,
  compileGenerativeUiPrompt,
  compileGenUiCatalogBundle,
  measureGenUiBundleTokens,
} from '../src/genui/catalog-compiler';
import {
  GenUiInteractionCoordinator,
  type PendingInteractiveMacro,
  redactSecretSubmission,
} from '../src/genui/interaction-coordinator';
import {
  GENUI_SEMANTIC_TOOL_NAMES,
  GenUiToolBridge,
  resolveTurnGenUiBundle,
} from '../src/genui/tool-bridge';

const threadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const turnId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherTurnId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('GenUiToolBridge, GenUiInteractionCoordinator, and HandoffCompiler prefix', () => {
  const originalFetch = globalThis.fetch;
  let networkAttempts = 0;

  beforeEach(() => {
    networkAttempts = 0;
    globalThis.fetch = Object.assign(
      () => {
        networkAttempts += 1;
        throw new Error('GenUI tool bridge must never call the network');
      },
      { preconnect: originalFetch.preconnect },
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    expect(networkAttempts).toBe(0);
  });

  test('streamed submissions stay reserved during append and can retry after append fails', () => {
    const coordinator = new GenUiInteractionCoordinator();
    const blockId = 'streamed-retry';
    coordinator.registerKnownBlock(threadId, turnId, blockId);
    const submit = {
      threadId,
      turnId,
      blockId,
      actionId: 'first',
      interaction: { kind: 'submit' as const, value: { choiceId: 'a' } },
    };
    const first = coordinator.handleInteractionDetailed(submit);
    expect(first.result.status).toBe('ok');
    const retry = { ...submit, actionId: 'retry' };
    expect(coordinator.handleInteractionDetailed(retry).result).toMatchObject({
      code: 'stale_action',
    });
    first.finishPersistence?.(false);
    const second = coordinator.handleInteractionDetailed(retry);
    expect(second.result.status).toBe('ok');
    second.finishPersistence?.(true);
    expect(coordinator.handleInteractionDetailed(retry).result).toMatchObject({
      code: 'stale_action',
    });
  });

  test.each([true, false])(
    'secret reservation survives staging expiry during append (persisted: %s)',
    (persisted) => {
      jest.useFakeTimers();
      try {
        const coordinator = new GenUiInteractionCoordinator();
        const ref = 'genui:0123456789abcdef0123456789abcdef';
        const blockId = 'secret';
        coordinator.registerKnownBlock(threadId, turnId, blockId);
        expect(coordinator.stageSecret(ref, new TextEncoder().encode('private'))).toBe(true);
        const submit = {
          threadId,
          turnId,
          blockId,
          actionId: 'submit',
          interaction: { kind: 'submit' as const, value: { inputRef: ref } },
        };
        const outcome = coordinator.handleInteractionDetailed(submit);
        jest.advanceTimersByTime(61_000);
        expect(coordinator.stageSecret(ref, new Uint8Array(1))).toBe(false);
        outcome.finishPersistence?.(persisted);
        expect(coordinator.takeEphemeralSecret(threadId, blockId)?.value).toBe(
          persisted ? 'private' : undefined,
        );
        if (!persisted) expect(coordinator.handleInteraction(submit).status).toBe('rejected');
      } finally {
        jest.useRealTimers();
      }
    },
  );

  test('render_diagram immediately emits a completed unified ui_spec_patch and returns { rendered: true }', async () => {
    const patches: unknown[] = [];
    const coordinator = new GenUiInteractionCoordinator();
    const bridge = new GenUiToolBridge({
      coordinator,
      onPatch: (patch) => patches.push(patch),
    });

    const controller = new AbortController();
    const result = await bridge.executeToolCall({
      threadId,
      turnId,
      callId: 'call-1',
      toolName: 'render_diagram',
      rawArguments: '{"kind":"flowchart","code":"A["Hello"]-->B",}',
      signal: controller.signal,
    });

    expect(result).toEqual({ rendered: true });
    expect(patches).toHaveLength(1);
    const parsed = UiSpecPatchSchema.parse(patches[0]);
    expect(parsed.sourceTier).toBe('guided-tools');
    expect(parsed.isComplete).toBe(true);
    expect(parsed.patches).toEqual([
      { op: 'add', path: '/root', value: 'main' },
      {
        op: 'add',
        path: '/elements/main',
        value: { type: 'Diagram', props: { kind: 'flowchart', code: 'A["Hello"]-->B' } },
      },
    ]);
  });

  test('ask_user_choice suspends until single-use correlated submit and rejects duplicate/stale/wrong-turn/invalid submits', async () => {
    const patches: Array<ReturnType<typeof UiSpecPatchSchema.parse>> = [];
    const results: Array<ReturnType<typeof UiActionResultSchema.parse>> = [];
    const coordinator = new GenUiInteractionCoordinator({
      onActionResult: (_threadId, result) => results.push(UiActionResultSchema.parse(result)),
    });
    const bridge = new GenUiToolBridge({
      coordinator,
      onPatch: (patch) => patches.push(UiSpecPatchSchema.parse(patch)),
    });

    const controller = new AbortController();
    const pendingPromise = bridge.executeToolCall({
      threadId,
      turnId,
      callId: 'call-choice',
      toolName: 'ask_user_choice',
      rawArguments:
        '{"q":"Pick database","opts":[{"id":"pg","label":"PostgreSQL"},{"id":"sqlite","label":"SQLite",}],}',
      signal: controller.signal,
    });

    expect(patches).toHaveLength(1);
    const firstPatch = patches[0];
    if (!firstPatch) throw new Error('expected Choice patch');
    const blockId = firstPatch.blockId;
    expect(firstPatch.patches[1]).toEqual({
      op: 'add',
      path: '/elements/main',
      value: {
        type: 'Choice',
        props: {
          q: 'Pick database',
          opts: [
            { id: 'pg', label: 'PostgreSQL' },
            { id: 'sqlite', label: 'SQLite' },
          ],
        },
      },
    });

    // Wrong turn rejected
    const wrongTurn = coordinator.handleInteraction({
      threadId,
      turnId: otherTurnId,
      blockId,
      actionId: 'act-wrong-turn',
      interaction: { kind: 'submit', value: { id: 'pg' } },
    });
    expect(wrongTurn).toMatchObject({ status: 'rejected', code: 'wrong_turn' });

    // Unknown block rejected
    const notFound = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId: 'missing-block',
      actionId: 'act-missing',
      interaction: { kind: 'submit', value: { id: 'pg' } },
    });
    expect(notFound).toMatchObject({ status: 'rejected', code: 'not_found' });

    // Invalid option ID rejected
    const invalidChoice = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: 'act-invalid',
      interaction: { kind: 'submit', value: { id: 'mongo' } },
    });
    expect(invalidChoice).toMatchObject({ status: 'rejected', code: 'invalid_value' });

    // Non-blocking local UI state action succeeds without resolving the blocking tool
    const localAction = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: 'act-local',
      interaction: {
        kind: 'local',
        patches: [{ op: 'add', path: '/state/hovered', value: 'pg' }],
      },
    });
    expect(localAction).toEqual({
      type: 'ui_action_result',
      turnId,
      blockId,
      actionId: 'act-local',
      status: 'ok',
    });

    // Duplicate local action is single-use: replaying the same (turn, block, action) is stale.
    const localReplay = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: 'act-local',
      interaction: {
        kind: 'local',
        patches: [{ op: 'add', path: '/state/hovered', value: 'pg' }],
      },
    });
    expect(localReplay).toMatchObject({ status: 'rejected', code: 'stale_action' });

    // Local actions must target a block this turn actually emitted.
    const localUnknownBlock = coordinator.handleInteraction({
      threadId,
      turnId: otherTurnId,
      blockId: 'never-emitted',
      actionId: 'act-local-unknown',
      interaction: {
        kind: 'local',
        patches: [{ op: 'add', path: '/state/hovered', value: 'pg' }],
      },
    });
    expect(localUnknownBlock).toMatchObject({ status: 'rejected', code: 'not_found' });

    // Local actions may only mutate ephemeral UI state, never the rendered spec or its root.
    const localSpecMutation = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: 'act-local-root',
      interaction: {
        kind: 'local',
        patches: [{ op: 'replace', path: '/elements/main', value: { type: 'Text' } }],
      },
    });
    expect(localSpecMutation).toMatchObject({ status: 'rejected', code: 'invalid_value' });

    // Valid correlated submit settles the tool call
    const ok = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: 'act-ok',
      interaction: { kind: 'submit', value: { id: 'sqlite' } },
    });
    expect(ok).toEqual({
      type: 'ui_action_result',
      turnId,
      blockId,
      actionId: 'act-ok',
      status: 'ok',
    });

    const toolResult = await pendingPromise;
    expect(toolResult).toEqual({ choiceId: 'sqlite', label: 'SQLite' });

    // Duplicate/late submit rejected as stale_action
    const dup = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: 'act-dup',
      interaction: { kind: 'submit', value: { id: 'pg' } },
    });
    expect(dup).toMatchObject({ status: 'rejected', code: 'stale_action' });
    expect(results.length).toBeGreaterThanOrEqual(6);
  });

  test('request_user_form validates typed fields and aborts cleanly in <250ms on parent AbortSignal', async () => {
    const patches: Array<ReturnType<typeof UiSpecPatchSchema.parse>> = [];
    const coordinator = new GenUiInteractionCoordinator();
    const bridge = new GenUiToolBridge({
      coordinator,
      onPatch: (patch) => patches.push(UiSpecPatchSchema.parse(patch)),
    });

    // Valid submit flow
    const c1 = new AbortController();
    const formPromise = bridge.executeToolCall({
      threadId,
      turnId,
      callId: 'call-form-1',
      toolName: 'request_user_form',
      rawArguments: JSON.stringify({
        title: 'Deploy Config',
        fields: [
          { name: 'env', label: 'Environment', type: 'select', opts: ['staging', 'prod'] },
          { name: 'replicas', label: 'Replicas', type: 'number', def: 2 },
          { name: 'dryRun', label: 'Dry Run', type: 'boolean', def: true },
        ],
      }),
      signal: c1.signal,
    });
    const firstFormPatch = patches[0];
    if (!firstFormPatch) throw new Error('expected Form patch');
    const block1 = firstFormPatch.blockId;

    // Invalid number type rejected
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: block1,
        actionId: 'f-bad',
        interaction: { kind: 'submit', value: { env: 'prod', replicas: 'two', dryRun: false } },
      }),
    ).toMatchObject({ status: 'rejected', code: 'invalid_value' });

    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: block1,
        actionId: 'f-ok',
        interaction: { kind: 'submit', value: { env: 'prod', replicas: 3, dryRun: false } },
      }),
    ).toMatchObject({ status: 'ok' });

    expect(await formPromise).toEqual({ values: { env: 'prod', replicas: 3, dryRun: false } });

    // Abort SLA <250ms
    const c2 = new AbortController();
    const abortPromise = bridge.executeToolCall({
      threadId,
      turnId,
      callId: 'call-form-2',
      toolName: 'request_user_form',
      rawArguments: JSON.stringify({
        title: 'Cancel Me',
        fields: [{ name: 'note', label: 'Note', type: 'text' }],
      }),
      signal: c2.signal,
    });

    const started = performance.now();
    c2.abort();
    const abortedResult = await abortPromise;
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(250);
    expect(abortedResult).toEqual({ aborted: true });
    expect(GENUI_SEMANTIC_TOOL_NAMES.has('request_user_form')).toBe(true);
  });

  test('resolveTurnGenUiBundle degrades unbridged ACP guided-tools cleanly and HandoffCompiler preserves deterministic prefixHash', async () => {
    const degraded = resolveTurnGenUiBundle({
      providerId: 'deepseek',
      modelId: 'deepseek/deepseek-v3',
      renderMode: 'auto',
      route: 'acp',
    });
    expect(degraded.effectiveTier).toBe('frontier-spec');
    expect(degraded.degradedReason).toBe('acp_guided_tools_unbridged');
    expect(degraded.tools).toEqual([]);
    expect(degraded.systemBlock.length).toBeGreaterThan(0);

    const tokenCounter = new TokenCounter();
    const compiler = new HandoffCompiler({
      astLedger: new AstWorkingSetLedger({ tokenCounter }),
      tokenCounter,
    });
    const baseInput = {
      packetId: 'pkt-1',
      threadId,
      rows: [
        {
          seq: '1',
          turnId,
          presetId: 'builder' as const,
          kind: 'turn.started',
          payloadJson: JSON.stringify({ prompt: 'Inspect architecture' }),
        },
        {
          seq: '2',
          turnId,
          presetId: 'builder' as const,
          kind: 'text.range',
          payloadJson: JSON.stringify({ text: 'Architecture summary.' }),
        },
      ],
      source: {
        route: 'openrouter' as const,
        harnessId: null,
        modelId: 'openai/gpt-6',
        providerId: 'openai',
      },
      target: {
        route: 'acp' as const,
        harnessId: 'claude-code',
        modelId: 'claude-sonnet-4-5',
        providerId: 'anthropic',
      },
      presetInstructions: 'STATIC_PRESET\n\nAGENTS_MD\n\nSKILL_MD',
      genUiTier: 'frontier-spec' as const,
      genUiRenderMode: 'auto' as const,
    };

    const run1 = await compiler.compile(baseInput);
    const run2 = await compiler.compile(baseInput);
    const textOnly = await compiler.compile({
      ...baseInput,
      genUiRenderMode: 'text-only' as const,
    });

    expect(run1.packet?.prefixHash).toBeDefined();
    expect(run1.packet?.prefixHash).toBe(run2.packet?.prefixHash);
    expect(run1.packet?.prefixHash).not.toBe(textOnly.packet?.prefixHash);
  });

  test('coordinator supports multi-select Choice, Form attached notes, Dismissal, and streamed interactive blocks', async () => {
    const coordinator = new GenUiInteractionCoordinator();

    // 1. Multi-select Choice with note
    const multiPromise = coordinator.awaitInteraction({
      threadId,
      turnId,
      blockId: 'blk-multi',
      macro: {
        type: 'Choice',
        props: {
          q: 'Pick targets',
          multiple: true,
          opts: [
            { id: 'web', label: 'Web' },
            { id: 'desktop', label: 'Desktop' },
          ],
        },
      },
    });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-multi',
        actionId: 'act-multi',
        interaction: { kind: 'submit', value: { choiceIds: ['web', 'desktop'], note: 'Both!' } },
      }),
    ).toMatchObject({ status: 'ok' });
    expect(await multiPromise).toEqual({
      choiceIds: ['web', 'desktop'],
      labels: ['Web', 'Desktop'],
      note: 'Both!',
    });

    // 2. Form with structured { values, note } envelope (still rejecting undeclared fields)
    const formPromise = coordinator.awaitInteraction({
      threadId,
      turnId,
      blockId: 'blk-form-note',
      macro: {
        type: 'Form',
        props: {
          title: 'Release',
          fields: [{ name: 'tag', label: 'Tag', type: 'text' }],
        },
      },
    });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-form-note',
        actionId: 'act-form-bad',
        interaction: { kind: 'submit', value: { values: { tag: 'v1', extra: 1 }, note: 'hi' } },
      }),
    ).toMatchObject({ status: 'rejected', code: 'invalid_value' });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-form-note',
        actionId: 'act-form-ok',
        interaction: { kind: 'submit', value: { values: { tag: 'v1.0.0' }, note: 'Ship it' } },
      }),
    ).toMatchObject({ status: 'ok' });
    expect(await formPromise).toEqual({ values: { tag: 'v1.0.0' }, note: 'Ship it' });

    // 3. Explicit dismissal on Choice
    const dismissPromise = coordinator.awaitInteraction({
      threadId,
      turnId,
      blockId: 'blk-dismiss',
      macro: {
        type: 'Choice',
        props: { q: 'Optional?', opts: [{ id: 'a', label: 'A' }] },
      },
    });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-dismiss',
        actionId: 'act-dismiss',
        interaction: { kind: 'submit', value: { dismissed: true, note: 'Skip for now' } },
      }),
    ).toMatchObject({ status: 'ok' });
    expect(await dismissPromise).toEqual({ dismissed: true, note: 'Skip for now' });

    // 4. Streamed non-blocking interactive block (registerKnownBlock) settles once then stale_action
    coordinator.registerKnownBlock(threadId, turnId, 'blk-streamed-openui');
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-streamed-openui',
        actionId: 'act-stream-1',
        interaction: { kind: 'submit', value: { choiceId: 'staging' } },
      }),
    ).toMatchObject({ status: 'ok' });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-streamed-openui',
        actionId: 'act-stream-2',
        interaction: { kind: 'submit', value: { choiceId: 'prod' } },
      }),
    ).toMatchObject({ status: 'rejected', code: 'stale_action' });

    // 5. Independent child settlement via componentKey (e.g. Stack([Choice, Choice]))
    coordinator.registerKnownBlock(threadId, turnId, 'blk-stack-choices');
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-stack-choices',
        actionId: 'act-stack-1',
        interaction: { kind: 'submit', value: { componentKey: 'c1', choiceId: 'a' } },
      }),
    ).toMatchObject({ status: 'ok' });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-stack-choices',
        actionId: 'act-stack-1-dup',
        interaction: { kind: 'submit', value: { componentKey: 'c1', choiceId: 'b' } },
      }),
    ).toMatchObject({ status: 'rejected', code: 'stale_action' });
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-stack-choices',
        actionId: 'act-stack-2',
        interaction: { kind: 'submit', value: { componentKey: 'c2', choiceId: 'x' } },
      }),
    ).toMatchObject({ status: 'ok' });

    // 6. Streamed SecretInput redeems a private reference and drops it from durable data
    coordinator.registerKnownBlock(threadId, turnId, 'blk-secret-stream');
    const secretPayload = {
      componentKey: 'sec1',
      inputRef: 'genui:0123456789abcdef0123456789abcdef',
      maskedPreview: '••••••••••••1234',
      envVar: 'API_KEY',
    };
    expect(
      coordinator.stageSecret(
        secretPayload.inputRef,
        new TextEncoder().encode('sk-live-secret-1234'),
      ),
    ).toBe(true);
    expect(
      coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: 'blk-secret-stream',
        actionId: 'act-secret-1',
        interaction: { kind: 'submit', value: secretPayload },
      }),
    ).toMatchObject({ status: 'ok' });
    const ephemeral = coordinator.takeEphemeralSecret(threadId, 'blk-secret-stream', 'sec1');
    expect(ephemeral?.value).toBe('sk-live-secret-1234');
    expect(ephemeral?.envVar).toBe('API_KEY');
    expect(coordinator.takeEphemeralSecret(threadId, 'blk-secret-stream', 'sec1')).toBeUndefined();

    const redacted = redactSecretSubmission(secretPayload) as Record<string, unknown>;
    expect(redacted.inputRef).toBeUndefined();
    expect(redacted.redacted).toBe(true);
    expect(redacted.maskedPreview).toBe('••••••••••••1234');
  });
});

const budgetTiers = ['frontier-spec', 'guided-tools', 'markdown-only'] as const;
const budgetModes = ['auto', 'cards', 'text-only'] as const;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

describe('GenUI frozen catalog budgets', () => {
  for (const tier of budgetTiers) {
    for (const mode of budgetModes) {
      test(`${tier}/${mode} fits its full serialized budget and stays immutable`, () => {
        const bundle = compileGenUiCatalogBundle(tier, mode);
        const disabled = tier === 'markdown-only' || mode === 'text-only';
        const promptTokens = encode(bundle.systemBlock).length;
        const toolTokens =
          bundle.tools.length === 0 ? 0 : encode(JSON.stringify(bundle.tools)).length;
        // Expanded 10-macro visual-first catalog with 1-line example fits under 380 BPE tokens
        // for frontier-spec (380 incl. Chart + KeyValueCard + typed children:any[] / def?:any)
        // and 360 BPE tokens total for guided-tools (357 = 118 prompt + 239 tool schemas).
        const budget = disabled ? 0 : tier === 'guided-tools' ? 360 : 380;
        expect(promptTokens + toolTokens).toBeLessThanOrEqual(budget);
        expect(measureGenUiBundleTokens(bundle)).toEqual({
          promptBpeTokens: promptTokens,
          serializedToolsBpeTokens: toolTokens,
          totalBpeTokens: promptTokens + toolTokens,
        });
        expect(bundle.tools).toHaveLength(!disabled && tier === 'guided-tools' ? 3 : 0);
        if (disabled) {
          expect(bundle.systemBlock).toBe('');
        } else {
          expect(bundle.systemBlock.length).toBeGreaterThan(0);
        }
        if (!disabled && tier === 'frontier-spec') {
          // 530 since the Calculator frame, Segmented and the live controls and read-outs joined (490 after compact Chart/KeyValueCard signatures).
          expect(
            new TokenCounter().countTokens(bundle.systemBlock, 'anthropic'),
          ).toBeLessThanOrEqual(530);
          for (const macro of [
            'Chart(',
            'Diagram',
            'Table',
            'Choice',
            'Form',
            'Tabs',
            'KeyValueCard(',
            'children:any[]',
            'def?:any',
          ]) {
            expect(bundle.systemBlock).toContain(macro);
          }
          expect(bundle.systemBlock).toMatch(/Graphs\/charts\/trends: Chart\(/i);
          expect(bundle.systemBlock).toMatch(/Flows\/seq\/ER only: Diagram/i);
        }
        const before = digest(bundle);
        for (let turn = 0; turn < 20; turn += 1) {
          expect(digest(compileGenUiCatalogBundle(tier, mode))).toBe(before);
          expect(digest(compileGenerativeUiPrompt(tier, mode))).toBe(before);
        }
        expect(Object.isFrozen(bundle)).toBe(true);
        expect(Object.isFrozen(bundle.tools)).toBe(true);
      });
    }
  }

  test('guided schema bytes preserve every compact semantic parameter and mandatory rules', () => {
    const bundle = compileGenUiCatalogBundle('guided-tools', 'auto');
    const schemas = JSON.stringify(bundle.tools);
    for (const name of ['ask_user_choice', 'request_user_form', 'render_diagram']) {
      expect(schemas).toContain(name);
    }
    for (const field of [
      'q',
      'opts',
      'id',
      'label',
      'desc',
      'title',
      'fields',
      'name',
      'type',
      'def',
      'kind',
      'code',
      'text',
      'number',
      'segmented',
      'checkbox',
      'flowchart',
      'sequence',
      'er',
    ]) {
      expect(schemas).toContain(`"${field}"`);
    }
    expect(bundle.systemBlock).toMatch(/must|required|always/i);
    expect(bundle.systemBlock).toMatch(/choice|choose/i);
    expect(bundle.systemBlock).toMatch(/form|fields/i);
    expect(bundle.systemBlock).toMatch(/diagram/i);
    expect(bundle.systemBlock).toContain(
      'Chart(title?:str,kind:"bar"|"line"|"donut"|"radar",labels:str[],series:{name:str,values:num[],tone?}[])',
    );
    expect(bundle.systemBlock).toMatch(/never graphs\/charts/i);
    const mcpDiagram = buildGenUiMcpTools(['render_diagram'])[0];
    expect(mcpDiagram?.description).toMatch(/never for numeric graphs, charts, or trends/i);
    expect(mcpDiagram?.description).toContain('Chart');
  });

  test('unbridged ACP never advertises tools that it cannot execute', () => {
    const bundle = compileGenUiCatalogBundle('guided-tools', 'cards', {
      routeSupportsSemanticTools: false,
    });
    expect(bundle.effectiveTier).toBe('frontier-spec');
    expect(bundle.degradedReason).toBe('acp_guided_tools_unbridged');
    expect(bundle.systemBlock.length).toBeGreaterThan(0);
    expect(bundle.tools).toEqual([]);
    expect(measureGenUiBundleTokens(bundle).totalBpeTokens).toBeGreaterThan(0);
  });

  test('static GenUI block follows instructions and precedes dynamic context', () => {
    const bundle = compileGenUiCatalogBundle('frontier-spec', 'auto');
    const prefix = assembleStaticSystemPrefix(['BASE', 'AGENTS', 'SKILLS'], bundle);
    expect(prefix).toBe(`BASE\n\nAGENTS\n\nSKILLS\n\n${bundle.systemBlock}`);
    for (const dynamic of ['TURN ONE', 'TURN TWO']) {
      const prompt = `${prefix}\n\n${dynamic}`;
      expect(prompt.indexOf(bundle.systemBlock)).toBeLessThan(prompt.indexOf(dynamic));
      expect(prompt.startsWith(prefix)).toBe(true);
    }
  });
});

describe('GenUiInteractionCoordinator custom answers and attachments', () => {
  const screenshot = {
    name: 'pasted-image.png',
    mimeType: 'image/png',
    sizeBytes: 12,
    dataUrl: 'data:image/png;base64,AAAA',
  };

  function choice(props: Partial<Extract<PendingInteractiveMacro, { type: 'Choice' }>['props']>) {
    return {
      type: 'Choice',
      props: {
        q: 'Pick a strategy',
        opts: [
          { id: 'a', label: 'Option A' },
          { id: 'b', label: 'Option B' },
        ],
        ...props,
      },
    } as PendingInteractiveMacro;
  }

  function setupCustom(macro: PendingInteractiveMacro, blockId: string) {
    const coordinator = new GenUiInteractionCoordinator();
    const answer = coordinator.awaitInteraction({ threadId, turnId, blockId, macro });
    let seq = 0;
    const submit = (value: unknown) => {
      seq += 1;
      return coordinator.handleInteraction({
        threadId,
        turnId,
        blockId,
        actionId: `act-${blockId}-${seq}`,
        interaction: { kind: 'submit', value },
      } as Parameters<GenUiInteractionCoordinator['handleInteraction']>[0]);
    };
    return { answer, submit };
  }

  test('single Choice accepts the "Other" pick with a typed answer when allowCustomAnswer is on', async () => {
    const { answer, submit } = setupCustom(choice({ allowCustomAnswer: true }), 'blk-other');
    expect(submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID })).toMatchObject({
      status: 'rejected',
      code: 'invalid_value',
    });
    expect(
      submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID, customAnswer: '  Use a canary rollout  ' }),
    ).toMatchObject({ status: 'ok' });
    expect(await answer).toEqual({
      choiceId: CHOICE_CUSTOM_ANSWER_ID,
      label: 'Use a canary rollout',
      customAnswer: 'Use a canary rollout',
    });
  });

  test('single Choice accepts "Other" with only an attached file', async () => {
    const { answer, submit } = setupCustom(choice({ allowCustomAnswer: true }), 'blk-other-file');
    expect(submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID, attachments: [screenshot] })).toMatchObject({
      status: 'ok',
    });
    expect(await answer).toEqual({
      choiceId: CHOICE_CUSTOM_ANSWER_ID,
      label: 'Other',
      attachments: [screenshot],
    });
  });

  test('custom answers are rejected when the card did not offer "Other"', () => {
    const { submit } = setupCustom(choice({}), 'blk-no-other');
    expect(
      submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID, customAnswer: 'Something else' }),
    ).toMatchObject({ status: 'rejected', code: 'invalid_value' });
    expect(submit({ choiceId: 'a', customAnswer: 'Something else' })).toMatchObject({
      status: 'rejected',
      code: 'invalid_value',
    });
  });

  test('multi Choice accepts "Other" alone and alongside listed options', async () => {
    const first = setupCustom(
      choice({ multiple: true, allowCustomAnswer: true }),
      'blk-multi-other',
    );
    expect(first.submit({ choiceIds: [] })).toMatchObject({ status: 'rejected' });
    expect(first.submit({ choiceIds: [], customAnswer: 'Tablet' })).toMatchObject({
      status: 'ok',
    });
    expect(await first.answer).toEqual({ choiceIds: [], labels: [], customAnswer: 'Tablet' });

    const second = setupCustom(
      choice({ multiple: true, allowCustomAnswer: true }),
      'blk-multi-mixed',
    );
    expect(
      second.submit({ choiceIds: ['b'], customAnswer: 'Tablet', note: 'Both please' }),
    ).toMatchObject({ status: 'ok' });
    expect(await second.answer).toEqual({
      choiceIds: ['b'],
      labels: ['Option B'],
      customAnswer: 'Tablet',
      note: 'Both please',
    });
  });

  test('note attachments pass through on a listed pick and on Dismiss when the card offers files', async () => {
    const picked = setupCustom(choice({ allowCustomAnswer: true }), 'blk-note-file');
    expect(
      picked.submit({ choiceId: 'a', note: 'See screenshot', attachments: [screenshot] }),
    ).toMatchObject({ status: 'ok' });
    expect(await picked.answer).toEqual({
      choiceId: 'a',
      label: 'Option A',
      attachments: [screenshot],
      note: 'See screenshot',
    });

    const dismissed = setupCustom(choice({ allowCustomAnswer: true }), 'blk-dismiss-file');
    expect(dismissed.submit({ dismissed: true, attachments: [screenshot] })).toMatchObject({
      status: 'ok',
    });
    expect(await dismissed.answer).toEqual({ dismissed: true, attachments: [screenshot] });
  });

  test('files are rejected from a card that did not offer them', () => {
    const reject = { status: 'rejected', code: 'invalid_value' };
    const plain = setupCustom(choice({}), 'blk-plain-files');
    expect(plain.submit({ choiceId: 'a', attachments: [screenshot] })).toMatchObject(reject);
    expect(plain.submit({ dismissed: true, attachments: [screenshot] })).toMatchObject(reject);
    expect(plain.submit({ choiceId: 'a', note: 'fine' })).toMatchObject({ status: 'ok' });

    const form = setupCustom(
      {
        type: 'Form',
        props: { title: 'Details', fields: [{ name: 'n', label: 'Name', type: 'text' }] },
      } as PendingInteractiveMacro,
      'blk-form-files',
    );
    expect(form.submit({ dismissed: true, attachments: [screenshot] })).toMatchObject(reject);

    const paged = setupCustom(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Pick',
          pages: [{ id: 'p', question: 'Which?', kind: 'choice', opts: [{ id: 'x', label: 'X' }] }],
        },
      } as PendingInteractiveMacro,
      'blk-paged-choice-files',
    );
    expect(paged.submit({ answers: { p: 'x' }, attachments: { p: [screenshot] } })).toMatchObject(
      reject,
    );
  });

  test('a deferred submit for a known streamed block follows the same card rules', () => {
    const coordinator = new GenUiInteractionCoordinator();
    const blockId = 'blk-streamed';
    coordinator.registerKnownBlockPatch(threadId, turnId, blockId, [
      { op: 'add', path: '/root', value: 'main' },
      { op: 'add', path: '/elements/main', value: choice({}) },
    ]);
    let seq = 0;
    const submit = (value: unknown, id = blockId) => {
      seq += 1;
      return coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: id,
        actionId: `act-deferred-${seq}`,
        interaction: { kind: 'submit', value },
      } as Parameters<GenUiInteractionCoordinator['handleInteraction']>[0]);
    };
    const reject = { status: 'rejected', code: 'invalid_value' };
    expect(submit({ choiceId: 'a', attachments: [screenshot] })).toMatchObject(reject);
    expect(submit({ choiceId: 'zzz' })).toMatchObject(reject);
    expect(submit({ choiceId: 'a' })).toMatchObject({ status: 'ok' });

    // A block whose macro is not known still gets the size and shape limits.
    coordinator.registerKnownBlock(threadId, turnId, 'blk-opaque');
    expect(submit({ customAnswer: 'x'.repeat(5000) }, 'blk-opaque')).toMatchObject(reject);
    expect(submit({ attachments: [{ name: 'x' }] }, 'blk-opaque')).toMatchObject(reject);
    expect(submit({ attachments: { page: [screenshot] } }, 'blk-opaque')).toMatchObject({
      status: 'ok',
    });
  });

  test('malformed or oversized attachments are rejected', () => {
    const { submit } = setupCustom(choice({ allowCustomAnswer: true }), 'blk-bad-files');
    const reject = { status: 'rejected', code: 'invalid_value' };
    expect(submit({ choiceId: 'a', attachments: 'nope' })).toMatchObject(reject);
    expect(submit({ choiceId: 'a', attachments: [{ ...screenshot, extra: 1 }] })).toMatchObject(
      reject,
    );
    expect(
      submit({ choiceId: 'a', attachments: [{ ...screenshot, dataUrl: 'https://example.com' }] }),
    ).toMatchObject(reject);
    expect(
      submit({
        choiceId: 'a',
        attachments: [
          {
            ...screenshot,
            dataUrl: `data:image/png;base64,${'A'.repeat(MAX_INLINE_ATTACHMENT_DATA_URL_CHARS)}`,
          },
        ],
      }),
    ).toMatchObject(reject);
    expect(
      submit({ choiceId: 'a', attachments: Array.from({ length: 7 }, () => screenshot) }),
    ).toMatchObject(reject);
    expect(submit({ dismissed: true, attachments: [{ name: 'x' }] })).toMatchObject(reject);
  });

  test('PagedPrompt passes per-page attachments through and rejects unknown pages', async () => {
    const macro = {
      type: 'PagedPrompt',
      props: {
        title: 'Bug report',
        pages: [{ id: 'steps', question: 'What happened?', kind: 'text' }],
      },
    } as PendingInteractiveMacro;
    const { answer, submit } = setupCustom(macro, 'blk-paged-files');
    expect(
      submit({ answers: { steps: 'It crashed' }, attachments: { other: [screenshot] } }),
    ).toMatchObject({ status: 'rejected', code: 'invalid_value' });
    expect(
      submit({ answers: { steps: 'It crashed' }, attachments: { steps: [screenshot] } }),
    ).toMatchObject({ status: 'ok' });
    expect(await answer).toEqual({
      answers: { steps: 'It crashed' },
      attachments: { steps: [screenshot] },
    });
  });
});
