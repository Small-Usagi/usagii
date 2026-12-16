import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractTier2MockSubPath,
  injectMockLiveReload,
  MOCK_PREVIEW_EVENTS_PATH,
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

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await srv.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('MockPreviewServer (loopback Tailwind v4 + Tier 2 page hosting)', () => {
  test('binds lazily to 127.0.0.1:0 and serves vendored offline @tailwindcss/browser with immutable caching', async () => {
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

    const res = await fetch(`${baseUrl}${MOCK_PREVIEW_TAILWIND_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const body = await res.text();
    expect(body.length).toBeGreaterThan(1000);
  });

  test('serves contained .usagii/mocks/*.html with strict CSP headers and injected EventSource live-reload', async () => {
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
    const url = server.getMockUrl('landing-page.html');
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mocks\/landing-page\.html$/);

    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(TIER2_MOCK_CSP_HEADER);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const html = await res.text();
    expect(html).toContain('<h1>Hello Mock</h1>');
    expect(html).toContain('EventSource("/events")');
    expect(html.indexOf('EventSource("/events")')).toBeLessThan(html.lastIndexOf('</body>'));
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

    const encodedTraversal = await fetch(`${baseUrl}/mocks/%2e%2e/secret.html`);
    expect([403, 404]).toContain(encodedTraversal.status);
    expect(await encodedTraversal.text()).not.toContain('TOP SECRET');

    const nestedEncodedTraversal = await fetch(
      `${baseUrl}/mocks/sub/%2e%2e%2f%2e%2e%2fsecret.html`,
    );
    expect(nestedEncodedTraversal.status).toBe(403);

    const disallowedExt = await fetch(`${baseUrl}/mocks/notes.env`);
    expect(disallowedExt.status).toBe(404);

    if (symlinkCreated) {
      const symlinkRes = await fetch(`${baseUrl}/mocks/escape.html`);
      expect(symlinkRes.status).toBe(404);
    }
  });

  test('streams SSE reload events over /events when notifyReload fires', async () => {
    const root = createTempWorkspace();
    const server = new MockPreviewServer({
      worktreeRoot: root,
      tailwindScriptSource: '/* tw stub */',
    });
    activeServers.push(server);
    const baseUrl = server.ensureStarted();

    const controller = new AbortController();
    const res = await fetch(`${baseUrl}${MOCK_PREVIEW_EVENTS_PATH}`, {
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');

    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) return;
    const decoder = new TextDecoder();

    // First chunk is the `: connected` comment.
    const first = await reader.read();
    expect(decoder.decode(first.value)).toContain(': connected');

    server.notifyReload('landing-page.html');
    const second = await reader.read();
    const text = decoder.decode(second.value);
    expect(text).toContain('event: reload');
    expect(text).toContain('landing-page.html');

    controller.abort();
  });

  test('extractTier2MockSubPath and injectMockLiveReload normalize paths safely', () => {
    expect(extractTier2MockSubPath('.usagii/mocks/dashboard.html')).toBe('dashboard.html');
    expect(extractTier2MockSubPath('./.usagii/mocks/sub/app.html')).toBe('sub/app.html');
    expect(extractTier2MockSubPath('.usagii/mocks/../evil.html')).toBeNull();
    expect(extractTier2MockSubPath('src/index.ts')).toBeNull();

    const injected = injectMockLiveReload('<div>no body tag</div>');
    expect(injected).toContain('EventSource("/events")');
  });
});
