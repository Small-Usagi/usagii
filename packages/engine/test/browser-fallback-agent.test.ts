import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { OptionalToolSpec } from '@usagii/shared';
import { AgentBrowserFallback } from '../src/browser/agent-browser-fallback';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import { ToolManager } from '../src/tools/tool-manager';
import { caller, FakeElement, FakeTab, openTab, refFor, SECRET } from './helpers/fake-browser-tab';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker();
afterEach(() => temps.cleanup());

const PIN = '0.45.1';
const NATIVE: Record<string, string> = {
  'win32-x64': 'cli-win32-x64-msvc',
  'linux-x64': 'cli-linux-x64-gnu',
  'linux-arm64': 'cli-linux-arm64-gnu',
  'darwin-x64': 'cli-darwin-x64',
  'darwin-arm64': 'cli-darwin-arm64',
};

function setup(options: { spec?: Partial<OptionalToolSpec>; browser?: string | null } = {}) {
  const installDir = temps.make('agent-browser-');
  const bin = join(
    installDir,
    'node_modules/@agent-browser',
    NATIVE[`${process.platform}-${process.arch}`] ?? 'none',
    'bin',
  );
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser'),
    '',
  );
  const runs: { cmd: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const state = { url: 'https://public.example/', during: () => {} };
  const fallback = new AgentBrowserFallback({
    homeDir: join(installDir, 'home'),
    baseEnv: { PATH: '/bin', AGENT_BROWSER_CDP: '9222', AGENT_BROWSER_AUTO_CONNECT: '1' },
    findBrowser: () => (options.browser === undefined ? '/browser' : options.browser),
    toolManager: {
      probe: async () =>
        ({ status: 'ready', version: PIN, installDir, ...options.spec }) as OptionalToolSpec,
      getPinnedLockEntry: () => ({ version: PIN }),
    },
    run: async (cmd, env, signal) => {
      runs.push({ cmd, env });
      state.during();
      signal.throwIfAborted();
      const data = { url: state.url, snapshot: '- button "Go" [ref=e1]' };
      return { exitCode: 0, stdout: JSON.stringify({ success: true, data }) };
    },
  });
  const tab = new FakeTab();
  tab.add(1, new FakeElement('INPUT', 'text', 'textbox', 'Token'));
  const service = new BrowserAgentService({ connect: () => tab.host, fallback });
  openTab(service, 'preview-1');
  service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
  const call = (args: Record<string, unknown>) =>
    service.callTool(caller(), 'browser_fallback_agent', args);
  /** Makes the broker fail once, which is the engine's opt-in for this tab. */
  const breakBroker = async () => {
    tab.before = () => {
      throw new Error('pipe closed');
    };
    const failed = await service.callTool(caller(), 'browser_snapshot', {});
    expect(failed.errorCode).toBe('BROWSER_UNAVAILABLE');
    tab.before = () => undefined;
  };
  return { fallback, service, tab, runs, state, call, breakBroker };
}

describe('fallback availability', () => {
  test('needs the pinned tool, its native binary and an installed browser', async () => {
    expect(await setup().fallback.available()).toBe(true);
    for (const options of [
      { spec: { status: 'not_installed' as const } },
      { spec: { version: '0.44.0' } },
      { spec: { installDir: '/missing' } },
      { browser: null },
    ]) {
      const { fallback, call, runs } = setup(options);
      expect(await fallback.available()).toBe(false);
      const reply = await call({ action: 'open', url: 'https://public.example' });
      expect(reply.errorCode).toBe('FALLBACK_UNAVAILABLE');
      expect(runs).toHaveLength(0);
    }
  });

  test('ToolManager recognizes the CLI-only package', async () => {
    const root = temps.make('tools-');
    const pkg = join(root, 'agent-browser/node_modules/agent-browser');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'bin/agent-browser.js'), '');
    const manifest = { version: PIN, bin: { 'agent-browser': './bin/agent-browser.js' } };
    writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest));
    const spec = await new ToolManager({ toolsRootDir: root }).probe('agent-browser');
    expect(spec).toMatchObject({ status: 'ready', version: PIN });
  });
});

describe('fallback isolation', () => {
  test('never attaches to a browser through flags, environment, config or agent text', async () => {
    const { call, runs } = setup();
    await call({ action: 'open', url: 'https://public.example/' });
    await call({ action: 'fill', ref: '@e1', value: '--cdp=9222' });
    for (const { cmd, env } of runs) {
      const separator = cmd.indexOf('--');
      const flags = separator === -1 ? cmd : cmd.slice(0, separator);
      const attaching = /^(--(cdp|auto-connect|profile|pin-tab|state).*|connect)$/;
      expect(flags.filter((flag) => attaching.test(flag))).toEqual([]);
      expect(flags).toContain('--no-auto-connect');
      const config = cmd[cmd.indexOf('--config') + 1] as string;
      expect(readFileSync(config, 'utf8')).toBe('{}');
      expect(Object.keys(env).filter((name) => name.startsWith('AGENT_BROWSER_'))).toEqual([
        'AGENT_BROWSER_NO_VERSION_CHECK',
      ]);
    }
  });

  test('refuses local addresses and hides a page that redirected to one', async () => {
    const { call, runs, state } = setup();
    const local = await call({ action: 'open', url: 'http://127.0.0.1:9000' });
    expect(local.errorCode).toBe('NAVIGATION_BLOCKED');
    expect(runs).toHaveLength(0);
    state.url = 'http://192.168.0.1/';
    const redirected = await call({ action: 'open', url: 'https://public.example/' });
    expect(redirected.errorCode).toBe('NAVIGATION_BLOCKED');
    expect(runs.at(-1)?.cmd.at(-1)).toBe('close');
  });

  test('production WebView2 arguments open no debugging port', () => {
    const source = readFileSync(
      resolve(import.meta.dir, '../../../src-tauri/src/preview.rs'),
      'utf8',
    );
    const production = /fn production_preview_browser_args\(\)[^{]*\{([^}]*)\}/.exec(source)?.[1];
    // `None` is the debugging port argument.
    expect(production?.trim()).toBe('preview_browser_args(None)');
    expect(source.split('#[cfg(test)]\nmod tests')[0]).not.toContain('--cdp');
  });
});

describe('fallback for a leased tab', () => {
  const open = { action: 'open', tabId: 'preview-1' };

  test('needs a broker failure in the same turn', async () => {
    const { call, service, breakBroker } = setup();
    expect((await call(open)).errorCode).toBe('FALLBACK_NOT_ALLOWED');
    await breakBroker();
    expect((await call(open)).ok).toBe(true);
    service.endTurn('thread-1', 'turn-1');
    expect((await call(open)).errorCode).toBe('FALLBACK_NOT_ALLOWED');
  });

  test('is refused during human_takeover and credential_fill, also for an open session', async () => {
    const { call, service, tab, runs, breakBroker } = setup();
    await breakBroker();
    expect((await call(open)).ok).toBe(true);
    const { text } = await service.callTool(caller(), 'browser_snapshot', {});
    const before = runs.length;

    let release: (value: 'canceled') => void = () => undefined;
    tab.onPrompt = () => new Promise((done) => (release = done));
    const prompt = service.callTool(caller(), 'browser_request_credential_fill', {
      targetRef: refFor(text, 'Token'),
      fieldKind: 'token',
      reason: 'x',
    });
    await Bun.sleep(5);
    expect(service.controlState().leases[0]?.mode).toBe('credential_fill');
    expect((await call(open)).errorCode).toBe('USER_TAKEN_OVER');
    expect((await call({ action: 'snapshot' })).errorCode).toBe('USER_TAKEN_OVER');
    release('canceled');
    await prompt;

    service.handleControlAction('preview-1', 'take_over');
    expect((await call(open)).errorCode).toBe('USER_TAKEN_OVER');
    expect((await call({ action: 'snapshot' })).errorCode).toBe('USER_TAKEN_OVER');
    expect(runs.length).toBe(before);
  });

  test('a takeover discards a running command', async () => {
    const { call, service, state, breakBroker } = setup();
    await breakBroker();
    await call(open);
    state.during = () => service.handleControlAction('preview-1', 'take_over');
    expect((await call({ action: 'snapshot' })).errorCode).toBe('USER_TAKEN_OVER');
  });

  test('is refused after a credential was filled, and never carries one', async () => {
    const { call, service, tab, runs, breakBroker } = setup();
    await breakBroker();
    const { text } = await service.callTool(caller(), 'browser_snapshot', {});
    tab.onPrompt = async (ref) => {
      service.credentials.stage(ref, new TextEncoder().encode(SECRET));
      return 'staged';
    };
    const filled = await service.callTool(caller(), 'browser_request_credential_fill', {
      targetRef: refFor(text, 'Token'),
      fieldKind: 'token',
      reason: 'x',
    });
    expect(filled.ok).toBe(true);
    expect(runs).toHaveLength(0);
    expect((await call(open)).errorCode).toBe('FALLBACK_NOT_ALLOWED');
    const direct = await call({ action: 'request_credential_fill', ref: '@e1' });
    expect(direct.errorCode).toBe('INVALID_ARGUMENTS');
  });
});
