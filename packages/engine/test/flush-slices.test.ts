import { describe, expect, test } from 'bun:test';
import { createFlushQueue, createSliceWriter, uncommittedSlices } from '../src/turns/flush-slices';

const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));
const sizeOf = (chunks: readonly Uint8Array[]) => chunks.reduce((sum, c) => sum + c.length, 0);

/** The slices a flush makes when it joins the whole turn first. */
function slicesOfWhole(chunks: readonly Uint8Array[], committed: number) {
  const full = Buffer.concat(chunks);
  const out: { startByte: number; endByte: number; text: string }[] = [];
  let start = committed;
  while (start < full.length) {
    let end = Math.min(full.length, start + 65_536);
    while (end > start && end < full.length && ((full[end] ?? 0) & 0xc0) === 0x80) end -= 1;
    if (end <= start) end = full.length;
    out.push({ startByte: start, endByte: end, text: full.subarray(start, end).toString('utf8') });
    start = end;
  }
  return out;
}

describe('uncommittedSlices', () => {
  test('matches slicing the whole turn, from every chunk end and with multi-byte text', () => {
    const texts = [
      'a',
      'é€',
      '😀'.repeat(20_000),
      'x'.repeat(65_535),
      '€',
      'ü'.repeat(40_000),
      'z',
    ];
    const chunks = texts.map(bytesOf);
    let committed = 0;
    for (const chunk of [new Uint8Array(0), ...chunks]) {
      committed += chunk.length;
      const slices = [...uncommittedSlices(chunks, sizeOf(chunks), committed)];
      expect(slices).toEqual(slicesOfWhole(chunks, committed));
      expect(slices.map((s) => s.text).join('')).not.toContain('\uFFFD');
    }
  });

  test('handles a character split over two chunks and a committed end inside a chunk', () => {
    const all = bytesOf('ab€cd😀ef');
    const chunks = [all.slice(0, 3), all.slice(3, 9), all.slice(9)];
    expect([...uncommittedSlices(chunks, all.length, 2)]).toEqual([
      { startByte: 2, endByte: all.length, text: '€cd😀ef' },
    ]);
  });

  test('never cuts a character at the 64 KiB limit', () => {
    const chunks = [bytesOf('x'.repeat(65_534)), bytesOf('😀'), bytesOf('end')];
    expect(
      [...uncommittedSlices(chunks, sizeOf(chunks), 0)].map((s) => [s.startByte, s.endByte]),
    ).toEqual([
      [0, 65_534],
      [65_534, 65_541],
    ]);
  });

  test('yields nothing when everything is stored', () => {
    expect([...uncommittedSlices([], 0, 0)]).toEqual([]);
    expect([...uncommittedSlices([bytesOf('done')], 4, 4)]).toEqual([]);
  });

  test('after a failed write the next flush starts at the first unstored byte', async () => {
    const chunks = [bytesOf('é'.repeat(50_000)), bytesOf('€'.repeat(30_000))];
    const stored: string[] = [];
    let committed = 0;
    let writes = 0;
    const flush = async () => {
      for (const slice of uncommittedSlices(chunks, sizeOf(chunks), committed)) {
        writes += 1;
        if (writes === 2) throw new Error('write failed');
        // Text that arrives while a slice is written belongs to a later flush.
        if (writes === 1) chunks.push(bytesOf('😀 late'));
        await Promise.resolve();
        expect(slice.startByte).toBe(committed);
        stored.push(slice.text);
        committed = slice.endByte;
      }
    };
    await expect(flush()).rejects.toThrow('write failed');
    expect(committed).toBe(65_536);
    await flush();
    expect(stored.join('')).toBe(`${'é'.repeat(50_000)}${'€'.repeat(30_000)}😀 late`);
    expect(committed).toBe(sizeOf(chunks));
  });
});

describe('createSliceWriter', () => {
  test('repeats the unsure slice as it was, although more text has arrived', async () => {
    const calls: [number, number, string][] = [];
    let fail = true;
    const write = createSliceWriter(async ({ startByte, text }, number) => {
      calls.push([number, startByte, text]);
      if (fail) throw new Error('answer lost');
    });
    const chunks = [bytesOf('one ')];
    await expect(write(chunks, sizeOf(chunks))).rejects.toThrow('answer lost');
    chunks.push(bytesOf('two'));
    fail = false;
    await write(chunks, sizeOf(chunks));
    expect(calls).toEqual([
      [1, 0, 'one '],
      [1, 0, 'one '],
      [2, 4, 'two'],
    ]);
  });

  test('text that arrives while the unsure slice is repeated waits for the next flush', async () => {
    const chunks = [bytesOf('one ')];
    const stored = new Map<number, string>();
    let calls = 0;
    const write = createSliceWriter(async ({ text }, number) => {
      calls += 1;
      if (calls === 1) throw new Error('answer lost');
      if (calls === 2) chunks.push(bytesOf('three'));
      stored.set(number, text);
    });
    await expect(write(chunks, sizeOf(chunks))).rejects.toThrow('answer lost');
    chunks.push(bytesOf('two '));
    await write(chunks, sizeOf(chunks));
    await write(chunks, sizeOf(chunks));
    expect([...stored.values()]).toEqual(['one ', 'two ', 'three']);
  });
});

describe('createFlushQueue', () => {
  test('goes on after a failed flush, and gives up on the last one only after several tries', async () => {
    let runs = 0;
    let failures = 1;
    const queue = createFlushQueue(async () => {
      runs += 1;
      if (failures > 0) {
        failures -= 1;
        throw new Error('no');
      }
    });
    await expect(queue.flush()).rejects.toThrow('no');
    await queue.flush();
    failures = 2;
    await queue.flushLast();
    expect(runs).toBe(5);
    failures = 3;
    await expect(queue.flushLast()).rejects.toThrow('no');
  });

  test('stores streamed text before something of another kind goes on', async () => {
    const saved: string[] = [];
    let unsaved = '';
    const queue = createFlushQueue(async () => {
      if (unsaved) saved.push(unsaved);
      unsaved = '';
    });
    for (const [kind, text] of [
      ['thought', 'The user'],
      ['thought', ' wants a fix.'],
      ['tool_call_update', ''],
      ['tool_call', '[tool]'],
      ['tool_call', '[tool]'],
      ['text', 'On it.'],
      ['thought', 'Now the tests.'],
    ] as const) {
      await queue.beforeEvent(kind);
      if (kind === 'tool_call') saved.push(text);
      else unsaved += text;
    }
    await queue.flush();
    expect(saved).toEqual([
      'The user wants a fix.',
      '[tool]',
      '[tool]',
      'On it.',
      'Now the tests.',
    ]);
  });

  test('an event is not lost when the text before it cannot be stored yet', async () => {
    const queue = createFlushQueue(async () => {
      throw new Error('no');
    });
    await queue.beforeEvent('text');
    await queue.beforeEvent('tool_call');
  });

  test('orders thought before message when one text event splits into both pieces', async () => {
    const { ThinkTagSplitter } = await import('../src/turns/think-splitter');
    const { createSplitPieceFlusher } = await import('../src/turns/flush-slices');
    const saved: string[] = [];
    let unsavedThought = '';
    let unsavedText = '';
    const queue = createFlushQueue(async () => {
      if (unsavedText) saved.push(`text:${unsavedText}`);
      if (unsavedThought) saved.push(`thought:${unsavedThought}`);
      unsavedText = '';
      unsavedThought = '';
    });
    const splitFlusher = createSplitPieceFlusher(
      queue.beforeEvent,
      (text) => {
        unsavedThought += text;
      },
      (text) => {
        unsavedText += text;
      },
    );
    const splitter = new ThinkTagSplitter({
      onThought: splitFlusher.emitThought,
      onProse: splitFlusher.emitProse,
    });
    await splitFlusher.run(() => splitter.push('<think>Plan first.</think>Now reply.'));
    await queue.flush();
    expect(saved).toEqual(['thought:Plan first.', 'text:Now reply.']);
  });

  test('half a line that a parser holds back is stored before the tool call and the thought after it', async () => {
    const { ThinkTagSplitter } = await import('../src/turns/think-splitter');
    const { createSplitPieceFlusher } = await import('../src/turns/flush-slices');
    const { GenerativeUiStreamTransformer } = await import('../src/genui/stream-parser');
    const saved: string[] = [];
    let thought = '';
    let text = '';
    const queue = createFlushQueue(async () => {
      if (text) saved.push(`text:${text}`);
      if (thought) saved.push(`thought:${thought}`);
      text = '';
      thought = '';
    });
    const split = createSplitPieceFlusher(
      queue.beforeEvent,
      (piece) => {
        thought += piece;
      },
      (piece) => {
        text += piece;
      },
      () => transformer.settleProse(),
    );
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 't',
      sourceTier: 'frontier-spec',
      onProse: split.emitProse,
      onPatch: () => {},
    });
    const splitter = new ThinkTagSplitter({
      onThought: split.emitThought,
      onProse: (piece) => transformer.push(piece),
    });
    const push = (piece: string): void => splitter.push(piece);
    await split.handle({ kind: 'text', text: 'Checking `a.ts` first.' }, push);
    await split.handle({ kind: 'usage' }, push);
    expect(text).toBe('');
    await split.handle({ kind: 'tool_call' }, push);
    saved.push('[tool]');
    await split.handle({ kind: 'text', text: 'Before<think>Reason</think>After\n' }, push);
    await queue.flush();
    expect(saved).toEqual([
      'text:Checking `a.ts` first.',
      '[tool]',
      'text:Before',
      'thought:Reason',
      'text:After\n',
    ]);

    // A sentence that begins with code is no fence.
    saved.length = 0;
    await split.handle({ kind: 'text', text: '`a.ts` has ``a`b`` and `<b>`.' }, push);
    await split.handle({ kind: 'tool_call' }, push);
    expect(saved).toEqual(['text:`a.ts` has ``a`b`` and `<b>`.']);

    // What may still turn into a tag, a code span or a fence waits for the rest of its line.
    for (const held of ['a <scr', 'run `rm', '```open', '``', ' `', '``code is', 'run ``rm']) {
      saved.length = 0;
      await split.handle({ kind: 'text', text: held }, push);
      await split.handle({ kind: 'tool_call' }, push);
      expect(saved).toEqual([]);
      transformer.flush();
      await queue.flush();
    }
  });
});
