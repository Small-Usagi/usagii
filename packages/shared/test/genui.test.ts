import { describe, expect, test } from 'bun:test';
import {
  AGENT_EVENT_VERSION,
  agentEventSchema,
  decodeMessage,
  encodeMessage,
  endpointModelSchema,
  harnessModelSchema,
  inferUiCapabilityTier,
  JsonPatchOpSchema,
  McpUiResourceDescriptorSchema,
  MESSAGE_TYPES,
  modelRouteRecordSchema,
  normalizeUiMacro,
  ProtocolError,
  providerModelAddSchema,
  resolveUiCapabilityTier,
  UiActionResultSchema,
  UiCapabilityTierSchema,
  UiInteractionSubmitSchema,
  type UiMacro,
  UiMacroSchema,
  UiRenderModeSchema,
  UiSpecPatchSchema,
} from '../src';
import { decodeDurableMessage, encodeDurableMessage } from '../src/turn-protocol';

const threadId = '00000000-0000-4000-8000-000000000001';
const turnId = '00000000-0000-4000-8000-000000000002';
const macros: UiMacro[] = [
  { type: 'Diagram', props: { kind: 'flowchart', code: 'A-->B' } },
  { type: 'Table', props: { cols: ['Name'], rows: [['Ada']], sortable: true } },
  { type: 'Choice', props: { q: 'Choose', opts: [{ id: 'a', label: 'A', desc: 'First' }] } },
  {
    type: 'Form',
    props: {
      title: 'Details',
      fields: [
        { name: 'name', label: 'Name', type: 'text', def: { nested: [1, true, null] } },
        { name: 'count', label: 'Count', type: 'number', def: 3 },
        { name: 'mode', label: 'Mode', type: 'select', opts: ['a', 'b'] },
        { name: 'enabled', label: 'Enabled', type: 'boolean', def: false },
      ],
    },
  },
  { type: 'Tabs', props: { items: [{ label: 'A', body: 'Content' }] } },
  { type: 'KeyValueCard', props: { title: 'Info', items: [{ k: 'Name', v: 'Ada' }] } },
];

describe('shared GenUI contracts', () => {
  test('keeps exactly three tiers and render modes', () => {
    expect(UiCapabilityTierSchema.options).toEqual([
      'frontier-spec',
      'guided-tools',
      'markdown-only',
    ]);
    expect(UiRenderModeSchema.options).toEqual(['auto', 'cards', 'text-only']);
  });

  for (const macro of macros) {
    test(`round-trips compact ${macro.type} and separates strict wire from model normalization`, () => {
      expect(UiMacroSchema.parse(macro)).toEqual(macro);
      const candidate = { ...macro, extra: true, props: { ...macro.props, style: 'fixed' } };
      expect(UiMacroSchema.safeParse(candidate).success).toBe(false);
      expect(normalizeUiMacro(candidate)).toEqual(macro);
    });
  }

  test('keeps Choice allowCustomAnswer through model normalization', () => {
    const opts = [{ id: 'a', label: 'A' }];
    for (const allowCustomAnswer of [true, false]) {
      expect(
        normalizeUiMacro({ type: 'Choice', props: { q: 'Choose', opts, allowCustomAnswer } }),
      ).toEqual({ type: 'Choice', props: { q: 'Choose', opts, allowCustomAnswer } });
    }
    expect(normalizeUiMacro({ type: 'Choice', props: { q: 'Choose', opts } })).toEqual({
      type: 'Choice',
      props: { q: 'Choose', opts },
    });
  });

  test('keeps card Choice meta and tag through model normalization', () => {
    const opts = [
      {
        id: 'focused',
        label: 'Focused Chat',
        desc: 'Single canvas',
        meta: '1 pane',
        tag: 'Default',
      },
    ];
    expect(
      normalizeUiMacro({
        type: 'Choice',
        props: { q: 'Layout', layout: 'cards', opts: [{ ...opts[0], icon: 'x' }] },
      }),
    ).toEqual({ type: 'Choice', props: { q: 'Layout', layout: 'cards', opts } });
  });

  test('rejects micro-primitives, invalid fields and duplicate input identifiers', () => {
    for (const type of ['Box', 'Row', 'Col', 'Text', 'McpUiResource']) {
      expect(() => normalizeUiMacro({ type, props: {} })).toThrow();
    }
    expect(
      UiMacroSchema.safeParse({ type: 'Table', props: { cols: ['A'], rows: [['x', 'y']] } })
        .success,
    ).toBe(false);
    expect(
      UiMacroSchema.safeParse({ type: 'Diagram', props: { kind: 'html', code: 'x' } }).success,
    ).toBe(false);
    expect(
      UiMacroSchema.safeParse({
        type: 'Choice',
        props: {
          q: '?',
          opts: [
            { id: 'a', label: 'A' },
            { id: 'a', label: 'B' },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      UiMacroSchema.safeParse({
        type: 'Form',
        props: { title: 'x', fields: [{ name: 'password', label: 'x', type: 'text' }] },
      }).success,
    ).toBe(false);
  });

  test('infers provider/model tiers without mistaking quantization or MoE for parameter size', () => {
    for (const model of ['gpt-6', 'claude-sonnet-4-5', 'claude-opus-4.6', 'gemini-3-pro']) {
      expect(inferUiCapabilityTier('api', model)).toBe('frontier-spec');
    }
    for (const model of ['glm-5', 'deepseek-v3', 'kimi-k2', 'qwen3-235b']) {
      expect(inferUiCapabilityTier('api', model)).toBe('guided-tools');
    }
    expect(inferUiCapabilityTier('ollama', 'qwen3-8b-q4')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('lmstudio', 'model-31b-q8')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('local', 'model-32b')).toBe('guided-tools');
    expect(inferUiCapabilityTier('local', 'mixtral-8x7b')).toBe('guided-tools');
    expect(inferUiCapabilityTier('local', 'unknown-q4')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('unknown', 'unknown')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('acp', 'baidu/ernie-5.5-flash-preview:free')).toBe(
      'frontier-spec',
    );
    const metadata = { providerId: 'local', modelId: 'model-8b', uiTier: 'frontier-spec' as const };
    expect(resolveUiCapabilityTier(metadata)).toBe('frontier-spec');
    expect(metadata.uiTier).toBe('frontier-spec');
  });

  test('validates each RFC 6902 operation and rejects unsafe pointers', () => {
    for (const op of ['add', 'replace', 'test']) {
      expect(
        JsonPatchOpSchema.safeParse({ op, path: '/elements/a~1b/props/title', value: 'x' }).success,
      ).toBe(true);
      expect(JsonPatchOpSchema.safeParse({ op, path: '/x' }).success).toBe(false);
    }
    expect(JsonPatchOpSchema.parse({ op: 'remove', path: '/x' })).toEqual({
      op: 'remove',
      path: '/x',
    });
    for (const op of ['move', 'copy']) {
      expect(JsonPatchOpSchema.safeParse({ op, path: '/x', from: '/y' }).success).toBe(true);
      expect(JsonPatchOpSchema.safeParse({ op, path: '/x' }).success).toBe(false);
    }
    for (const path of ['x', '/x~2', '/__proto__/x', '/constructor/prototype']) {
      expect(JsonPatchOpSchema.safeParse({ op: 'add', path, value: true }).success).toBe(false);
    }
  });

  test('keeps submit and local actions distinct and requires correct routing IDs', () => {
    const base = { threadId, turnId, blockId: 'block-1', actionId: 'action-1' };
    expect(
      UiInteractionSubmitSchema.parse({
        ...base,
        interaction: { kind: 'submit', value: { name: 'Ada' } },
      }).interaction.kind,
    ).toBe('submit');
    expect(
      UiInteractionSubmitSchema.parse({
        ...base,
        interaction: { kind: 'local', patches: [{ op: 'add', path: '/state/tab', value: 'a' }] },
      }).interaction.kind,
    ).toBe('local');
    expect(
      UiInteractionSubmitSchema.safeParse({
        ...base,
        threadId: 'wrong',
        interaction: { kind: 'submit', value: 'a' },
      }).success,
    ).toBe(false);
    expect(
      UiInteractionSubmitSchema.safeParse({
        ...base,
        interaction: { kind: 'submit', value: 'a', toolName: 'other' },
      }).success,
    ).toBe(false);
  });

  test('rejects nonfinite, deep, cyclic, oversized and secret/prototype-bearing JSON', () => {
    const submit = (value: unknown) =>
      UiInteractionSubmitSchema.safeParse({
        threadId,
        turnId,
        blockId: 'b',
        actionId: 'a',
        interaction: { kind: 'submit', value },
      }).success;
    let deep: unknown = true;
    for (let index = 0; index < 10; index += 1) deep = [deep];
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    for (const value of [
      NaN,
      Infinity,
      undefined,
      1n,
      new Date(),
      deep,
      cyclic,
      'x'.repeat(65_537),
      { apiKey: 'do-not-carry' },
      JSON.parse('{"__proto__":{"x":1}}'),
    ])
      expect(submit(value)).toBe(false);
    expect(submit({ name: 'Ada', count: 2, active: true, nested: [null] })).toBe(true);
  });

  test('normalizes action result correlation without allowing rejection detail on success', () => {
    const base = { type: 'ui_action_result', turnId: 'turn', blockId: 'b', actionId: 'a' };
    expect(UiActionResultSchema.safeParse({ ...base, status: 'ok' }).success).toBe(true);
    expect(
      UiActionResultSchema.safeParse({ ...base, status: 'rejected', code: 'stale_action' }).success,
    ).toBe(true);
    expect(
      UiActionResultSchema.safeParse({ ...base, status: 'ok', code: 'stale_action' }).success,
    ).toBe(false);
    expect(
      UiActionResultSchema.safeParse({ ...base, status: 'rejected', code: 'raw-provider-error' })
        .success,
    ).toBe(false);
  });

  test('patch events and sandbox resource descriptors are independent of macro types', () => {
    expect(
      UiSpecPatchSchema.safeParse({
        type: 'ui_spec_patch',
        turnId: 'turn',
        blockId: 'b',
        sourceTier: 'frontier-spec',
        patches: [{ op: 'add', path: '/root', value: 'main' }],
        isComplete: false,
      }).success,
    ).toBe(true);
    expect(
      McpUiResourceDescriptorSchema.parse({ resourceUri: 'ui://server/card', sandboxed: true })
        .sandboxed,
    ).toBe(true);
    for (const resourceUri of [
      'https://evil.test',
      'ui://',
      'ui://a:b@server/card',
      'ui://server/card#script',
    ]) {
      expect(
        McpUiResourceDescriptorSchema.safeParse({ resourceUri, sandboxed: true }).success,
      ).toBe(false);
    }
  });
});

describe('additive GenUI model metadata and renderMode', () => {
  test('endpointModelSchema and providerModelAddSchema accept optional uiTier and reject invalid tier', () => {
    expect(endpointModelSchema.parse({ modelId: 'openai/gpt-6' })).toEqual({
      modelId: 'openai/gpt-6',
    });
    const withTier = endpointModelSchema.parse({
      modelId: 'local/tiny-7b',
      uiTier: 'guided-tools',
    });
    expect(withTier.uiTier).toBe('guided-tools');
    expect(
      resolveUiCapabilityTier({
        providerId: 'local',
        modelId: withTier.modelId,
        uiTier: withTier.uiTier,
      }),
    ).toBe('guided-tools');
    expect(
      endpointModelSchema.safeParse({ modelId: 'openai/gpt-6', uiTier: 'super-tier' }).success,
    ).toBe(false);

    const added = providerModelAddSchema.parse({
      providerId: 'custom:local',
      modelId: 'qwen3-8b',
      uiTier: 'frontier-spec',
    });
    expect(added.uiTier).toBe('frontier-spec');
    expect(
      providerModelAddSchema.safeParse({
        providerId: 'custom:local',
        modelId: 'qwen3-8b',
        uiTier: 'unknown',
      }).success,
    ).toBe(false);
  });

  test('harnessModelSchema and modelRouteRecordSchema accept legacy records and optional uiTier', () => {
    const harnessBase = {
      modelId: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5',
      provider: 'anthropic',
    };
    expect(harnessModelSchema.parse(harnessBase).uiTier).toBeUndefined();
    expect(harnessModelSchema.parse({ ...harnessBase, uiTier: 'markdown-only' }).uiTier).toBe(
      'markdown-only',
    );
    expect(harnessModelSchema.safeParse({ ...harnessBase, uiTier: 'invalid' }).success).toBe(false);

    const routeBase = {
      routeId: 'direct-api::openrouter::deepseek/deepseek-v3',
      harnessId: 'direct-api',
      providerId: 'openrouter',
      modelId: 'deepseek/deepseek-v3',
      displayName: 'DeepSeek V3',
      contextWindow: 128_000,
      hidden: false,
      favorite: false,
      lastUsedAt: null,
      retired: false,
      provenance: 'catalog' as const,
      capabilities: {
        images: 'unknown' as const,
        tools: 'supported' as const,
        reasoningEffort: 'unknown' as const,
        cacheControl: 'unknown' as const,
      },
    };
    expect(modelRouteRecordSchema.parse(routeBase).uiTier).toBeUndefined();
    const routeWithTier = modelRouteRecordSchema.parse({
      ...routeBase,
      uiTier: 'frontier-spec',
    });
    expect(routeWithTier.uiTier).toBe('frontier-spec');
    expect(resolveUiCapabilityTier(routeWithTier)).toBe('frontier-spec');
    expect(resolveUiCapabilityTier(routeBase)).toBe('guided-tools');
  });

  test('thread.send accepts absent and explicit renderMode values and rejects invalid values', () => {
    const legacy = decodeMessage({
      v: 1,
      id: 'ts-legacy',
      type: 'thread.send',
      payload: { threadId, prompt: 'hello', presetId: 'builder', route: 'fake' },
    });
    expect(legacy.type).toBe('thread.send');

    for (const renderMode of ['auto', 'cards', 'text-only'] as const) {
      const msg = decodeMessage({
        v: 1,
        id: `ts-${renderMode}`,
        type: 'thread.send',
        payload: { threadId, prompt: 'hello', presetId: 'builder', route: 'fake', renderMode },
      });
      expect(msg.type).toBe('thread.send');
      if (msg.type === 'thread.send') {
        expect(msg.payload.renderMode).toBe(renderMode);
      }
    }

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'ts-bad',
        type: 'thread.send',
        payload: {
          threadId,
          prompt: 'hello',
          presetId: 'builder',
          route: 'fake',
          renderMode: 'html',
        },
      }),
    ).toThrow();
  });
});

describe('GenUI v1 IPC envelopes and normalized AgentEvent variants', () => {
  test('MESSAGE_TYPES includes the GenUI and mock preview wire types', () => {
    expect(MESSAGE_TYPES).toContain('ui_spec_patch');
    expect(MESSAGE_TYPES).toContain('ui_interaction_submit');
    expect(MESSAGE_TYPES).toContain('ui_action_result');
    expect(MESSAGE_TYPES).toContain('open_mock_preview');
    expect(MESSAGE_TYPES).toContain('mock_preview.server.get');
    expect(MESSAGE_TYPES).toContain('mock_preview.server.ready');
    expect(MESSAGE_TYPES.length).toBe(305);
  });

  test('open_mock_preview and mock_preview.server.* round-trip and reject non-loopback URLs', () => {
    const openFrame = {
      v: 1 as const,
      id: 'mp-1',
      type: 'open_mock_preview' as const,
      payload: {
        threadId,
        turnId,
        url: 'http://127.0.0.1:43210/mocks/landing.html',
        title: 'Landing Page',
        filePath: '.usagii/mocks/landing.html',
      },
    };
    expect(decodeMessage(encodeMessage(openFrame))).toEqual(openFrame);
    expect(decodeDurableMessage(encodeDurableMessage(openFrame))).toEqual(openFrame);

    const readyFrame = {
      v: 1 as const,
      id: 'mp-2',
      type: 'mock_preview.server.ready' as const,
      payload: { baseUrl: 'http://127.0.0.1:43210' },
    };
    expect(decodeMessage(encodeMessage(readyFrame))).toEqual(readyFrame);

    const event = agentEventSchema.parse({
      v: AGENT_EVENT_VERSION,
      kind: 'open_mock_preview',
      turnId,
      url: 'http://127.0.0.1:43210/mocks/landing.html',
      title: 'Landing Page',
      filePath: '.usagii/mocks/landing.html',
    });
    expect(event.kind).toBe('open_mock_preview');

    expect(() =>
      decodeMessage({
        ...openFrame,
        payload: { ...openFrame.payload, url: 'https://evil.example/mocks/landing.html' },
      }),
    ).toThrow(ProtocolError);
  });

  test('root and durable decoders round-trip ui_spec_patch, ui_interaction_submit, and ui_action_result', () => {
    const frames = [
      {
        v: 1 as const,
        id: 'g-1',
        type: 'ui_spec_patch' as const,
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          sourceTier: 'frontier-spec' as const,
          patches: [
            { op: 'add' as const, path: '/root', value: 'main' },
            {
              op: 'add' as const,
              path: '/elements/main',
              value: { type: 'Diagram', props: { kind: 'flowchart', code: 'A-->B' } },
            },
          ],
          isComplete: true,
        },
      },
      {
        v: 1 as const,
        id: 'g-2',
        type: 'ui_interaction_submit' as const,
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          interaction: { kind: 'submit' as const, value: { choiceId: 'opt-a' } },
        },
      },
      {
        v: 1 as const,
        id: 'g-3',
        type: 'ui_interaction_submit' as const,
        payload: {
          threadId,
          turnId,
          blockId: 'blk-2',
          actionId: 'act-2',
          interaction: {
            kind: 'local' as const,
            patches: [{ op: 'replace' as const, path: '/state/tab', value: 'summary' }],
          },
        },
      },
      {
        v: 1 as const,
        id: 'g-4',
        type: 'ui_action_result' as const,
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          status: 'ok' as const,
        },
      },
      {
        v: 1 as const,
        id: 'g-5',
        type: 'ui_action_result' as const,
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          status: 'rejected' as const,
          code: 'stale_action' as const,
        },
      },
    ];

    for (const msg of frames) {
      expect(decodeMessage(encodeMessage(msg))).toEqual(msg);
      expect(decodeDurableMessage(encodeDurableMessage(msg))).toEqual(msg);
    }
  });

  test('ordinary GenUI IPC serializes a private reference but refuses the old raw credential field', () => {
    const submit = {
      v: 1 as const,
      id: 'private-ref',
      type: 'ui_interaction_submit' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-1',
        actionId: 'act-1',
        interaction: {
          kind: 'submit' as const,
          value: { inputRef: 'genui:0123456789abcdef0123456789abcdef' },
        },
      },
    };
    expect(decodeMessage(encodeMessage(submit))).toEqual(submit);
    expect(() =>
      encodeMessage({
        ...submit,
        payload: {
          ...submit.payload,
          interaction: { kind: 'submit', value: { ephemeralValue: 'mock-value' } },
        },
      }),
    ).toThrow(ProtocolError);
  });

  test('rejects invalid versions, smuggled authority/secret fields, and malformed pointers with fixed diagnostics', () => {
    const basePayload = { threadId, turnId, blockId: 'blk-1', actionId: 'act-1' };
    expect(() =>
      decodeMessage({
        v: 2,
        id: 'g-v2',
        type: 'ui_interaction_submit',
        payload: { ...basePayload, interaction: { kind: 'submit', value: 'a' } },
      }),
    ).toThrow(ProtocolError);

    const invalidFrames = [
      {
        v: 1,
        id: 'g-bad-1',
        type: 'ui_interaction_submit',
        payload: {
          ...basePayload,
          principal: 'SECRET',
          interaction: { kind: 'submit', value: 'a' },
        },
      },
      {
        v: 1,
        id: 'g-bad-2',
        type: 'ui_interaction_submit',
        payload: { ...basePayload, interaction: { kind: 'submit', value: { apiKey: 'SECRET' } } },
      },
      {
        v: 1,
        id: 'g-bad-3',
        type: 'ui_interaction_submit',
        payload: {
          ...basePayload,
          interaction: {
            kind: 'local',
            patches: [{ op: 'add', path: '/__proto__/polluted', value: true }],
          },
        },
      },
      {
        v: 1,
        id: 'g-bad-4',
        type: 'ui_action_result',
        payload: { ...basePayload, status: 'ok', code: 'stale_action' },
      },
    ];

    for (const frame of invalidFrames) {
      let caught: unknown;
      try {
        decodeMessage(frame);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ProtocolError);
      if (caught instanceof ProtocolError) {
        expect(caught.code).toBe('malformed');
        expect(caught.message).not.toContain('SECRET');
      }
    }
  });

  test('agentEventSchema supports ui_spec_patch and ui_action_result alongside existing 7 kinds', () => {
    const specEvent = {
      v: AGENT_EVENT_VERSION,
      kind: 'ui_spec_patch' as const,
      type: 'ui_spec_patch' as const,
      turnId: 'turn-1',
      blockId: 'blk-1',
      sourceTier: 'guided-tools' as const,
      patches: [{ op: 'add' as const, path: '/root', value: 'main' }],
      isComplete: true,
    };
    expect(agentEventSchema.parse(specEvent)).toEqual(specEvent);

    const actionOk = {
      v: AGENT_EVENT_VERSION,
      kind: 'ui_action_result',
      type: 'ui_action_result',
      turnId: 'turn-1',
      blockId: 'blk-1',
      actionId: 'act-1',
      status: 'ok',
    } as const;
    expect(agentEventSchema.parse(actionOk)).toEqual(actionOk);

    const actionRejected = {
      v: AGENT_EVENT_VERSION,
      kind: 'ui_action_result',
      type: 'ui_action_result',
      turnId: 'turn-1',
      blockId: 'blk-1',
      actionId: 'act-1',
      status: 'rejected',
      code: 'aborted',
    } as const;
    expect(agentEventSchema.parse(actionRejected)).toEqual(actionRejected);

    expect(agentEventSchema.safeParse({ ...specEvent, extra: true }).success).toBe(false);
    expect(agentEventSchema.safeParse({ ...actionOk, code: 'stale_action' }).success).toBe(false);
  });
});
