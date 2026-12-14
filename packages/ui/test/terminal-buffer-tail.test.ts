import { describe, expect, test } from 'bun:test';
import { type BufferRows, readBufferTail } from '../src/features/terminal/screen';

const buffer = (rows: readonly (readonly [string, boolean])[]): BufferRows => ({
  length: rows.length,
  getLine: (y) => {
    const row = rows[y];
    if (!row) return undefined;
    return {
      isWrapped: row[1],
      translateToString: (trimRight) => (trimRight ? row[0].replace(/\s+$/, '') : row[0]),
    };
  },
});

describe('readBufferTail', () => {
  test('joins soft-wrapped rows into one line and keeps spaces at the wrap', () => {
    const rows = buffer([
      ['$ echo one ', false],
      ['two', true],
      ['next   ', false],
    ]);
    expect(readBufferTail(rows, 10)).toBe('$ echo one two\nnext');
  });

  test('leaves out rows that continue a line starting above the window', () => {
    const rows = buffer([
      ['export PASSWORD=', false],
      ['hunter2-rest', true],
      ['ok', false],
    ]);
    expect(readBufferTail(rows, 2)).toBe('ok');
    expect(readBufferTail(rows, 3)).toBe('export PASSWORD=hunter2-rest\nok');
  });
});
