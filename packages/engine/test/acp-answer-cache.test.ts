import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedAcpHandshake } from '../src/acp/handshake';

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
});
