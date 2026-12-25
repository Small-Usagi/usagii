import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPidAlive } from '../src/acp/transport/process-tree';

const waitFor = async (look: () => boolean): Promise<boolean> => {
  for (let n = 0; n < 200; n += 1) {
    if (look()) return true;
    await Bun.sleep(50);
  }
  return false;
};

// Switching profiles stops the engine; a program it was still asking must not live on in the old profile.
test.if(process.platform === 'win32')(
  'a program behind a .cmd file ends with the engine that was asking it',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-orphans-'));
    const pidFile = join(dir, 'pid');
    const silent = join(dir, 'silent.ts');
    const shim = join(dir, 'harness.cmd');
    const asker = join(dir, 'asker.ts');
    writeFileSync(
      silent,
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
    );
    writeFileSync(shim, `@"${process.execPath}" "${silent}"\r\n`);
    const handshake = join(import.meta.dir, '../src/acp/handshake.ts');
    writeFileSync(
      asker,
      `const { acpHandshake } = await import(${JSON.stringify(handshake)});
       await acpHandshake(${JSON.stringify(shim)}, [], { ...process.env }, 60_000);`,
    );
    const engine = Bun.spawn([process.execPath, asker], { stdout: 'ignore', stderr: 'inherit' });
    let pid = 0;
    try {
      expect(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile).length > 0)).toBe(
        true,
      );
      pid = Number(readFileSync(pidFile, 'utf8'));
      expect(isPidAlive(pid)).toBe(true);
      engine.kill('SIGKILL');
      await engine.exited;
      expect(await waitFor(() => !isPidAlive(pid))).toBe(true);
    } finally {
      engine.kill('SIGKILL');
      if (pid && isPidAlive(pid)) process.kill(pid, 'SIGKILL');
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
  30_000,
);
