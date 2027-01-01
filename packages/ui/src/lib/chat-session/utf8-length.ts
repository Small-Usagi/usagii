/**
 * UTF-8 byte length without allocating the encoded buffer.
 * Matches `TextEncoder` for well-formed text, including surrogate pairs and a lone surrogate
 * (counted as U+FFFD, 3 bytes).
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code < 0xd800 || code > 0xdfff) bytes += 3;
    else if (code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export interface TextChunk {
  startByte: number;
  text: string;
}

/** Joined reply or thought text, kept so a new piece does not rebuild the whole string. */
export interface TextRun {
  chunks: TextChunk[];
  joined: string;
  bytes: number;
  /** Pieces arrived in order, each starting where the last ended. */
  ordered: boolean;
  /** An out-of-order piece arrived; the join is stale until the next read. */
  dirty: boolean;
}

export function createTextRun(): TextRun {
  return { chunks: [], joined: '', bytes: 0, ordered: true, dirty: false };
}

/** Record one range. A piece that continues the end is appended; anything else is rebuilt on read. */
export function pushChunk(run: TextRun, startByte: number, text: string): void {
  run.chunks.push({ startByte, text });
  const size = utf8ByteLength(text);
  if (run.ordered && startByte === run.bytes) {
    run.joined += text;
    run.bytes += size;
    return;
  }
  run.ordered = false;
  run.dirty = true;
}

function contiguous(chunks: readonly TextChunk[]): boolean {
  let at = 0;
  for (const chunk of chunks) {
    if (chunk.startByte !== at) return false;
    at += utf8ByteLength(chunk.text);
  }
  return true;
}

/** The same string and byte length `sort` + `join` + `TextEncoder` would produce. */
export function readRun(run: TextRun): { readonly text: string; readonly bytes: number } {
  if (!run.dirty) return { text: run.joined, bytes: run.bytes };
  const sorted = [...run.chunks].sort((a, b) => a.startByte - b.startByte);
  run.joined = sorted.map((chunk) => chunk.text).join('');
  run.bytes = utf8ByteLength(run.joined);
  run.ordered = contiguous(sorted);
  run.dirty = false;
  return { text: run.joined, bytes: run.bytes };
}
