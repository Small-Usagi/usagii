import { describe, expect, test } from 'bun:test';
import { COMPACTION_SUMMARY_MAX_CHARS } from '@usagii/shared';
import { capCompactionSummary } from '../src/context/background-compactor';

describe('capCompactionSummary', () => {
  test('keeps a summary under the cap as is', () => {
    expect(capCompactionSummary('## Goal\n- ship')).toEqual({
      text: '## Goal\n- ship',
      truncated: false,
    });
  });

  test('cuts a long summary on a whole line near the cap', () => {
    const line = `${'a'.repeat(99)}\n`;
    const text = line.repeat(Math.ceil(COMPACTION_SUMMARY_MAX_CHARS / 100) + 5);
    const out = capCompactionSummary(text);
    expect(out.truncated).toBe(true);
    expect(out.text.length).toBeLessThanOrEqual(COMPACTION_SUMMARY_MAX_CHARS);
    expect(out.text.length).toBeGreaterThan(COMPACTION_SUMMARY_MAX_CHARS * 0.8);
    expect(out.text.endsWith('a')).toBe(true);
  });

  test('never ends on half of a surrogate pair', () => {
    const text = `${'b'.repeat(COMPACTION_SUMMARY_MAX_CHARS - 1)}😀tail`;
    const out = capCompactionSummary(text);
    expect(out.truncated).toBe(true);
    expect(/[\uD800-\uDBFF]$/.test(out.text)).toBe(false);
  });
});
