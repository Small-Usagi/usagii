import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSafeChildEnv } from '../src/acp/transport/process-tree';
import { AgentBrowserDriver } from '../src/browser/driver';
import {
  OutputLimitExceededError,
  readBoundedStreams,
  runBoundedCommand,
} from '../src/process/bounded-output';
import { ToolManager } from '../src/tools/tool-manager';

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
}

describe('bounded subprocess output', () => {
  test('streams share one budget: at the limit passes, one byte over rejects', async () => {
    let overflows = 0;
    const options = {
      maxBytes: 6,
      label: 'x',
      onOverflow: () => {
        overflows += 1;
      },
    };
    expect(await readBoundedStreams([streamOf('ab', 'c'), streamOf('def')], options)).toEqual([
      'abc',
      'def',
    ]);
    expect(overflows).toBe(0);
    await expect(
      readBoundedStreams([streamOf('abcd'), streamOf('efg')], options),
    ).rejects.toBeInstanceOf(OutputLimitExceededError);
    expect(overflows).toBe(1);
  });

  test('kills a child that never stops writing', async () => {
    const started = Date.now();
    await expect(
      runBoundedCommand(
        [process.execPath, '-e', 'for (;;) require("fs").writeSync(1, "x".repeat(4096))'],
        {
          env: buildSafeChildEnv(process.env, []),
          timeoutMs: 10_000,
          maxBytes: 64 * 1024,
          label: 'flood',
        },
      ),
    ).rejects.toThrow('flood exceeded the 65536-byte output limit');
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  test('returns the exit code and both streams', async () => {
    expect(
      await runBoundedCommand(
        [process.execPath, '-e', 'console.log("out"); console.error("err"); process.exit(3)'],
        { env: buildSafeChildEnv(process.env, []), timeoutMs: 10_000, label: 'ok' },
      ),
    ).toEqual({ exitCode: 3, stdout: 'out\n', stderr: 'err\n' });
  });
});

describe('default CLI runners scrub the environment', () => {
  const vars = {
    ANTHROPIC_API_KEY: 'sk-ant-test',
    OPENAI_API_KEY: 'sk-test',
    NPM_TOKEN: 'npm-test',
    HTTPS_PROXY: 'http://proxy.test:8080',
    NODE_EXTRA_CA_CERTS: '/ca.pem',
  };
  const saved = new Map<string, string | undefined>();
  let spawn: Mock<typeof Bun.spawn>;
  let dir: string;

  beforeEach(() => {
    for (const [key, value] of Object.entries(vars)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
    dir = mkdtempSync(join(tmpdir(), 'usagii-bounded-'));
    spawn = spyOn(Bun, 'spawn').mockImplementation((() => {
      throw new Error('spawn intercepted');
    }) as never);
  });

  afterEach(() => {
    spawn.mockRestore();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  function spawnOptions(): { env: Record<string, string>; windowsHide?: boolean } {
    expect(spawn).toHaveBeenCalledTimes(1);
    return (spawn.mock.calls[0] as unknown[])[1] as never;
  }

  test('AgentBrowserDriver forwards no secrets and no proxy settings', async () => {
    const driver = new AgentBrowserDriver({ binaryPath: '/fake/agent-browser' });
    await driver.connect(9333);
    await expect(driver.mockRoute({ urlPattern: '**/api', body: '{}' } as never)).rejects.toThrow(
      'spawn intercepted',
    );
    const options = spawnOptions();
    expect(options.windowsHide).toBe(true);
    for (const key of Object.keys(vars)) expect(options.env).not.toHaveProperty(key);
  });

  test('ToolManager installs keep proxy and CA settings but no secrets', async () => {
    const manager = new ToolManager({ toolsRootDir: dir, bunPath: '/fake/bun' });
    await expect(manager.install('playwright-core')).rejects.toThrow('spawn intercepted');
    const options = spawnOptions();
    expect(options.windowsHide).toBe(true);
    expect(options.env).toMatchObject({
      HTTPS_PROXY: vars.HTTPS_PROXY,
      NODE_EXTRA_CA_CERTS: vars.NODE_EXTRA_CA_CERTS,
    });
    for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'NPM_TOKEN']) {
      expect(options.env).not.toHaveProperty(key);
    }
  });
});
