import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedAcpHandshake, rememberAcpAnswers } from '../src/acp/handshake';

describe('cachedAcpHandshake', () => {
  test('a legacy boolean cache entry is asked again once, so probed capabilities are not lost', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-cache-'));
    try {
      const binary = join(dir, 'fake-acp');
      writeFileSync(binary, '');
      const info = statSync(binary);
      const key = JSON.stringify([binary, info.mtimeMs, info.size, []]);
      const file = join(dir, 'answers.json');
      writeFileSync(file, JSON.stringify({ [key]: true }));
      rememberAcpAnswers(file);

      let calls = 0;
      const handshake = async () => {
        calls += 1;
        return { version: '1.0.0', mcpCapabilities: { http: true } };
      };
      const first = await cachedAcpHandshake(binary, [], handshake, false);
      expect(first.answer?.mcpCapabilities).toEqual({ http: true });
      expect(calls).toBe(1);
      const second = await cachedAcpHandshake(binary, [], handshake, false);
      expect(second.answer?.mcpCapabilities).toEqual({ http: true });
      expect(calls).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
