import { describe, expect, test } from 'bun:test';
import { type JsonPatchOp, type UiSpecPatch, UiSpecPatchSchema } from '@usagii/shared';
import {
  appendGenUiPatchOps,
  assembleStaticSystemPrefix,
  buildGenUiTurnEditPlan,
  compileGenUiCatalogBundle,
  detectMockIntent,
  extractCompletePatchLines,
  extractQuotedBlockIds,
  GenerativeUiStreamTransformer,
  isImplicitUiEditPrompt,
  mergeOpenUiPatchSafe,
  OPENUI_EXTENDED_JSON_SCHEMA,
  sanitizeOpenUiSourceForEditContext,
  splitGenUiPatchOpsForPersistence,
} from '../src/genui';

describe('GenUI editMode, dynamic tail, and streaming mergeStatements', () => {
  test('keeps static system prompt prefix byte-for-byte unchanged when editMode or Mock* tail is injected', () => {
    const baseBundle = compileGenUiCatalogBundle('frontier-spec', 'auto');
    const basePrefix = assembleStaticSystemPrefix(['You are a helpful assistant.'], baseBundle);

    const existingChart = [
      'root = BarChart("Revenue", ["Q1", "Q2"], [{name: "Sales", values: [10, 20]}])',
    ].join('\n');

    const editPlan = buildGenUiTurnEditPlan({
      prompt:
        '[Ref: BarChart — Revenue (#genui-t1-1)]\n\nSwitch this to a LineChart and make it compact',
      lookupBlockById: (id) =>
        id === 'genui-t1-1' ? { blockId: id, turnId: 't1', source: existingChart } : null,
      lookupLatestPreviousTurnBlock: () => null,
    });

    const mockPlan = buildGenUiTurnEditPlan({
      prompt: '/mock Create a SaaS billing dashboard wireframe in dark mode',
      lookupBlockById: () => null,
      lookupLatestPreviousTurnBlock: () => null,
    });

    const afterBundle = compileGenUiCatalogBundle('frontier-spec', 'auto');
    const afterPrefix = assembleStaticSystemPrefix(['You are a helpful assistant.'], afterBundle);

    // Frozen static prefix must be byte-for-byte identical.
    expect(afterPrefix).toBe(basePrefix);
    expect(afterPrefix).not.toContain('MockCanvas');
    expect(afterPrefix).not.toContain('MockHtmlView');
    expect(afterPrefix).not.toContain('<genui_edit_mode');

    // Dynamic turn tails carry editMode and two-tier mock routing respectively.
    expect(editPlan.editTarget?.blockId).toBe('genui-t1-1');
    expect(editPlan.dynamicTail).toContain('<genui_edit_mode target_block_id="genui-t1-1">');
    expect(editPlan.dynamicTail).toContain(existingChart);
    expect(editPlan.includeMockCatalog).toBe(false);

    expect(mockPlan.includeMockCatalog).toBe(true);
    expect(mockPlan.dynamicTail).toContain('<genui_mock_catalog>');
    expect(mockPlan.dynamicTail).toContain('MockHtmlView');
    expect(mockPlan.dynamicTail).toContain('.usagii/mocks/');
    expect(mockPlan.dynamicTail).toContain('open_mock_preview');
  });

  test('denies editMode and Mock* catalog in subagents', () => {
    const plan = buildGenUiTurnEditPlan({
      prompt: '/mock Build a login screen mockup',
      explicitEditTargetBlockId: 'genui-t1-1',
      isSubagent: true,
      lookupBlockById: () => ({
        blockId: 'genui-t1-1',
        turnId: 't1',
        source: 'root = KeyValueCard("S", [{k: "a", v: "1"}])',
      }),
      lookupLatestPreviousTurnBlock: () => null,
    });

    expect(plan.editTarget).toBeNull();
    expect(plan.includeMockCatalog).toBe(false);
    expect(plan.dynamicTail).toBeNull();
  });

  test('resolves explicit quoted blockId, implicit UI edits, and rejects workspace code edit hijacking', () => {
    expect(
      extractQuotedBlockIds('[Ref: Table — Users (#genui-abc-2)]\n> Add email column\n\nDo it'),
    ).toEqual(['genui-abc-2']);

    expect(isImplicitUiEditPrompt('Switch this chart to a line chart and make it compact')).toBe(
      true,
    );
    expect(isImplicitUiEditPrompt('Make the mock dark mode with accent #10b981')).toBe(true);

    // Must never hijack workspace file or code edit requests.
    expect(isImplicitUiEditPrompt('Update packages/ui/src/App.tsx to add a chart column')).toBe(
      false,
    );
    expect(isImplicitUiEditPrompt('Refactor the table component in src/table.ts')).toBe(false);
    expect(isImplicitUiEditPrompt('Run unit test for chart.test.ts')).toBe(false);
    // A new thing for the workspace, not the UI shown: no implicit edit.
    expect(isImplicitUiEditPrompt('Add a table component to the app')).toBe(false);
    expect(isImplicitUiEditPrompt('Add a login form to the website')).toBe(false);
    expect(isImplicitUiEditPrompt('Add a column to the table')).toBe(true);
    expect(isImplicitUiEditPrompt('Make it compact')).toBe(true);
    // Titles may contain brackets; the id is read from the end of the header line.
    expect(
      extractQuotedBlockIds(
        '[Ref: BarChart — Revenue [FY26] (#genui-t1-1)]\n> note\n\n[Ref: Table — a (b) (#genui-t2-3)]\n\nMake it compact',
      ),
    ).toEqual(['genui-t1-1', 'genui-t2-3']);

    // Mock intent gating rejects unit-test mocking prompts.
    expect(detectMockIntent('Add vi.mock for the auth service in unit test')).toBe(false);
    expect(detectMockIntent('Create a mock server for our API tests')).toBe(false);
    expect(detectMockIntent('/mock settings page')).toBe(true);
    expect(detectMockIntent('Design an interactive wireframe for a pricing page')).toBe(true);
    expect(detectMockIntent('Create a mockup of a component')).toBe(true);
    expect(detectMockIntent('Create a mockup of a component for the unit test')).toBe(false);
    expect(
      detectMockIntent(
        'Change the accent color',
        'root = MockHtmlView("Billing", mockHtml, mockCss, mockJs)',
      ),
    ).toBe(true);
  });

  test('redacts credentials and SecretInput sensitive payloads before injecting editMode context', () => {
    const raw = [
      'root = SecretInput("API Key", "OPENAI_API_KEY", "Enter key", "sk-live-1234567890abcdef", "Save")',
      'note = KeyValueCard("Auth", [{k: "token", v: "ghp_1234567890abcdefghij"}])',
    ].join('\n');
    const safe = sanitizeOpenUiSourceForEditContext(raw);
    expect(safe).not.toContain('sk-live-1234567890abcdef');
    expect(safe).not.toContain('ghp_1234567890abcdefghij');
    expect(safe).toContain('[REDACTED_SECRET]');
  });

  test('redacts a multi-line statement passed into SecretInput as a whole', () => {
    const raw = [
      'k = Stack([',
      '  "plain-secret-value",',
      '  "second-line-secret"',
      '])',
      'root = SecretInput("API Key", "OPENAI_API_KEY", "Enter key", k, "Save")',
      'other = Text("visible")',
    ].join('\n');
    const safe = sanitizeOpenUiSourceForEditContext(raw);
    expect(safe).not.toContain('plain-secret-value');
    expect(safe).not.toContain('second-line-secret');
    expect(safe).toContain('Text("visible")');
    expect(safe).toContain('"OPENAI_API_KEY"');
    // A ternary whose branches sit on their own lines is still one statement.
    const ternary = sanitizeOpenUiSourceForEditContext(
      [
        '$enabled = true',
        'k = $enabled',
        '  ? "safe"',
        '  : "plain-secret-value"',
        '',
        'root = SecretInput("API", "ENV", "hint", k, "Save")',
      ].join('\n'),
    );
    expect(ternary).not.toContain('plain-secret-value');
    expect(ternary).toContain('$enabled = true');
    expect(ternary).toContain('root = SecretInput("API", "ENV"');
    // A trailing comment ending in an operator does not join the next assignment onto its line.
    const commented = sanitizeOpenUiSourceForEditContext(
      [
        'visible = true // note:',
        'k = "plain-secret-value"',
        'root = SecretInput("API", "ENV", "hint", k, "Save")',
      ].join('\n'),
    );
    expect(commented).not.toContain('plain-secret-value');
    expect(commented).toContain('visible = true');
    expect(commented).not.toContain('// note:');
    // A comment inside the SecretInput call cannot end the call early.
    const inCall = sanitizeOpenUiSourceForEditContext(
      [
        'k = "plain-secret-value"',
        'root = SecretInput("API", "ENV", // )',
        '  "hint", k, "Save")',
      ].join('\n'),
    );
    expect(inCall).not.toContain('plain-secret-value');
    // Comments are never sent, so one cannot carry a secret either.
    expect(
      sanitizeOpenUiSourceForEditContext(
        'a = Text("x") // pw hunter2\nb = Text("y") /* hunter3 */',
      ),
    ).not.toMatch(/hunter/);
    // Block comments are skipped too, and a joined assignment is still redacted (fail closed).
    const block = sanitizeOpenUiSourceForEditContext(
      [
        'a = Text("x") /* see:',
        '*/ +',
        'k = "block-secret"',
        'root = SecretInput("API", "ENV", "hint", k, "Save")',
      ].join('\n'),
    );
    expect(block).not.toContain('block-secret');
    // An unterminated statement cannot be redacted reliably, so its value is withheld.
    const broken = sanitizeOpenUiSourceForEditContext(
      'k = Stack(["leak-me",\nroot = SecretInput("API", "X", "e", k, "S")',
    );
    expect(broken).not.toContain('leak-me');
  });

  test('buffers incomplete trailing lines while streaming mergeStatements and rolls back malformed patches', () => {
    const existing = [
      'data = [{name: "Revenue", values: [10, 25, 40]}]',
      'root = BarChart("Q1-Q3", ["Q1", "Q2", "Q3"], data)',
    ].join('\n');

    // Incomplete trailing line is held back while streaming.
    expect(extractCompletePatchLines('root = LineChart("Q1-Q3",', false)).toBe('');
    const partialRes = mergeOpenUiPatchSafe({
      existingSource: existing,
      patchSource: 'root = LineChart("Q1-Q3",',
      schema: OPENUI_EXTENDED_JSON_SCHEMA,
      isFinal: false,
    });
    expect(partialRes.ok).toBe(true);
    expect(partialRes.changed).toBe(false);
    expect(partialRes.mergedSource).toBe(existing);

    // Complete statement merges cleanly (BarChart -> LineChart) while preserving `data`.
    const swappedRes = mergeOpenUiPatchSafe({
      existingSource: existing,
      patchSource: 'root = LineChart("Q1-Q3", ["Q1", "Q2", "Q3"], data)\n',
      schema: OPENUI_EXTENDED_JSON_SCHEMA,
      isFinal: true,
    });
    expect(swappedRes.ok).toBe(true);
    expect(swappedRes.changed).toBe(true);
    expect(swappedRes.mergedSource).toContain('LineChart(');
    expect(swappedRes.mergedSource).toContain('data =');

    // Invalid patch that drops `root` fails closed and rolls back to `existing`.
    const invalidRes = mergeOpenUiPatchSafe({
      existingSource: existing,
      patchSource: 'root = null',
      schema: OPENUI_EXTENDED_JSON_SCHEMA,
      isFinal: true,
    });
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.mergedSource).toBe(existing);
  });

  test('GenerativeUiStreamTransformer patches existing blockId in-place and rolls back invalid final patch with non-destructive editError', () => {
    const existing = 'root = BarChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])';

    // 1. Valid edit streams line-by-line onto the target blockId.
    const validPatches: UiSpecPatch[] = [];
    const validTx = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      editTarget: { blockId: 'genui-turn-1-1', existingSource: existing },
      onProse: () => undefined,
      onPatch: (p) => validPatches.push(p),
    });
    const stream =
      '```openui\nroot = LineChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])\n```\n';
    for (const ch of stream) {
      validTx.push(ch);
    }
    validTx.flush();

    expect(validPatches.length).toBeGreaterThanOrEqual(2);
    expect(validPatches.every((p) => p.blockId === 'genui-turn-1-1')).toBe(true);
    const sourceOps = validPatches.flatMap((p) =>
      p.patches.filter((op) => op.path === '/state/openuiSource'),
    );
    expect(sourceOps.length).toBeGreaterThanOrEqual(1);
    const finalSourceOp = sourceOps[sourceOps.length - 1];
    expect(finalSourceOp && 'value' in finalSourceOp ? finalSourceOp.value : '').toContain(
      'LineChart(',
    );

    // 2. Malformed edit (`root = null`) rolls back to `existing` and sets retryable `/state/editError`.
    const rollbackPatches: UiSpecPatch[] = [];
    const badTx = new GenerativeUiStreamTransformer({
      turnId: 'turn-3',
      sourceTier: 'frontier-spec',
      editTarget: { blockId: 'genui-turn-1-1', existingSource: existing },
      onProse: () => undefined,
      onPatch: (p) => rollbackPatches.push(p),
    });
    badTx.push('```openui\nroot = null\n```\n');
    badTx.flush();

    const rolledBackSrc = rollbackPatches
      .flatMap((p) => p.patches)
      .find((op) => op.path === '/state/openuiSource');
    const editErrOp = rollbackPatches
      .flatMap((p) => p.patches)
      .find((op) => op.path === '/state/editError');
    expect(rolledBackSrc && 'value' in rolledBackSrc ? rolledBackSrc.value : '').toBe(existing);
    expect(editErrOp && 'value' in editErrOp ? editErrOp.value : null).toEqual(
      expect.objectContaining({ retryable: true }),
    );
  });

  test('rejects a final patch that ends mid-statement even though it still yields a root', () => {
    const existing = 'root = BarChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])';
    const truncated = mergeOpenUiPatchSafe({
      existingSource: existing,
      patchSource: 'root = LineChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}]',
      schema: OPENUI_EXTENDED_JSON_SCHEMA,
      isFinal: true,
    });
    expect(truncated.ok).toBe(false);
    expect(truncated.mergedSource).toBe(existing);
  });

  test('a rejected final edit restores the committed source, not the last streamed preview', () => {
    const existing = 'root = BarChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])';
    const patches: UiSpecPatch[] = [];
    const tx = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      editTarget: { blockId: 'genui-turn-1-1', existingSource: existing },
      onProse: () => undefined,
      onPatch: (p) => patches.push(p),
    });
    // The first `root` previews as a LineChart; the second never closes, so the final fails.
    tx.push(
      '```openui\nroot = LineChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])\n',
    );
    tx.push('root = KeyValueCard("Changed", [{k: "a", v: "2"}]\n```\n');
    tx.flush();

    const ops = patches.flatMap((p) => p.patches);
    const sources = ops.filter((op) => op.path === '/state/openuiSource');
    const lastSource = sources.at(-1);
    expect(sources.some((op) => 'value' in op && String(op.value).includes('LineChart('))).toBe(
      true,
    );
    expect(lastSource && 'value' in lastSource ? lastSource.value : null).toBe(existing);
    const lastError = ops.filter((op) => op.path === '/state/editError').at(-1);
    expect(lastError && 'value' in lastError ? lastError.value : null).toEqual(
      expect.objectContaining({ retryable: true }),
    );
    expect(patches.at(-1)?.isComplete).toBe(true);
  });

  test('reports a retryable error when the merged program is over the wire budget', () => {
    // Each chart is ~37 KB: the patch fits the 64 KB limit, the merged two-chart program does not.
    const chart = (name: string, prefix: string) => {
      const labels = Array.from(
        { length: 2500 },
        (_, i) => `"${prefix}${String(i).padStart(5, '0')}"`,
      );
      const values = Array.from({ length: 2500 }, (_, i) => i);
      return `${name} = BarChart("${name}", [${labels.join(', ')}], [{name: "S", values: [${values.join(', ')}]}])`;
    };
    const existing = `${chart('a', 'L')}\nroot = Stack([a])`;
    const patches: UiSpecPatch[] = [];
    const tx = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      editTarget: { blockId: 'genui-turn-1-1', existingSource: existing },
      onProse: () => undefined,
      onPatch: (p) => patches.push(p),
    });
    tx.push(`\`\`\`openui\n${chart('b', 'M')}\nroot = Stack([a, b])\n\`\`\`\n`);
    tx.flush();

    const ops = patches.flatMap((p) => p.patches);
    const lastSource = ops.filter((op) => op.path === '/state/openuiSource').at(-1);
    expect(lastSource && 'value' in lastSource ? lastSource.value : null).toBe(existing);
    const lastError = ops.filter((op) => op.path === '/state/editError').at(-1);
    expect(lastError && 'value' in lastError ? lastError.value : null).toEqual(
      expect.objectContaining({ retryable: true, message: expect.stringContaining('too large') }),
    );
  });

  test('a rollback near the wire budget still restores the source, in separate frames', () => {
    const frameFits = (patches: JsonPatchOp[]) =>
      UiSpecPatchSchema.safeParse({
        type: 'ui_spec_patch',
        turnId: 'turn-2',
        blockId: 'genui-turn-1-1',
        sourceTier: 'frontier-spec',
        patches,
        isComplete: false,
      }).success;
    const error = {
      op: 'add',
      path: '/state/editError',
      value: { message: 'x'.repeat(80), retryable: true },
    } as const;
    // The largest source that fits alone, so source + error together cannot.
    let lo = 1_000;
    let hi = 70_000;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const fits = frameFits([
        { op: 'add', path: '/state/openuiSource', value: `root = Text("${'a'.repeat(mid)}")` },
      ]);
      if (fits) lo = mid;
      else hi = mid - 1;
    }
    const existing = `root = Text("${'a'.repeat(lo)}")`;
    expect(frameFits([{ op: 'add', path: '/state/openuiSource', value: existing }, error])).toBe(
      false,
    );

    const patches: UiSpecPatch[] = [];
    const tx = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      editTarget: { blockId: 'genui-turn-1-1', existingSource: existing },
      onProse: () => undefined,
      onPatch: (p) => patches.push(p),
    });
    tx.push('```openui\nroot = KeyValueCard("Changed", [{k: "a", v: "2"}]\n```\n');
    tx.flush();

    const ops = patches.flatMap((p) => p.patches);
    const lastSource = ops.filter((op) => op.path === '/state/openuiSource').at(-1);
    expect(lastSource && 'value' in lastSource ? lastSource.value : null).toBe(existing);
    const lastError = ops.filter((op) => op.path === '/state/editError').at(-1);
    expect(lastError && 'value' in lastError ? lastError.value : null).toEqual(
      expect.objectContaining({ retryable: true }),
    );
    expect(patches.at(-1)?.isComplete).toBe(true);

    // Persisted, the same ops split into rows that each pass the history reader's limits.
    const accumulated: JsonPatchOp[] = [];
    for (const p of patches) appendGenUiPatchOps(accumulated, p.patches);
    const rows = splitGenUiPatchOpsForPersistence(accumulated, {
      turnId: 'turn-2',
      blockId: 'genui-turn-1-1',
      sourceTier: 'frontier-spec',
    });
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.flat()).toEqual(accumulated);
    for (const row of rows) expect(frameFits(row)).toBe(true);
  });

  test('a list that fits persists as one row', () => {
    const ops: JsonPatchOp[] = [
      { op: 'add', path: '/state/openuiSource', value: 'root = Text("hi")' },
    ];
    expect(
      splitGenUiPatchOpsForPersistence(ops, {
        turnId: 't',
        blockId: 'b',
        sourceTier: 'frontier-spec',
      }),
    ).toEqual([ops]);
  });

  test('an edit abandoned mid-fence restores the committed source and completes', () => {
    const existing = 'root = BarChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])';
    const patches: UiSpecPatch[] = [];
    const tx = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      editTarget: { blockId: 'genui-turn-1-1', existingSource: existing },
      onProse: () => undefined,
      onPatch: (p) => patches.push(p),
    });
    // One valid replacement line, then the turn stops before the fence closes.
    tx.push(
      '```openui\nroot = LineChart("Sales", ["Jan", "Feb"], [{name: "S", values: [1, 2]}])\n',
    );
    tx.abandonOpenEdit('The edit was interrupted; kept the previous version.');
    tx.flush();

    const ops = patches.flatMap((p) => p.patches);
    const lastSource = ops.filter((op) => op.path === '/state/openuiSource').at(-1);
    expect(lastSource && 'value' in lastSource ? lastSource.value : null).toBe(existing);
    const lastError = ops.filter((op) => op.path === '/state/editError').at(-1);
    expect(lastError && 'value' in lastError ? lastError.value : null).toEqual({
      message: 'The edit was interrupted; kept the previous version.',
      retryable: true,
    });
    expect(patches.filter((p) => p.isComplete)).toHaveLength(1);
    expect(patches.at(-1)?.isComplete).toBe(true);
  });

  test('abandoning without an open edit fence changes nothing', () => {
    const patches: UiSpecPatch[] = [];
    const tx = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      onProse: () => undefined,
      onPatch: (p) => patches.push(p),
    });
    tx.push('```openui\nroot = Text("new block")\n');
    tx.abandonOpenEdit('ignored');
    expect(patches.some((p) => p.isComplete)).toBe(false);
    tx.flush();
    expect(patches.at(-1)?.isComplete).toBe(true);
  });

  test('persisted edit snapshots keep one op per snapshot field however long the stream', () => {
    const accumulated: JsonPatchOp[] = [];
    for (let i = 0; i < 300; i += 1) {
      appendGenUiPatchOps(accumulated, [
        { op: i === 0 ? 'add' : 'replace', path: '/state/openuiSource', value: `root = v${i}` },
        { op: 'add', path: '/state/editError', value: null },
      ]);
    }
    expect(accumulated).toEqual([
      { op: 'add', path: '/state/openuiSource', value: 'root = v299' },
      { op: 'add', path: '/state/editError', value: null },
    ]);
    // Other paths still append in order.
    appendGenUiPatchOps(accumulated, [{ op: 'add', path: '/state/other', value: 1 }]);
    expect(accumulated).toHaveLength(3);
  });

  test('structurally redacts SecretInput arguments, values passed into it and credential keys', () => {
    const raw = [
      'pw = "correct horse battery"',
      'cfg = {apiKey: "abc", password: \'x\', label: "Fine"}',
      'root = SecretInput("API Key", "OPENAI_API_KEY", "desc hunter2", "plain-looking-secret", "Save")',
      'other = SecretInput("Key", "not an env var", pw)',
    ].join('\n');
    const safe = sanitizeOpenUiSourceForEditContext(raw);
    for (const leaked of [
      'correct horse',
      '"abc"',
      "'x'",
      'hunter2',
      'plain-looking-secret',
      'not an env var',
    ]) {
      expect(safe).not.toContain(leaked);
    }
    // Labels the model needs to stay coherent survive.
    expect(safe).toContain('SecretInput("API Key", "OPENAI_API_KEY",');
    expect(safe).toContain('label: "Fine"');
  });

  test('tells the harness never to re-emit redacted statements', () => {
    const plan = buildGenUiTurnEditPlan({
      prompt: '[Ref: SecretInput — Key (#genui-t1-1)]\n\nRename the button',
      lookupBlockById: (id) => ({
        blockId: id,
        turnId: 't1',
        source: 'root = SecretInput("Key", "ENV", "sk-live-1234567890abcdef")',
      }),
      lookupLatestPreviousTurnBlock: () => null,
    });
    expect(plan.dynamicTail).toContain('never re-emit a statement that contains one');
    expect(plan.dynamicTail).not.toContain('sk-live-1234567890abcdef');
  });

  test('every extended-catalog component, the BarChart and LineChart aliases included, validates', () => {
    const schema = OPENUI_EXTENDED_JSON_SCHEMA as {
      properties: Record<string, unknown>;
      $defs: Record<string, unknown>;
    };
    expect(Object.keys(schema.properties).filter((name) => !(name in schema.$defs))).toEqual([]);
    const edit = mergeOpenUiPatchSafe({
      existingSource: 'root = LineChart("Sales", ["Jan"], [{name: "S", values: [1]}])',
      patchSource: 'root = BarChart("Sales", ["Jan"], [{name: "S", values: [1]}])',
      schema: OPENUI_EXTENDED_JSON_SCHEMA,
      isFinal: true,
    });
    expect(edit.ok).toBe(true);
  });
});
