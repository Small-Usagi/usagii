import { describe, expect, test } from 'bun:test';
import { hideSecrets, hideSecretsIn } from '../src/preview/hide-secrets';

describe('hideSecrets', () => {
  test.each([
    ['use sk-live1234567890abcdef now', 'use [hidden secret] now'],
    ['DATABASE_PASSWORD=hunter22', 'DATABASE_PASSWORD=[hidden secret]'],
    ['"password": "correct horse"', '"password": "[hidden secret]"'],
    ['Authorization: Bearer abcdef0123456789abcd', 'Authorization: Bearer [hidden secret]'],
    ['postgres://me:s3cret@db/x', 'postgres://me:[hidden secret]@db/x'],
  ])('hides %s', (text, hidden) => {
    expect(hideSecrets(text)).toBe(hidden);
  });

  test.each([
    'function login(password: string, token: Token) {}',
    'const token = getToken()',
    'password = process.env.PASSWORD',
    'The session: it ended',
    'Bearer tokens are fine',
  ])('leaves code alone: %s', (text) => {
    expect(hideSecrets(text)).toBe(text);
  });

  test('can keep the number of bytes', () => {
    for (const text of [
      'ü sk-live1234567890abcdef ü',
      'PASSWORD=abcdef',
      'a sk-aaaaaaaa1 b sk-aaaaaaaa1 c',
    ]) {
      const hidden = hideSecrets(text, { keepLength: true });
      expect(Buffer.byteLength(hidden)).toBe(Buffer.byteLength(text));
      expect(hidden).not.toContain('aaaaaa');
      expect(hidden).not.toContain('abcdef');
    }
  });

  test('looks at the names of values, and drops session ids', () => {
    const input = { password: 'abcdefg', list: [{ sessionId: 'x1' }], tokens: 12, note: 'hi' };
    expect(hideSecretsIn(input, (text) => text)).toEqual({
      password: '[hidden secret]',
      list: [{ sessionId: '' }],
      tokens: 12,
      note: 'hi',
    });
  });
});
