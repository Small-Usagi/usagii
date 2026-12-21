/**
 * @primitive MockPreviewServer
 * @invariants
 * - Lazily binds a single `Bun.serve` HTTP server strictly to `127.0.0.1:0` on first Tier 1 or Tier 2 mock.
 * - Rejects requests whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` (403) so a
 *   DNS-rebound hostname cannot read loopback mock files.
 * - Serves the `@tailwindcss/browser` (v4) runtime at `/__usagii/tw.js` from source embedded in the
 *   bundle via `with { type: 'text' }`, so compiled/installed sidecars never resolve `node_modules`;
 *   headers `Content-Type: application/javascript; charset=utf-8` and
 *   `Cache-Control: public, max-age=31536000, immutable`.
 * - Serves the sandboxed iframe shell at `/__usagii/frame` with
 *   `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'`
 *   and `Cache-Control: no-store`, without `X-Frame-Options` or `frame-ancestors`. The shell posts
 *   `{ type: 'usagii:mock-frame-ready' }` to `window.parent`, accepts one `usagii:mock-doc` message
 *   carrying `html`, and writes it with `document.open()/write()/close()`.
 * - Paths under `/__usagii/` are reserved and never resolve to mock files.
 * - Serves Tier 2 mocks only under `/w/<stable-worktree-id>/<relPath>`: each worktree root is registered
 *   in an id -> root map, so switching the active worktree never changes existing URLs, and an unknown
 *   id or a missing root returns 404 (never falling back to another worktree). Files must stay inside
 *   `<worktree>/.usagii/mocks/`: both the mock root's realpath and the file's realpath must lie inside
 *   the worktree's realpath; `..`, NUL bytes, encoded traversal, symlink escapes, and disallowed
 *   extensions are rejected.
 * - Attaches strict `Content-Security-Policy` headers restricting external egress for subresources,
 *   fetches, and form submissions (`form-action 'self'`) while allowing `'self'` and inline scripts/styles
 *   on served mock pages. CSP does not govern script-driven top-level navigation; the native Browser
 *   Preview navigation predicate (`src-tauri/src/preview.rs`) restricts that separately.
 * - Injects a lightweight `EventSource('/w/<worktree-id>/events')` live-reload snippet before `</body>`
 *   on HTML responses and watches each registered `<worktree>/.usagii/mocks/` independently so
 *   `apply_patch` edits reload only that worktree's preview subscribers.
 * @consumers `DurableChatService`, `EnginePipeServer`, `main.ts`, `packages/engine/test/mock-preview-server.test.ts`
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch,
} from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import tailwindBrowserSource from '@tailwindcss/browser' with { type: 'text' };

export const MOCK_PREVIEW_TAILWIND_PATH = '/__usagii/tw.js' as const;
export const MOCK_PREVIEW_FRAME_PATH = '/__usagii/frame' as const;
export const MOCK_PREVIEW_EVENTS_PATH = '/events' as const;
export const MOCK_PREVIEW_WORKTREE_PREFIX = '/w/' as const;
export const MOCK_PREVIEW_RELATIVE_DIR = '.usagii/mocks' as const;

export const TIER2_MOCK_CSP_HEADER =
  "default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'self';" as const;

export const MOCK_PREVIEW_FRAME_CSP_HEADER =
  "default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'" as const;

export const MOCK_PREVIEW_FRAME_SHELL_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>Usagii Mock Preview</title>
</head>
<body>
<script>
(() => {
  try {
    window.parent.postMessage({ type: 'usagii:mock-frame-ready' }, '*');
  } catch {}
  const onMessage = (event) => {
    const data = event.data;
    if (!data || data.type !== 'usagii:mock-doc' || typeof data.html !== 'string') return;
    window.removeEventListener('message', onMessage);
    document.open();
    document.write(data.html);
    document.close();
  };
  window.addEventListener('message', onMessage);
})();
</script>
</body>
</html>
` as const;

const ALLOWED_MOCK_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

function serializeJsStringForHtmlScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function buildLiveReloadSnippet(eventsPath: string): string {
  return `<script data-usagii-live-reload="true">(()=>{try{const es=new EventSource(${serializeJsStringForHtmlScript(eventsPath)});es.addEventListener("reload",()=>{window.location.reload();});}catch{}})();</script>`;
}

export interface MockPreviewServerOptions {
  /** Initial workspace/worktree root containing `.usagii/mocks/`. */
  readonly worktreeRoot?: string;
  /** Optional preloaded Tailwind v4 browser runtime source (defaults to the embedded `@tailwindcss/browser`). */
  readonly tailwindScriptSource?: string;
  /** Debounce window (ms) for filesystem watcher reload broadcasts. */
  readonly watchDebounceMs?: number;
  /** Optional callback invoked once the loopback server binds its port. */
  readonly onReady?: (baseUrl: string) => void;
}

/** Derives the stable URL worktree id for a worktree root (normalized path, lowercased on Windows). */
export function getMockPreviewWorktreeId(worktreeRoot: string): string {
  const resolved = resolve(worktreeRoot);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

/** Returns the vendored offline `@tailwindcss/browser` v4 runtime embedded in the engine bundle. */
export function loadVendoredTailwindBrowserSource(): string {
  return tailwindBrowserSource;
}

/** Injects the lightweight SSE live-reload script before `</body>` (or appends it if absent). */
export function injectMockLiveReload(
  html: string,
  eventsPath: string = MOCK_PREVIEW_EVENTS_PATH,
): string {
  const snippet = buildLiveReloadSnippet(eventsPath);
  const closeBodyIdx = html.lastIndexOf('</body>');
  if (closeBodyIdx !== -1) {
    return `${html.slice(0, closeBodyIdx)}${snippet}${html.slice(closeBodyIdx)}`;
  }
  const closeBodyUpperIdx = html.toLowerCase().lastIndexOf('</body>');
  if (closeBodyUpperIdx !== -1) {
    return `${html.slice(0, closeBodyUpperIdx)}${snippet}${html.slice(closeBodyUpperIdx)}`;
  }
  return `${html}${snippet}`;
}

function isPathInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !rel.startsWith('../') &&
    !isAbsolute(rel)
  );
}

/** Returns the canonical `.usagii/mocks` directory only when its realpath lies inside the worktree realpath. */
function resolveContainedMocksRoot(worktreeRoot: string): string | null {
  if (!worktreeRoot) return null;
  let canonicalWorktree: string;
  try {
    canonicalWorktree = realpathSync(worktreeRoot);
  } catch {
    return null;
  }
  const mocksRoot = resolve(worktreeRoot, '.usagii', 'mocks');
  if (!existsSync(mocksRoot)) return null;
  let canonicalMocksRoot: string;
  try {
    canonicalMocksRoot = realpathSync(mocksRoot);
  } catch {
    return null;
  }
  return isPathInside(canonicalWorktree, canonicalMocksRoot) ? canonicalMocksRoot : null;
}

/**
 * Validates and resolves a requested relative path strictly inside `<worktreeRoot>/.usagii/mocks/`.
 * Returns `null` on traversal, NUL bytes, redirected mock roots, symlink escapes, missing files, or
 * disallowed extensions.
 */
export function resolveContainedMockFile(
  worktreeRoot: string,
  rawSubPath: string,
): { readonly fullPath: string; readonly mimeType: string; readonly isHtml: boolean } | null {
  if (!worktreeRoot || !rawSubPath) return null;
  if (rawSubPath.includes('\0') || rawSubPath.includes('\\')) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSubPath);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('\\') || decoded.startsWith('/')) {
    return null;
  }
  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }

  const ext = extname(decoded).toLowerCase();
  const mimeType = ALLOWED_MOCK_MIME_TYPES[ext];
  if (!mimeType) return null;

  const canonicalRoot = resolveContainedMocksRoot(worktreeRoot);
  if (!canonicalRoot) return null;

  const candidate = resolve(canonicalRoot, ...segments);
  if (!isPathInside(canonicalRoot, candidate)) return null;

  if (!existsSync(candidate)) return null;
  let canonicalTarget: string;
  try {
    canonicalTarget = realpathSync(candidate);
  } catch {
    return null;
  }
  if (!isPathInside(canonicalRoot, canonicalTarget)) return null;

  try {
    const stat = statSync(canonicalTarget);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  return {
    fullPath: canonicalTarget,
    mimeType,
    isHtml: ext === '.html' || ext === '.htm',
  };
}

/**
 * Extracts a normalized `.usagii/mocks/<subpath>` slug when a file path points to an HTML mock
 * inside `.usagii/mocks/`. Returns `null` for non-mock files or unsafe paths.
 */
export function extractTier2MockSubPath(filePath: string, worktreeRoot?: string): string | null {
  if (!filePath || filePath.includes('\0')) return null;
  const normalized = filePath.replace(/\\/g, '/').trim();
  const marker = '.usagii/mocks/';
  let rel: string | null = null;

  if (normalized.startsWith(marker)) {
    rel = normalized.slice(marker.length);
  } else if (normalized.startsWith(`./${marker}`)) {
    rel = normalized.slice(marker.length + 2);
  } else if (worktreeRoot && isAbsolute(filePath)) {
    const mocksRoot = resolve(worktreeRoot, '.usagii', 'mocks');
    const resolvedFile = resolve(filePath);
    const fromRoot = relative(mocksRoot, resolvedFile);
    if (fromRoot && !fromRoot.startsWith('..') && !isAbsolute(fromRoot)) {
      rel = fromRoot.split(sep).join('/');
    }
  } else {
    const idx = normalized.indexOf(`/${marker}`);
    if (idx !== -1) {
      rel = normalized.slice(idx + marker.length + 1);
    }
  }

  if (!rel) return null;
  const segments = rel.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  const ext = extname(rel).toLowerCase();
  if (ext !== '.html' && ext !== '.htm') return null;
  return rel;
}

interface SseClient {
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
}

interface WorktreeWatch {
  readonly watcher: FSWatcher;
  reloadTimer: ReturnType<typeof setTimeout> | null;
}

const textEncoder = new TextEncoder();

/**
 * Lazy loopback HTTP server (`127.0.0.1:0`) serving the embedded offline Tailwind v4 runtime
 * (`/__usagii/tw.js`), the sandboxed frame shell (`/__usagii/frame`), worktree-scoped Tier 2 mocks
 * (`/w/<worktree-id>/<slug>`), and per-worktree SSE live-reload (`/w/<worktree-id>/events`).
 */
export class MockPreviewServer {
  private server: ReturnType<typeof Bun.serve> | null = null;
  private baseUrl: string | null = null;
  private worktreeRoot: string | null;
  private readonly worktreeRootsById = new Map<string, string>();
  private readonly sseClientsByWorktree = new Map<string, Set<SseClient>>();
  private readonly watchersByWorktree = new Map<string, WorktreeWatch>();
  private readonly tailwindScriptOverride?: string;
  private readonly watchDebounceMs: number;
  private readonly onReady?: (baseUrl: string) => void;

  constructor(options: MockPreviewServerOptions = {}) {
    this.worktreeRoot = options.worktreeRoot ? resolve(options.worktreeRoot) : null;
    if (this.worktreeRoot) {
      this.registerWorktree(this.worktreeRoot);
    }
    this.tailwindScriptOverride = options.tailwindScriptSource;
    this.watchDebounceMs = options.watchDebounceMs ?? 60;
    this.onReady = options.onReady;
  }

  /** Returns the active loopback base URL if already started, otherwise `null`. */
  getBaseUrl(): string | null {
    return this.baseUrl;
  }

  /** Updates the default worktree root (keeps previously registered worktree URLs intact). */
  setWorktreeRoot(worktreeRoot: string): void {
    const resolved = resolve(worktreeRoot);
    if (this.worktreeRoot === resolved) return;
    this.worktreeRoot = resolved;
    const id = this.registerWorktree(resolved);
    if (this.server) {
      this.ensureWatcher(id, resolved);
    }
  }

  /** Lazily starts the loopback HTTP server on `127.0.0.1:0` and returns its base URL. */
  ensureStarted(worktreeRoot?: string): string {
    if (worktreeRoot) {
      this.setWorktreeRoot(worktreeRoot);
    }
    if (this.baseUrl) {
      this.ensureWatchersForRegisteredWorktrees();
      return this.baseUrl;
    }

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => this.handleRequest(request),
    });

    this.server = server;
    this.baseUrl = `http://127.0.0.1:${server.port}`;
    this.ensureWatchersForRegisteredWorktrees();
    this.onReady?.(this.baseUrl);
    return this.baseUrl;
  }

  /** Builds the worktree-scoped loopback URL for a Tier 2 mock sub-path (lazily starting the server). */
  getMockUrl(subPath: string, worktreeRoot?: string): string {
    const root = worktreeRoot ? resolve(worktreeRoot) : this.worktreeRoot;
    if (!root) {
      throw new Error('MockPreviewServer.getMockUrl requires a worktree root');
    }
    const base = this.ensureStarted(root);
    const id = this.registerWorktree(root);
    if (this.server) {
      this.ensureWatcher(id, root);
    }
    const encoded = subPath
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${base}${MOCK_PREVIEW_WORKTREE_PREFIX}${id}/${encoded}`;
  }

  /** Builds the per-worktree SSE live-reload URL (lazily starting the server). */
  getEventsUrl(worktreeRoot?: string): string {
    const root = worktreeRoot ? resolve(worktreeRoot) : this.worktreeRoot;
    if (!root) {
      throw new Error('MockPreviewServer.getEventsUrl requires a worktree root');
    }
    const base = this.ensureStarted(root);
    const id = this.registerWorktree(root);
    if (this.server) {
      this.ensureWatcher(id, root);
    }
    return `${base}${MOCK_PREVIEW_WORKTREE_PREFIX}${id}${MOCK_PREVIEW_EVENTS_PATH}`;
  }

  /**
   * Broadcasts an SSE `reload` event. With `worktreeRoot`, only that worktree's subscribers are
   * notified; without it, every connected worktree subscriber is notified.
   */
  notifyReload(reason = 'change', worktreeRoot?: string): void {
    if (worktreeRoot !== undefined) {
      this.notifyWorktreeReload(getMockPreviewWorktreeId(worktreeRoot), reason);
      return;
    }
    for (const id of Array.from(this.sseClientsByWorktree.keys())) {
      this.notifyWorktreeReload(id, reason);
    }
  }

  /** Stops the HTTP server, closes all directory watchers, and disconnects SSE clients. */
  async close(): Promise<void> {
    this.closeWatchers();
    for (const clients of this.sseClientsByWorktree.values()) {
      for (const client of Array.from(clients)) {
        try {
          client.controller.close();
        } catch {
          // Ignore already-closed stream.
        }
      }
    }
    this.sseClientsByWorktree.clear();
    if (this.server) {
      await this.server.stop(true);
      this.server = null;
    }
    this.baseUrl = null;
  }

  private registerWorktree(worktreeRoot: string): string {
    const resolved = resolve(worktreeRoot);
    const id = getMockPreviewWorktreeId(resolved);
    this.worktreeRootsById.set(id, resolved);
    return id;
  }

  private notifyWorktreeReload(id: string, reason: string): void {
    const clients = this.sseClientsByWorktree.get(id);
    if (!clients || clients.size === 0) return;
    const payload = textEncoder.encode(
      `event: reload\ndata: ${JSON.stringify({ reason, ts: Date.now() })}\n\n`,
    );
    for (const client of Array.from(clients)) {
      try {
        client.controller.enqueue(payload);
      } catch {
        clients.delete(client);
      }
    }
  }

  private isAllowedHostHeader(request: Request): boolean {
    const host = request.headers.get('host')?.trim().toLowerCase();
    const port = this.server?.port;
    if (!host || port === undefined) return false;
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }

  private handleRequest(request: Request): Response {
    if (!this.isAllowedHostHeader(request)) {
      return new Response('Forbidden Host', { status: 403 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === MOCK_PREVIEW_TAILWIND_PATH) {
      const source = this.tailwindScriptOverride ?? loadVendoredTailwindBrowserSource();
      return new Response(request.method === 'HEAD' ? null : source, {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (pathname === MOCK_PREVIEW_FRAME_PATH) {
      return new Response(request.method === 'HEAD' ? null : MOCK_PREVIEW_FRAME_SHELL_HTML, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': MOCK_PREVIEW_FRAME_CSP_HEADER,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (pathname.startsWith('/__usagii/')) {
      return new Response('Not Found', { status: 404 });
    }

    if (pathname.startsWith(MOCK_PREVIEW_WORKTREE_PREFIX)) {
      return this.handleWorktreeRequest(request, pathname);
    }

    return new Response('Not Found', { status: 404 });
  }

  private handleWorktreeRequest(request: Request, pathname: string): Response {
    const rest = pathname.slice(MOCK_PREVIEW_WORKTREE_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      return new Response('Not Found', { status: 404 });
    }
    const id = rest.slice(0, slash);
    const subPath = rest.slice(slash + 1);
    const worktreeRoot = this.worktreeRootsById.get(id);
    if (!worktreeRoot || !existsSync(worktreeRoot)) {
      return new Response('Not Found', { status: 404 });
    }

    if (subPath === MOCK_PREVIEW_EVENTS_PATH.slice(1)) {
      return this.handleSseRequest(request, id);
    }

    // Reject raw traversal before URL normalization can hide it.
    if (
      subPath.includes('..') ||
      subPath.includes('%2e') ||
      subPath.includes('%2E') ||
      subPath.includes('%5c') ||
      subPath.includes('%5C') ||
      subPath.includes('%00')
    ) {
      return new Response('Forbidden', { status: 403 });
    }
    const resolved = resolveContainedMockFile(worktreeRoot, subPath);
    if (!resolved) {
      return new Response('Not Found', { status: 404 });
    }

    const headers: Record<string, string> = {
      'Content-Type': resolved.mimeType,
      'Content-Security-Policy': TIER2_MOCK_CSP_HEADER,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };

    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    if (resolved.isHtml) {
      const html = readFileSync(resolved.fullPath, 'utf8');
      return new Response(
        injectMockLiveReload(
          html,
          `${MOCK_PREVIEW_WORKTREE_PREFIX}${id}${MOCK_PREVIEW_EVENTS_PATH}`,
        ),
        { status: 200, headers },
      );
    }

    const body = readFileSync(resolved.fullPath);
    return new Response(body, { status: 200, headers });
  }

  private handleSseRequest(request: Request, worktreeId: string): Response {
    let client: SseClient | null = null;
    let clients = this.sseClientsByWorktree.get(worktreeId);
    if (!clients) {
      clients = new Set<SseClient>();
      this.sseClientsByWorktree.set(worktreeId, clients);
    }
    const group = clients;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        client = { controller };
        group.add(client);
        controller.enqueue(textEncoder.encode(': connected\n\n'));
      },
      cancel: () => {
        if (client) {
          group.delete(client);
          client = null;
        }
      },
    });

    request.signal.addEventListener(
      'abort',
      () => {
        if (client) {
          group.delete(client);
          try {
            client.controller.close();
          } catch {
            // Ignore closed stream.
          }
          client = null;
        }
      },
      { once: true },
    );

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  private ensureWatchersForRegisteredWorktrees(): void {
    for (const [id, root] of this.worktreeRootsById) {
      this.ensureWatcher(id, root);
    }
  }

  private ensureWatcher(id: string, worktreeRoot: string): void {
    if (this.watchersByWorktree.has(id)) return;
    if (!existsSync(worktreeRoot)) return;
    const mocksDir = join(worktreeRoot, '.usagii', 'mocks');
    if (!existsSync(mocksDir)) {
      const usagiiDir = join(worktreeRoot, '.usagii');
      if (existsSync(usagiiDir)) {
        try {
          const canonicalWorktree = realpathSync(worktreeRoot);
          const canonicalUsagii = realpathSync(usagiiDir);
          if (!isPathInside(canonicalWorktree, canonicalUsagii)) return;
        } catch {
          return;
        }
      }
      try {
        mkdirSync(mocksDir, { recursive: true });
      } catch {
        return;
      }
    }
    if (!resolveContainedMocksRoot(worktreeRoot)) return;
    try {
      const watcher = watch(mocksDir, { recursive: true }, () => {
        this.scheduleReload(id);
      });
      this.watchersByWorktree.set(id, { watcher, reloadTimer: null });
    } catch {
      // Ignore watcher setup failures.
    }
  }

  private scheduleReload(id: string): void {
    const entry = this.watchersByWorktree.get(id);
    if (!entry) return;
    if (entry.reloadTimer) clearTimeout(entry.reloadTimer);
    entry.reloadTimer = setTimeout(() => {
      entry.reloadTimer = null;
      this.notifyWorktreeReload(id, 'fs');
    }, this.watchDebounceMs);
  }

  private closeWatchers(): void {
    for (const entry of this.watchersByWorktree.values()) {
      if (entry.reloadTimer) {
        clearTimeout(entry.reloadTimer);
        entry.reloadTimer = null;
      }
      try {
        entry.watcher.close();
      } catch {
        // Ignore close errors.
      }
    }
    this.watchersByWorktree.clear();
  }
}
