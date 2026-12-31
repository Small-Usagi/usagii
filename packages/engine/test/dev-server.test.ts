import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DevServerAgentEvent } from '@usagii/shared';
import { DevServerManager } from '../src/devserver/dev-server-manager';
import { extractLoopbackUrls } from '../src/devserver/loopback-urls';
import { probeLoopbackReady } from '../src/devserver/port-probe';
import { hostReadableRoot, ProjectDetector } from '../src/devserver/project-detector';
import { endWithCommand } from '../src/devserver/shell-command';
import { type PtySpawnFn, PtyTerminalManager } from '../src/pty/manager';

const tempDirs: string[] = [];

function makeTempWorkspace(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `usagii-devserver-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

interface FakePtySession {
  readonly command: readonly string[];
  readonly writes: string[];
  killed: boolean;
  closed: boolean;
  emitData: (text: string) => void;
  exit: (code: number) => void;
}

function createFakePtyHarness(): {
  readonly manager: PtyTerminalManager;
  readonly sessions: FakePtySession[];
} {
  const sessions: FakePtySession[] = [];
  const spawnImpl: PtySpawnFn = (command, options) => {
    let resolveExited!: (code: number) => void;
    const exited = new Promise<number>((resolve) => {
      resolveExited = resolve;
    });
    const fake: FakePtySession = {
      command,
      writes: [],
      killed: false,
      closed: false,
      emitData: (text: string) => {
        options.terminal.data({}, text);
      },
      exit: (code: number) => {
        resolveExited(code);
      },
    };
    sessions.push(fake);
    return {
      pid: 9000 + sessions.length,
      exited,
      kill() {
        fake.killed = true;
        resolveExited(0);
      },
      terminal: {
        write(data: string) {
          fake.writes.push(data);
        },
        resize() {},
        close() {
          fake.closed = true;
        },
      },
    };
  };

  const manager = new PtyTerminalManager({
    spawnImpl,
    probe: {
      platform: 'linux',
      env: {},
      which: (bin) => (bin === 'sh' || bin === 'bash' ? `/bin/${bin}` : null),
      exists: () => false,
    },
  });
  return { manager, sessions };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ProjectDetector', () => {
  test('classifies Vite and Next.js workspaces as web with autoOpenPreview: true', () => {
    const detector = new ProjectDetector();

    const viteDir = makeTempWorkspace('vite');
    writeFileSync(join(viteDir, 'bun.lock'), '', 'utf8');
    writeJson(join(viteDir, 'package.json'), {
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^6.0.0' },
    });
    const viteTargets = detector.detect(viteDir);
    expect(viteTargets).toHaveLength(1);
    expect(viteTargets[0]).toMatchObject({
      kind: 'web',
      label: 'Vite Dev',
      command: 'bun run dev',
      packageManager: 'bun',
      autoOpenPreview: true,
      status: 'idle',
    });

    const nextDir = makeTempWorkspace('next');
    writeFileSync(join(nextDir, 'pnpm-lock.yaml'), '', 'utf8');
    writeJson(join(nextDir, 'package.json'), {
      scripts: { dev: 'next dev' },
      dependencies: { next: '15.0.0' },
    });
    const nextTargets = detector.detect(nextDir);
    expect(nextTargets).toHaveLength(1);
    expect(nextTargets[0]).toMatchObject({
      kind: 'web',
      label: 'Next.js Dev',
      command: 'pnpm run dev',
      packageManager: 'pnpm',
      autoOpenPreview: true,
    });
  });

  test('classifies Tauri workspaces, extracts devUrl into suppressedRendererPort, and prefers tauri:dev:isolated', () => {
    const detector = new ProjectDetector();
    const tauriDir = makeTempWorkspace('tauri');
    writeFileSync(join(tauriDir, 'bun.lock'), '', 'utf8');
    writeJson(join(tauriDir, 'package.json'), {
      scripts: {
        dev: 'vite',
        'tauri:dev': 'tauri dev',
        'tauri:dev:isolated': 'bun scripts/tauri-dev-isolated.ts',
      },
      devDependencies: { '@tauri-apps/cli': '^2.0.0', vite: '^6.0.0' },
    });
    writeJson(join(tauriDir, 'src-tauri', 'tauri.conf.json'), {
      build: { devUrl: 'http://localhost:1420' },
    });

    const targets = detector.detect(tauriDir);
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({
      id: 'desktop-tauri',
      kind: 'desktop-tauri',
      command: 'bun run tauri:dev:isolated',
      suppressedRendererPort: 1420,
      autoOpenPreview: false,
      status: 'idle',
    });

    // Updating package.json without tauri:dev:isolated invalidates cache via mtime and falls back to tauri:dev
    writeJson(join(tauriDir, 'package.json'), {
      scripts: { 'tauri:dev': 'tauri dev' },
      devDependencies: { '@tauri-apps/cli': '^2.0.0' },
    });
    const future = new Date(Date.now() + 5_000);
    utimesSync(join(tauriDir, 'package.json'), future, future);

    const updatedTargets = detector.detect(tauriDir);
    expect(updatedTargets[0]?.command).toBe('bun run tauri:dev');
  });

  test('classifies Electron, FastAPI, Hono, and Flutter workspaces', () => {
    const detector = new ProjectDetector();

    const electronDir = makeTempWorkspace('electron');
    writeFileSync(join(electronDir, 'yarn.lock'), '', 'utf8');
    writeJson(join(electronDir, 'package.json'), {
      scripts: { 'electron:dev': 'electron-vite dev --port 5175' },
      devDependencies: { 'electron-vite': '^2.0.0', electron: '^33.0.0' },
    });
    expect(detector.detect(electronDir)[0]).toMatchObject({
      kind: 'desktop-electron',
      command: 'yarn electron:dev',
      suppressedRendererPort: 5175,
      autoOpenPreview: false,
    });

    const honoDir = makeTempWorkspace('hono');
    writeFileSync(join(honoDir, 'bun.lock'), '', 'utf8');
    writeJson(join(honoDir, 'package.json'), {
      scripts: { dev: 'bun run --hot src/index.ts --port 3001' },
      dependencies: { hono: '^4.0.0' },
    });
    expect(detector.detect(honoDir)[0]).toMatchObject({
      kind: 'api-backend',
      label: 'Hono API',
      detectedPort: 3001,
      autoOpenPreview: false,
    });

    const fastapiDir = makeTempWorkspace('fastapi');
    writeFileSync(
      join(fastapiDir, 'requirements.txt'),
      'fastapi==0.115.0\nuvicorn==0.32.0\n',
      'utf8',
    );
    expect(detector.detect(fastapiDir)[0]).toMatchObject({
      kind: 'api-backend',
      label: 'FastAPI',
      packageManager: 'python',
      autoOpenPreview: false,
    });

    const flutterDir = makeTempWorkspace('flutter');
    writeFileSync(join(flutterDir, 'pubspec.yaml'), 'name: sample_app\n', 'utf8');
    expect(detector.detect(flutterDir)[0]).toMatchObject({
      kind: 'desktop-native',
      command: 'flutter run',
      packageManager: 'flutter',
      autoOpenPreview: false,
    });
  });

  test('honors .uraura/launch.json monorepo overrides over heuristics', () => {
    const detector = new ProjectDetector();
    const monoDir = makeTempWorkspace('monorepo');
    writeFileSync(join(monoDir, 'bun.lock'), '', 'utf8');
    writeJson(join(monoDir, 'package.json'), {
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^6.0.0' },
    });
    writeJson(join(monoDir, '.uraura', 'launch.json'), {
      targets: [
        {
          id: 'web-app',
          label: 'Web App',
          kind: 'web',
          command: 'bun run --filter web dev',
          port: 5173,
        },
        {
          id: 'desktop',
          label: 'Desktop Shell',
          kind: 'desktop-tauri',
          command: 'bun run tauri:dev',
        },
        {
          id: 'api',
          label: 'Edge API',
          kind: 'api-backend',
          command: 'bun run --filter api dev',
          port: 3001,
        },
      ],
    });

    const targets = detector.detect(monoDir);
    expect(
      targets.map((t) => ({ id: t.id, kind: t.kind, autoOpenPreview: t.autoOpenPreview })),
    ).toEqual([
      { id: 'web-app', kind: 'web', autoOpenPreview: true },
      { id: 'desktop', kind: 'desktop-tauri', autoOpenPreview: false },
      { id: 'api', kind: 'api-backend', autoOpenPreview: false },
    ]);
  });
});

describe('DevServerManager', () => {
  test('extracts ANSI-stripped loopback URLs, ignores excluded Usagii ports, and suppresses auto-open for Tauri :1420', async () => {
    const matches = extractLoopbackUrls(
      '\u001b[32m  ➜  Local:   \u001b[36mhttp://localhost:5173/\u001b[0m\n  API: http://[::1]:3001/health',
    );
    expect(matches).toEqual([
      { port: 5173, url: 'http://127.0.0.1:5173' },
      { port: 3001, url: 'http://127.0.0.1:3001' },
    ]);

    const tauriDir = makeTempWorkspace('tauri-tap');
    writeFileSync(join(tauriDir, 'bun.lock'), '', 'utf8');
    writeJson(join(tauriDir, 'package.json'), {
      scripts: { 'tauri:dev': 'tauri dev' },
      devDependencies: { '@tauri-apps/cli': '^2.0.0' },
    });
    writeJson(join(tauriDir, 'src-tauri', 'tauri.conf.json'), {
      build: { devUrl: 'http://localhost:1420' },
    });

    const { manager: pty } = createFakePtyHarness();
    const probedPorts: number[] = [];
    const events: DevServerAgentEvent[] = [];
    const devServer = new DevServerManager({
      pty,
      excludedPorts: [9222, 41234],
      batchMs: 0,
      probeReady: async (port) => {
        probedPorts.push(port);
        return true;
      },
      onEvent: (event) => events.push(event),
    });

    // Excluded Usagii CDP/engine ports are completely ignored.
    devServer.tapOutput({
      worktreePath: tauriDir,
      threadId: 'thread-1',
      text: 'DevTools listening on http://127.0.0.1:9222/json',
    });
    await Bun.sleep(10);
    expect(probedPorts).toEqual([]);
    expect(events).toHaveLength(0);

    // Tauri's internal :1420 renderer port binds to desktop-tauri with autoOpenPreview: false.
    devServer.tapOutput({
      worktreePath: tauriDir,
      threadId: 'thread-1',
      text: '\u001b[32m  ➜  Local:   \u001b[36mhttp://localhost:1420/\u001b[0m\n',
    });
    await Bun.sleep(10);
    expect(probedPorts).toEqual([1420]);
    const readyEvt = events.find((e) => e.kind === 'dev_server_ready');
    expect(readyEvt).toBeDefined();
    if (readyEvt?.kind === 'dev_server_ready') {
      expect(readyEvt.port).toBe(1420);
      expect(readyEvt.target.kind).toBe('desktop-tauri');
      expect(readyEvt.target.autoOpenPreview).toBe(false);
      expect(readyEvt.target.suppressedRendererPort).toBe(1420);
    }

    await devServer.dispose();
  });

  test('launches and cleanly stops a managed target PTY, resetting status to idle', async () => {
    const webDir = makeTempWorkspace('web-lifecycle');
    writeFileSync(join(webDir, 'bun.lock'), '', 'utf8');
    writeJson(join(webDir, 'package.json'), {
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^6.0.0' },
    });

    const { manager: pty, sessions } = createFakePtyHarness();
    const events: DevServerAgentEvent[] = [];
    const devServer = new DevServerManager({
      pty,
      batchMs: 0,
      probeReady: async () => true,
      onEvent: (event) => events.push(event),
    });

    const launched = await devServer.launch(webDir, 'web', 'thread-web', 'Ubuntu');
    expect(launched.status).toBe('starting');
    expect(launched.ptyId).toBeDefined();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.writes[0]).toContain('bun run dev');

    // Simulate Vite printing its local URL into the managed PTY.
    sessions[0]?.emitData('\u001b[32m  ➜  Local:   http://localhost:5173/\u001b[0m\n');
    await Bun.sleep(10);

    const runningList = devServer.list(webDir);
    expect(runningList[0]).toMatchObject({
      id: 'web',
      status: 'running',
      detectedPort: 5173,
      url: 'http://127.0.0.1:5173',
    });

    const stopped = await devServer.stop(webDir, 'web');
    expect(stopped.status).toBe('idle');
    expect(stopped.ptyId).toBeUndefined();
    expect(stopped.detectedPort).toBeUndefined();
    expect(sessions[0]?.killed).toBe(true);
    expect(sessions[0]?.closed).toBe(true);
    expect(events.some((e) => e.kind === 'dev_server_stopped' && e.status === 'idle')).toBe(true);

    await devServer.dispose();
  });

  test('a crash ends the shell, keeps the chat and says why', async () => {
    const dir = makeTempWorkspace('web-crash');
    writeJson(join(dir, 'package.json'), {
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^6.0.0' },
    });
    const { manager: pty, sessions } = createFakePtyHarness();
    const devServer = new DevServerManager({ pty, batchMs: 0, probeReady: async () => true });
    const before = Date.now();
    const launched = await devServer.launch(dir, 'web', 'thread-web');
    expect(launched.threadId).toBe('thread-web');
    expect(launched.startedAt).toBeGreaterThanOrEqual(before);

    sessions[0]?.emitData('\u001b[31mError: Port 5173 is already in use\u001b[0m\r\n');
    sessions[0]?.emitData('error: script "dev" exited with code 1\r\n');
    sessions[0]?.exit(1);
    await Bun.sleep(10);
    expect(devServer.list(dir)[0]).toMatchObject({
      status: 'error',
      threadId: 'thread-web',
      errorMessage: 'Error: Port 5173 is already in use',
    });
    // Keeps its place among the servers.
    expect(devServer.list(dir)[0]?.startedAt).toBe(launched.startedAt);

    // Starting again clears the error.
    expect((await devServer.launch(dir, 'web', 'thread-web')).errorMessage).toBeUndefined();
    await devServer.dispose();
  });

  const viteProject = (name: string): string => {
    const dir = makeTempWorkspace(name);
    writeJson(join(dir, 'package.json'), {
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^6.0.0' },
    });
    return dir;
  };

  test('two restarts at once leave one server', async () => {
    const dir = viteProject('web-restarts');
    const { manager: pty, sessions } = createFakePtyHarness();
    const devServer = new DevServerManager({ pty, batchMs: 0, probeReady: async () => true });
    await devServer.launch(dir, 'web');
    const restart = async () => {
      await devServer.stop(dir, 'web');
      return devServer.launch(dir, 'web');
    };
    // The third starts while the server is being stopped.
    const [a, b, c] = await Promise.all([restart(), restart(), devServer.launch(dir, 'web')]);
    expect(sessions.filter((session) => !session.killed)).toHaveLength(1);
    expect(new Set([a.ptyId, b.ptyId, c.ptyId, devServer.list(dir)[0]?.ptyId]).size).toBe(1);
    await devServer.stop(dir, 'web');
    expect(sessions.every((session) => session.killed)).toBe(true);
    await devServer.dispose();
  });

  test('a server started by hand after a crash is the one that stop ends', async () => {
    const dir = viteProject('web-by-hand');
    const { manager: pty, sessions } = createFakePtyHarness();
    const devServer = new DevServerManager({ pty, batchMs: 0, probeReady: async () => true });
    await devServer.launch(dir, 'web', 'thread-web');
    sessions[0]?.exit(1);
    await Bun.sleep(10);
    const own = pty.open({ worktreeRoot: dir, cols: 80, rows: 24 });
    sessions[1]?.emitData('Local: http://localhost:5173/\n');
    await Bun.sleep(10);
    expect(devServer.list(dir)[0]).toMatchObject({ status: 'running', ptyId: own.terminalId });
    await devServer.stop(dir, 'web');
    expect(sessions[1]?.killed).toBe(true);
    await devServer.dispose();
  });

  test('a server started by hand after a crash does not go to the chat of the crashed one', async () => {
    const dir = viteProject('web-by-hand-chat');
    const { manager: pty, sessions } = createFakePtyHarness();
    const events: DevServerAgentEvent[] = [];
    const devServer = new DevServerManager({
      pty,
      batchMs: 0,
      probeReady: async () => true,
      onEvent: (event) => events.push(event),
    });
    await devServer.launch(dir, 'web', 'thread-web');
    sessions[0]?.exit(1);
    await Bun.sleep(10);
    pty.open({ worktreeRoot: dir, cols: 80, rows: 24 });
    sessions[1]?.emitData('Local: http://localhost:5173/\n');
    await Bun.sleep(10);
    const ready = events.find((event) => event.kind === 'dev_server_ready');
    if (ready?.kind !== 'dev_server_ready') throw new Error('not ready');
    expect(ready.target.status).toBe('running');
    expect(ready.target.threadId).toBeUndefined();
    expect(ready.target.errorMessage).toBeUndefined();
    await devServer.dispose();
  });

  test('a server that leaves the manifest while it starts is still reported as running', async () => {
    const dir = viteProject('web-gone');
    const { manager: pty, sessions } = createFakePtyHarness();
    const events: DevServerAgentEvent[] = [];
    const probe = Promise.withResolvers<boolean>();
    const detector = new ProjectDetector();
    const devServer = new DevServerManager({
      pty,
      detector,
      batchMs: 0,
      probeReady: () => probe.promise,
      onEvent: (event) => events.push(event),
    });
    await devServer.launch(dir, 'web', 'thread-web');
    sessions[0]?.emitData('Local: http://localhost:5173/\n');
    detector.detect = () => [];
    probe.resolve(true);
    await Bun.sleep(10);
    const ready = events.find((event) => event.kind === 'dev_server_ready');
    if (ready?.kind !== 'dev_server_ready') throw new Error('not ready');
    expect(ready.target).toMatchObject({
      status: 'running',
      detectedPort: 5173,
      threadId: 'thread-web',
    });
    await devServer.dispose();
  });

  test('the typed line ends each kind of shell with the server', () => {
    expect(endWithCommand('bun dev', 'cmd')).toBe('bun dev && exit 0 || exit 1');
    expect(endWithCommand('bun dev', 'pwsh')).toBe('bun dev; if (!$?) { exit 1 }; exit 0');
    expect(endWithCommand('bun dev', 'wsl')).toBe('bun dev; exit $?');
    expect(endWithCommand('bun dev', 'fish')).toBe('bun dev; exit $status');
    expect(endWithCommand('bun dev;', 'wsl')).toBe('bun dev; exit $?');
    expect(endWithCommand('bun dev # port 3000', 'wsl')).toBe('bun dev; exit $?');
    expect(endWithCommand('bun dev; # web', 'pwsh')).toBe('bun dev; if (!$?) { exit 1 }; exit 0');
    expect(endWithCommand("run 'a # b'", 'wsl')).toBe("run 'a # b'; exit $?");
    expect(endWithCommand('open /#home', 'wsl')).toBe('open /#home; exit $?');
    expect(endWithCommand('serve public\\ #assets', 'wsl')).toBe('serve public\\ #assets; exit $?');
    expect(endWithCommand('serve a\\\\ # web', 'wsl')).toBe('serve a\\\\; exit $?');
    expect(endWithCommand('find . -exec x {} \\;', 'wsl')).toBe('find . -exec x {} \\;; exit $?');
    expect(endWithCommand('serve C:\\web\\ # web', 'pwsh')).toBe(
      'serve C:\\web\\; if (!$?) { exit 1 }; exit 0',
    );
    expect(endWithCommand('serve public` #assets', 'pwsh')).toBe(
      'serve public` #assets; if (!$?) { exit 1 }; exit 0',
    );
  });

  test('probeLoopbackReady retries with backoff and aborts cleanly on AbortSignal', async () => {
    let attempts = 0;
    const ready = await probeLoopbackReady(5173, undefined, {
      initialDelayMs: 5,
      maxWaitMs: 500,
      probeOnce: async () => {
        attempts += 1;
        return attempts >= 3;
      },
    });
    expect(ready).toBe(true);
    expect(attempts).toBe(3);

    const ac = new AbortController();
    ac.abort();
    const aborted = await probeLoopbackReady(5173, ac.signal, {
      probeOnce: async () => true,
    });
    expect(aborted).toBe(false);
  });

  test('resolves WSL distro paths via hostReadableRoot and forwards distro through handleCommand', async () => {
    expect(hostReadableRoot('/home/dev/repo', 'Ubuntu', 'win32')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
    );
    expect(hostReadableRoot('/home/dev/repo', 'Ubuntu', 'linux')).toBe('/home/dev/repo');
    expect(hostReadableRoot('C:\\repo', 'Ubuntu', 'win32')).toBe('C:\\repo');

    const mappedLocalDir = makeTempWorkspace('wsl-mapped');
    writeFileSync(join(mappedLocalDir, 'bun.lock'), '', 'utf8');
    writeJson(join(mappedLocalDir, 'package.json'), {
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^6.0.0' },
    });

    const resolvedCalls: Array<{ path: string; distro: string | undefined }> = [];
    const detector = new ProjectDetector({
      resolveRoot: (worktreePath, distro) => {
        resolvedCalls.push({ path: worktreePath, distro });
        return worktreePath === '/home/dev/repo' && distro === 'Ubuntu'
          ? mappedLocalDir
          : worktreePath;
      },
    });

    const openedInputs: Array<{ worktreeRoot?: string; distro?: string }> = [];
    const { manager: pty } = createFakePtyHarness();
    const origOpen = pty.open.bind(pty);
    pty.open = ((input: Parameters<typeof pty.open>[0]) => {
      openedInputs.push({ worktreeRoot: input.worktreeRoot, distro: input.distro });
      return origOpen(input);
    }) as typeof pty.open;

    const devServer = new DevServerManager({
      pty,
      detector,
      batchMs: 0,
      probeReady: async () => true,
    });

    const listReply = await devServer.handleCommand({
      v: 1,
      id: 'ds-list-wsl',
      type: 'devserver:list',
      payload: { worktreePath: '/home/dev/repo', distro: 'Ubuntu' },
    });
    expect(listReply.type).toBe('devserver:list.result');
    if (listReply.type === 'devserver:list.result') {
      expect(listReply.payload.targets).toHaveLength(1);
      expect(listReply.payload.targets[0]?.cwd).toBe('/home/dev/repo');
    }
    expect(resolvedCalls[0]).toEqual({ path: '/home/dev/repo', distro: 'Ubuntu' });

    const launchReply = await devServer.handleCommand({
      v: 1,
      id: 'ds-launch-wsl',
      type: 'devserver:launch',
      payload: { worktreePath: '/home/dev/repo', targetId: 'web', distro: 'Ubuntu' },
    });
    expect(launchReply.type).toBe('devserver:launch.result');
    expect(openedInputs).toEqual([{ worktreeRoot: '/home/dev/repo', distro: 'Ubuntu' }]);

    await devServer.dispose();
  });
});
