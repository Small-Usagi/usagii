import { describe, expect, test } from 'bun:test';
import { fuzzyScore } from '../src/primitives/command/fuzzy';

describe('composer command filtering', () => {
  test('keyword aliases are searchable and a direct exact hit ranks first', () => {
    const keywordMatch = fuzzyScore('Open settings', '  PREFS  ', ['configuration', 'prefs']);
    expect(keywordMatch).toBeGreaterThan(0);
    expect(keywordMatch).toBeLessThan(fuzzyScore('Prefs', 'prefs'));
    expect(fuzzyScore('Open settings', 'prefs', ['configuration'])).toBe(0);
  });

  test('a word-start match beats the same text inside a word', () => {
    expect(fuzzyScore('open-file', 'file')).toBeGreaterThan(fuzzyScore('openprofile', 'file'));
  });

  test('blank searches give every row equal weight to preserve registration order', () => {
    expect(['', 'Open files', 'Review'].map((value) => fuzzyScore(value, ' \t '))).toEqual([
      1, 1, 1,
    ]);
  });
});
