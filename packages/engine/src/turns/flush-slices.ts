/** Largest slice written as one durable event. */
const MAX_SLICE_BYTES = 65_536;

/** One durable write of streamed text: `text` is the UTF-8 bytes `[startByte, endByte)` of the stream. */
interface FlushSlice {
  readonly startByte: number;
  readonly endByte: number;
  readonly text: string;
}

/**
 * @primitive uncommittedSlices
 * @invariants
 * - Yields the bytes `[committedByteEnd, totalBytes)` of `chunks` in order, at most 64 KiB each and
 *   never cut inside a UTF-8 character. `totalBytes` is the summed length of `chunks`.
 * - Copies only the chunks that hold uncommitted bytes, so a flush costs what is new, not the whole turn.
 * - The bytes are copied on the first `next()`: chunks pushed while a slice is being written wait for
 *   the next flush. The caller moves its committed end only after a slice is stored.
 * @consumers `createSliceWriter`
 */
export function* uncommittedSlices(
  chunks: readonly Uint8Array[],
  totalBytes: number,
  committedByteEnd: number,
): Generator<FlushSlice, void, undefined> {
  if (totalBytes <= committedByteEnd) return;
  let first = chunks.length;
  let base = totalBytes;
  while (first > 0 && base > committedByteEnd) {
    first -= 1;
    base -= chunks[first]?.length ?? 0;
  }
  const tail = Buffer.concat(chunks.slice(first), totalBytes - base);
  let start = committedByteEnd - base;
  while (start < tail.length) {
    let end = Math.min(tail.length, start + MAX_SLICE_BYTES);
    while (end > start && end < tail.length && ((tail[end] ?? 0) & 0xc0) === 0x80) end -= 1;
    if (end === start) end = tail.length;
    yield {
      startByte: base + start,
      endByte: base + end,
      text: tail.subarray(start, end).toString('utf8'),
    };
    start = end;
  }
}

/**
 * @primitive createSliceWriter
 * @invariants
 * - Stores a growing stream slice by slice, each under its own number.
 * - A write that failed may still have been stored, so the next call repeats that very slice under the
 *   same number before it goes on. `store` must treat a repeated number as the same write.
 * @consumers `DurableChatService` (a turn's text and its thoughts)
 */
export function createSliceWriter(
  store: (slice: FlushSlice, number: number) => Promise<void>,
): (chunks: readonly Uint8Array[], totalBytes: number) => Promise<void> {
  let storedByteEnd = 0;
  let number = 0;
  let unsure: FlushSlice | undefined;
  const write = async (slice: FlushSlice): Promise<void> => {
    unsure = slice;
    await store(slice, number);
    unsure = undefined;
    storedByteEnd = slice.endByte;
  };
  return async (live, totalBytes) => {
    // More text can arrive while the unsure slice is written; `totalBytes` does not count it.
    const chunks = unsure ? live.slice() : live;
    if (unsure) await write(unsure);
    for (const slice of uncommittedSlices(chunks, totalBytes, storedByteEnd)) {
      number += 1;
      await write(slice);
    }
  };
}

/** Events whose place among each other the chat shows. Updates change something already in its place. */
const ORDERED_KINDS = new Set(['text', 'thought', 'tool_call', 'approval_requested']);

/** Waits before the last flush of a turn is tried again. */
const LAST_FLUSH_RETRY_MS = [50, 250];

/**
 * @primitive createFlushQueue
 * @invariants
 * - Runs one flush at a time, in order. One that fails rejects for its caller only; the next still runs.
 * - `flushLast` tries again a few times, because nothing flushes after it.
 * - `beforeEvent` stores what was streamed before anything of another kind goes on, so the saved order is the order
 *   things happened in and a tool call never lands in the middle of a sentence.
 * @consumers `DurableChatService`
 */
export function createFlushQueue(flushOnce: () => Promise<void>) {
  let previous: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    const run = previous.then(flushOnce);
    previous = run.catch(() => undefined);
    return run;
  };
  const flushLast = async (): Promise<void> => {
    for (const ms of LAST_FLUSH_RETRY_MS) {
      try {
        return await flush();
      } catch {
        await new Promise((resolve) => setTimeout(resolve, ms));
      }
    }
    return flush();
  };
  let streaming: string | undefined;
  const beforeEvent = async (kind: string): Promise<void> => {
    if (!ORDERED_KINDS.has(kind) || kind === streaming) return;
    const unsaved = streaming !== undefined;
    streaming = kind === 'text' || kind === 'thought' ? kind : undefined;
    // A failed write is repeated by the next flush; the event itself must not be lost over it.
    if (unsaved) await flush().catch(() => undefined);
  };
  return { flush, flushLast, beforeEvent };
}

export type SplitPieceKind = 'thought' | 'text';

/**
 * @primitive createSplitPieceFlusher
 * @invariants
 * - Queues `thought` and `text` pieces emitted synchronously inside `run(fn)` or `handle(ev, pushText)`
 *   and flushes each piece through `beforeEvent(piece.kind)` in emission order before pushing it,
 *   preserving thought-before-message order when one incoming `text` event yields both kinds.
 * - Calls to `run` and `handle` must be serialized (never overlapped) while `active` captures pieces.
 * - `settleProse` runs before a thought and before an event the order counts for: it emits prose that a parser still
 *   holds back, so that lands in front of them.
 * - Outside an active `run`/`handle` call, `emitThought` and `emitProse` forward immediately; empty
 *   strings are ignored.
 * - Public methods: `emitThought(text)`, `emitProse(text)`, `run(fn)`, `handle(ev, pushText)`.
 * @consumers `DurableChatService` (`packages/engine/src/turns/durable-chat.ts`), `flush-slices.test.ts`
 */
export function createSplitPieceFlusher(
  beforeEvent: (kind: string) => Promise<void>,
  pushThought: (text: string) => void,
  pushProse: (text: string) => void,
  settleProse: () => void = () => {},
) {
  let active: Array<{ readonly kind: SplitPieceKind; readonly text: string }> | null = null;
  const emit = (kind: SplitPieceKind, text: string): void => {
    if (text.length === 0) return;
    if (active) active.push({ kind, text });
    else if (kind === 'thought') pushThought(text);
    else pushProse(text);
  };
  const run = async (fn: () => void): Promise<void> => {
    const pieces: Array<{ readonly kind: SplitPieceKind; readonly text: string }> = [];
    active = pieces;
    try {
      fn();
    } finally {
      active = null;
    }
    for (const piece of pieces) {
      await beforeEvent(piece.kind);
      if (piece.kind === 'thought') pushThought(piece.text);
      else pushProse(piece.text);
    }
  };
  return {
    emitThought: (text: string): void => {
      if (text.length === 0) return;
      settleProse();
      emit('thought', text);
    },
    emitProse: (text: string): void => emit('text', text),
    run,
    async handle(
      ev: { readonly kind: string; readonly text?: string },
      pushText: (text: string) => void,
    ): Promise<void> {
      if (ev.kind === 'text') {
        if (ev.text) await run(() => pushText(ev.text as string));
      } else if (ev.kind === 'thought') {
        if (ev.text) {
          await run(settleProse);
          await beforeEvent('thought');
          pushThought(ev.text);
        }
      } else {
        if (ORDERED_KINDS.has(ev.kind)) await run(settleProse);
        await beforeEvent(ev.kind);
      }
    },
  };
}
