import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { decodeMessage, PROTOCOL_VERSION, ProtocolError } from '../src/index';

interface PayloadCase {
  readonly type: string;
  readonly accept: boolean;
  readonly payload: Record<string, unknown>;
}

/** One request payload per line, with whether the engine's decoder must accept it. */
const CASES = readFileSync(
  new URL('../fixtures/request-payloads-v1.jsonl', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as PayloadCase);

const THREAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TURN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function decode(type: string, payload: unknown): unknown {
  return decodeMessage(JSON.stringify({ v: PROTOCOL_VERSION, id: 'm1', type, payload }));
}

/** Only the decoder's own rejection counts as "not accepted"; any other error fails the test. */
function accepts(type: string, payload: unknown): boolean {
  try {
    decode(type, payload);
    return true;
  } catch (error) {
    if (!(error instanceof ProtocolError) || error.code !== 'malformed') throw error;
    return false;
  }
}

describe('request payload contract', () => {
  for (const type of new Set(CASES.map((entry) => entry.type))) {
    test(type, () => {
      const wrong = CASES.filter(
        (entry) => entry.type === type && accepts(type, entry.payload) !== entry.accept,
      );
      expect(wrong).toEqual([]);
    });
  }

  test('turn.rewind.symbol bounds the worktree path', () => {
    const rewind = (worktreePath: string) =>
      accepts('turn.rewind.symbol', {
        filePath: 'src/a.ts',
        symbolName: 'fn',
        threadId: THREAD_ID,
        turnId: TURN_ID,
        worktreePath,
      });
    expect(rewind('w'.repeat(4096))).toBe(true);
    expect(rewind('w'.repeat(4097))).toBe(false);
  });

  test('clipboard.inspectError caps the text at 64 KB', () => {
    const inspect = (bytes: number) =>
      accepts('clipboard.inspectError', { rootPath: null, text: 'x'.repeat(bytes) });
    expect(inspect(64 * 1024)).toBe(true);
    expect(inspect(64 * 1024 + 1)).toBe(false);
  });

  test('a rejected payload never echoes its keys or values', () => {
    let message = '';
    try {
      decode('thread.send', {
        threadId: THREAD_ID,
        prompt: 'x',
        presetId: 'builder',
        route: 'fake',
        apiKey: 'SECRET_VALUE',
      });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('malformed');
    expect(message).not.toContain('SECRET_VALUE');
    expect(message).not.toContain('apiKey');
  });
});
