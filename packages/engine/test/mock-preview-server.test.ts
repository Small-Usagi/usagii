import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractTier2MockSubPath,
  getMockPreviewWorktreeId,
  injectMockLiveReload,
  loadVendoredTailwindBrowserSource,
  MOCK_PREVIEW_FRAME_CSP_HEADER,
  MOCK_PREVIEW_FRAME_PATH,
  MOCK_PREVIEW_TAILWIND_PATH,
  MockPreviewServer,
  resolveContainedMockFile,
  TIER2_MOCK_CSP_HEADER,
} from '../src/mocks/mock-preview-server';

const tempDirs: string[] = [];
const activeServers: MockPreviewServer[] = [];

function createTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-mock-srv-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, '.usagii', 'mocks'), { recursive: true });
  return dir;
}

function createDirLink(target: string, linkPath: string): boolean {
  try {
    symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

function rawGetWithHost(
  port: number,
  path: string,
  hostHeader: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers: { Host: hostHeader },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await srv.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('MockPreviewServer (loopback Tailwind v4 + Tier 2 page hosting)', () => {
  test('serves the embedded @tailwindcss/browser runtime through the default loader path (no override)', async () => {
    const root = createTempWorkspace();
    const readyUrls: string[] = [];
    const server = new MockPreviewServer({
      worktreeRoot: root,
      onReady: (url) => readyUrls.push(url),
    });
    activeServers.push(server);

    expect(server.getBaseUrl()).toBeNull();
    const baseUrl = server.ensureStarted();
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(readyUrls).toEqual([baseUrl]);

    // No tailwindScriptSource: exercises the built-in loader that compiled sidecars rely on.
    const res = await fetch(`${baseUrl}${MOCK_PREVIEW_TAILWIND_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const body = await res.text();
    expect(body.length).toBeGreaterThan(100000);
    expect(body).toBe(loadVendoredTailwindBrowserSource());
  });

  test('serves contained .usagii/mocks/*.html under the worktree id with strict CSP headers and per-worktree live-reload', async () => {
    const root = createTempWorkspace();
    writeFileSync(
      join(root, '.usagii', 'mocks', 'landing-page.html'),
      '<!doctype html><html><head><title>Landing</title></head><body><h1>Hello Mock</h1></body></html>',
      'utf8',
    );

    const server = new MockPreviewServer({
      worktreeRoot: root,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const id = getMockPreviewWorktreeId(root);
    const url = server.getMockUrl('landing-page.html');
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/w/${id}/landing-page\\.html$`));

    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(TIER2_MOCK_CSP_HEADER);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(TIER2_MOCK_CSP_HEADER).toContain("form-action 'self'");

    const html = await res.text();
    expect(html).toContain('<h1>Hello Mock</h1>');
    expect(html).toContain(`EventSource("/w/${id}/events")`);
    expect(html.indexOf(`EventSource("/w/${id}/events")`)).toBeLessThan(
      html.lastIndexOf('</body>'),
    );
  });

  test('rejects path traversal, encoded traversal, NUL bytes, disallowed extensions, and symlink escapes', async () => {
    const root = createTempWorkspace();
    const outsideSecret = join(root, 'secret.html');
    writeFileSync(outsideSecret, '<h1>TOP SECRET</h1>', 'utf8');
    writeFileSync(join(root, '.usagii', 'mocks', 'notes.env'), 'SECRET=1', 'utf8');

    // Attempt symlink escape if OS permissions allow creating symlinks.
    const symlinkTarget = join(root, '.usagii', 'mocks', 'escape.html');
    let symlinkCreated = false;
    try {
      symlinkSync(outsideSecret, symlinkTarget);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    expect(resolveContainedMockFile(root, '../secret.html')).toBeNull();
    expect(resolveContainedMockFile(root, '%2e%2e/secret.html')).toBeNull();
    expect(resolveContainedMockFile(root, 'landing.html\0.png')).toBeNull();
    expect(resolveContainedMockFile(root, 'notes.env')).toBeNull();
    if (symlinkCreated) {
      expect(resolveContainedMockFile(root, 'escape.html')).toBeNull();
    }

    const server = new MockPreviewServer({
      worktreeRoot: root,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const baseUrl = server.ensureStarted();
    const id = getMockPreviewWorktreeId(root);

    const encodedTraversal = await fetch(`${baseUrl}/w/${id}/%2e%2e/secret.html`);
    expect([403, 404]).toContain(encodedTraversal.status);
    expect(await encodedTraversal.text()).not.toContain('TOP SECRET');

    const nestedEncodedTraversal = await fetch(
      `${baseUrl}/w/${id}/sub/%2e%2e%2f%2e%2e%2fsecret.html`,
    );
    expect(nestedEncodedTraversal.status).toBe(403);

    const disallowedExt = await fetch(`${baseUrl}/w/${id}/notes.env`);
    expect(disallowedExt.status).toBe(404);

    const legacyRoute = await fetch(`${baseUrl}/mocks/notes.env`);
    expect(legacyRoute.status).toBe(404);

    if (symlinkCreated) {
      const symlinkRes = await fetch(`${baseUrl}/w/${id}/escape.html`);
      expect(symlinkRes.status).toBe(404);
    }
  });

  test('rejects a mock root redirected outside the worktree via a symlink/junction', async () => {
    const root = createTempWorkspace();
    const outside = mkdtempSync(join(tmpdir(), 'usagii-mock-outside-'));
    tempDirs.push(outside);
    mkdirSync(join(outside, '.usagii', 'mocks'), { recursive: true });
    writeFileSync(join(outside, '.usagii', 'mocks', 'evil.html'), '<h1>OUTSIDE</h1>', 'utf8');
    rmSync(join(root, '.usagii'), { recursive: true, force: true });
    const linkedAncestor = createDirLink(join(outside, '.usagii'), join(root, '.usagii'));
    expect(linkedAncestor).toBe(true);

    expect(resolveContainedMockFile(root, 'evil.html')).toBeNull();

    const server = new MockPreviewServer({ worktreeRoot: root });
    activeServers.push(server);
    const url = server.getMockUrl('evil.html', root);
    const res = await fetch(url);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('OUTSIDE');

    const secondRoot = createTempWorkspace();
    const secondOutside = mkdtempSync(join(tmpdir(), 'usagii-mock-outside2-'));
    tempDirs.push(secondOutside);
    mkdirSync(join(secondOutside, 'mocks'), { recursive: true });
    writeFileSync(join(secondOutside, 'mocks', 'evil2.html'), '<h1>OUTSIDE2</h1>', 'utf8');
    rmSync(join(secondRoot, '.usagii', 'mocks'), { recursive: true, force: true });
    const linkedRoot = createDirLink(
      join(secondOutside, 'mocks'),
      join(secondRoot, '.usagii', 'mocks'),
    );
    expect(linkedRoot).toBe(true);

    expect(resolveContainedMockFile(secondRoot, 'evil2.html')).toBeNull();
    const url2 = server.getMockUrl('evil2.html', secondRoot);
    const res2 = await fetch(url2);
    expect(res2.status).toBe(404);
    expect(await res2.text()).not.toContain('OUTSIDE2');
  });

  test('binds preview URLs to their originating worktree and never falls back to another root', async () => {
    const rootA = createTempWorkspace();
    const rootB = createTempWorkspace();
    writeFileSync(join(rootA, '.usagii', 'mocks', 'shared.html'), '<h1>Worktree A</h1>', 'utf8');
    writeFileSync(join(rootB, '.usagii', 'mocks', 'shared.html'), '<h1>Worktree B</h1>', 'utf8');

    const server = new MockPreviewServer({
      worktreeRoot: rootA,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const idA = getMockPreviewWorktreeId(rootA);
    const idB = getMockPreviewWorktreeId(rootB);
    const urlA = server.getMockUrl('shared.html', rootA);
    const urlB = server.getMockUrl('shared.html', rootB);
    expect(urlA).toContain(`/w/${idA}/shared.html`);
    expect(urlB).toContain(`/w/${idB}/shared.html`);
    expect(urlA).not.toBe(urlB);

    // Switching to worktree B must not change where A's existing receipt resolves.
    const resA = await fetch(urlA);
    expect(resA.status).toBe(200);
    const bodyA = await resA.text();
    expect(bodyA).toContain('Worktree A');
    expect(bodyA).not.toContain('Worktree B');

    const resB = await fetch(urlB);
    expect(resB.status).toBe(200);
    expect(await resB.text()).toContain('Worktree B');

    const baseUrl = server.ensureStarted();
    const unknown = await fetch(`${baseUrl}/w/unknown-worktree/shared.html`);
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).not.toContain('Worktree');
  });

  test('returns 404 for a worktree URL once its root is gone', async () => {
    const rootA = createTempWorkspace();
    const rootB = createTempWorkspace();
    writeFileSync(join(rootA, '.usagii', 'mocks', 'same.html'), '<h1>Gone Root A</h1>', 'utf8');
    writeFileSync(join(rootB, '.usagii', 'mocks', 'same.html'), '<h1>Alive Root B</h1>', 'utf8');
    const server = new MockPreviewServer({ worktreeRoot: rootA });
    activeServers.push(server);
    const urlA = server.getMockUrl('same.html', rootA);
    server.getMockUrl('same.html', rootB);

    rmSync(rootA, { recursive: true, force: true });
    const res = await fetch(urlA);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Alive Root B');
  });

  test('rejects DNS-rebinding Host headers and accepts only loopback host:port', async () => {
    const root = createTempWorkspace();
    const server = new MockPreviewServer({
      worktreeRoot: root,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const baseUrl = server.ensureStarted();
    const port = Number(new URL(baseUrl).port);

    const foreignHost = await rawGetWithHost(port, MOCK_PREVIEW_TAILWIND_PATH, 'evil.example');
    expect(foreignHost.status).toBe(403);

    const foreignHostWithPort = await rawGetWithHost(
      port,
      MOCK_PREVIEW_TAILWIND_PATH,
      `evil.example:${port}`,
    );
    expect(foreignHostWithPort.status).toBe(403);

    const bareLocalhost = await rawGetWithHost(port, MOCK_PREVIEW_TAILWIND_PATH, 'localhost');
    expect(bareLocalhost.status).toBe(403);

    const ipHost = await rawGetWithHost(port, MOCK_PREVIEW_TAILWIND_PATH, `127.0.0.1:${port}`);
    expect(ipHost.status).toBe(200);

    const localhostHost = await rawGetWithHost(
      port,
      MOCK_PREVIEW_TAILWIND_PATH,
      `localhost:${port}`,
    );
    expect(localhostHost.status).toBe(200);
  });

  test('serves the /__usagii/frame shell with its isolated CSP and no framing restrictions', async () => {
    const root = createTempWorkspace();
    const server = new MockPreviewServer({
      worktreeRoot: root,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const baseUrl = server.ensureStarted();

    const res = await fetch(`${baseUrl}${MOCK_PREVIEW_FRAME_PATH}?r=4`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(MOCK_PREVIEW_FRAME_CSP_HEADER);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(MOCK_PREVIEW_FRAME_CSP_HEADER).not.toContain('frame-ancestors');

    const html = await res.text();
    expect(html).toContain("window.parent.postMessage({ type: 'usagii:mock-frame-ready' }, '*')");
    expect(html).toContain("data.type !== 'usagii:mock-doc'");
    expect(html).toContain('document.open()');
    expect(html).toContain('document.write(data.html)');
    expect(html).toContain('document.close()');

    const head = await fetch(`${baseUrl}${MOCK_PREVIEW_FRAME_PATH}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-security-policy')).toBe(MOCK_PREVIEW_FRAME_CSP_HEADER);

    const reserved = await fetch(`${baseUrl}/__usagii/anything-else`);
    expect(reserved.status).toBe(404);
  });

  test('streams SSE reload events per worktree when notifyReload fires', async () => {
    const rootA = createTempWorkspace();
    const rootB = createTempWorkspace();
    const server = new MockPreviewServer({
      worktreeRoot: rootA,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const idA = getMockPreviewWorktreeId(rootA);
    const urlA = server.getEventsUrl(rootA);
    const urlB = server.getEventsUrl(rootB);
    expect(urlA).toContain(`/w/${idA}/events`);
    expect(urlB).not.toBe(urlA);

    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const resA = await fetch(urlA, { signal: controllerA.signal });
    const resB = await fetch(urlB, { signal: controllerB.signal });
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(resA.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');

    const readerA = resA.body?.getReader();
    const readerB = resB.body?.getReader();
    expect(readerA).toBeDefined();
    expect(readerB).toBeDefined();
    if (!readerA || !readerB) return;
    const decoder = new TextDecoder();

    // First chunk on each stream is the `: connected` comment.
    expect(decoder.decode((await readerA.read()).value)).toContain(': connected');
    expect(decoder.decode((await readerB.read()).value)).toContain(': connected');

    server.notifyReload('a-change.html', rootA);
    const eventA = decoder.decode((await readerA.read()).value);
    expect(eventA).toContain('event: reload');
    expect(eventA).toContain('a-change.html');

    server.notifyReload('b-change.html', rootB);
    const eventB = decoder.decode((await readerB.read()).value);
    expect(eventB).toContain('event: reload');
    expect(eventB).toContain('b-change.html');
    expect(eventB).not.toContain('a-change.html');

    controllerA.abort();
    controllerB.abort();
  });

  test('extractTier2MockSubPath and injectMockLiveReload normalize paths safely', () => {
    expect(extractTier2MockSubPath('.usagii/mocks/dashboard.html')).toBe('dashboard.html');
    expect(extractTier2MockSubPath('./.usagii/mocks/sub/app.html')).toBe('sub/app.html');
    expect(extractTier2MockSubPath('.usagii/mocks/../evil.html')).toBeNull();
    expect(extractTier2MockSubPath('src/index.ts')).toBeNull();

    const injected = injectMockLiveReload('<div>no body tag</div>');
    expect(injected).toContain('EventSource("/events")');

    const malicious = injectMockLiveReload(
      '<body><p>ok</p></body>',
      '/events</script><script>alert(1)</script><!--',
    );
    expect(malicious).not.toContain('</script><script>');
    expect(malicious).not.toContain('<!--');
    expect(malicious).toContain('\\u003c/script\\u003e\\u003cscript\\u003e');
  });
});
