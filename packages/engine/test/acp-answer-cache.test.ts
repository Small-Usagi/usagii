import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedAcpHandshake, rememberAcpAnswers } from '../src/acp/handshake';

describe('cachedAcpHandshake', () => {
  test('a cached success returns the saved initialize answer, so probed capabilities survive', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-cache-'));
    try {
      const binary = join(dir, 'fake-acp');
      writeFileSync(binary, '');
      let calls = 0;
      const handshake = async () => {
        calls += 1;
        return { version: '1.0.0', mcpCapabilities: { http: true } };
      };
      await cachedAcpHandshake(binary, [], handshake, false);
      const second = await cachedAcpHandshake(binary, [], handshake, false);
      expect(second.answer?.mcpCapabilities).toEqual({ http: true });
      expect(calls).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a success saved without its answer by an older version is asked again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-cache-'));
    const file = join(dir, 'harness-checks.json');
    try {
      const binary = join(dir, 'fake-acp');
      writeFileSync(binary, '');
      const { mtimeMs, size } = statSync(binary);
      writeFileSync(file, JSON.stringify({ [JSON.stringify([binary, mtimeMs, size, []])]: true }));
      rememberAcpAnswers(file);
      const entry = await cachedAcpHandshake(
        binary,
        [],
        async () => ({ version: '1.0.0', mcpCapabilities: { http: true } }),
        false,
      );
      expect(entry.answer?.mcpCapabilities).toEqual({ http: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
