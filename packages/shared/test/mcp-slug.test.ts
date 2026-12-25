import { describe, expect, test } from 'bun:test';
import { mcpSlug } from '../src/app/mcp';

describe('mcpSlug', () => {
  test('lower-cases, joins words with dashes and trims dashes at both ends', () => {
    expect(mcpSlug('  My GitHub Server!! ')).toBe('my-github-server');
    expect(mcpSlug('---a---b---')).toBe('a-b');
  });

  test('falls back to server when nothing is left', () => {
    expect(mcpSlug('!!!')).toBe('server');
    expect(mcpSlug('')).toBe('server');
  });

  test('stays fast on a long run of separators', () => {
    const started = performance.now();
    expect(mcpSlug(`${'-'.repeat(200_000)}x`)).toBe('x');
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('keeps at most 40 characters', () => {
    expect(mcpSlug('a'.repeat(100))).toHaveLength(40);
  });
});
