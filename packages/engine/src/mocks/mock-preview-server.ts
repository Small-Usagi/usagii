/**
 * @primitive MockPreviewServer
 * @invariants
 * - Lazily binds a single `Bun.serve` HTTP server strictly to `127.0.0.1:0` on first Tier 1 or Tier 2 mock.
 * - Serves the vendored offline `@tailwindcss/browser` (v4) runtime at `/__usagii/tw.js` with
 *   `Content-Type: application/javascript; charset=utf-8` and `Cache-Control: public, max-age=31536000, immutable`.
 * - Serves Tier 2 mock files under `/mocks/<relPath>` strictly contained within `<worktree>/.usagii/mocks/`:
 *   rejects `..`, NUL bytes, encoded traversal, symlink escapes outside the canonical mocks dir, and
 *   disallowed extensions.
 * - Attaches strict `Content-Security-Policy` headers blocking all external network egress while
 *   allowing `'self'` (`/events`, `/__usagii/tw.js`) and inline scripts/styles on served mock pages.
 * - Injects a lightweight `EventSource('/events')` live-reload snippet before `</body>` on HTML
 *   responses and watches `<worktree>/.usagii/mocks/` so `apply_patch` edits reload immediately.
 * @consumers `DurableChatService`, `EnginePipeServer`, `main.ts`, `packages/engine/test/mock-preview-server.test.ts`
 */

import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch,
} from 'node:fs';
import { createRequire } from 'node:module';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const MOCK_PREVIEW_TAILWIND_PATH = '/__usagii/tw.js' as const;
export const MOCK_PREVIEW_EVENTS_PATH = '/events' as const;
export const MOCK_PREVIEW_MOCKS_PREFIX = '/mocks/' as const;
export const MOCK_PREVIEW_RELATIVE_DIR = '.usagii/mocks' as const;

export const TIER2_MOCK_CSP_HEADER =
  "default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self';" as const;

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

const LIVE_RELOAD_SNIPPET =
  '<script data-usagii-live-reload="true">(()=>{try{const es=new EventSource("/events");es.addEventListener("reload",()=>{window.location.reload();});}catch{}})();</script>';

export interface MockPreviewServerOptions {
  /** Initial workspace/worktree root containing `.usagii/mocks/`. */
  readonly worktreeRoot?: string;
  /** Optional preloaded Tailwind v4 browser runtime source (defaults to vendored `@tailwindcss/browser`). */
  readonly tailwindScriptSource?: string;
  /** Debounce window (ms) for filesystem watcher reload broadcasts. */
  readonly watchDebounceMs?: number;
  /** Optional callback invoked once the loopback server binds its port. */
  readonly onReady?: (baseUrl: string) => void;
}

const requireFromHere = createRequire(import.meta.url);
let cachedTailwindSource: string | null = null;

/** Loads and caches the vendored offline `@tailwindcss/browser` v4 script from node_modules. */
export function loadVendoredTailwindBrowserSource(): string {
  if (cachedTailwindSource !== null) {
    return cachedTailwindSource;
  }
  const entryPath = requireFromHere.resolve('@tailwindcss/browser');
  cachedTailwindSource = readFileSync(entryPath, 'utf8');
  return cachedTailwindSource;
}

/** Injects the lightweight SSE live-reload script before `</body>` (or appends it if absent). */
export function injectMockLiveReload(html: string): string {
  const closeBodyIdx = html.lastIndexOf('</body>');
  if (closeBodyIdx !== -1) {
    return `${html.slice(0, closeBodyIdx)}${LIVE_RELOAD_SNIPPET}${html.slice(closeBodyIdx)}`;
  }
  const closeBodyUpperIdx = html.toLowerCase().lastIndexOf('</body>');
  if (closeBodyUpperIdx !== -1) {
    return `${html.slice(0, closeBodyUpperIdx)}${LIVE_RELOAD_SNIPPET}${html.slice(closeBodyUpperIdx)}`;
  }
  return `${html}${LIVE_RELOAD_SNIPPET}`;
}

/**
 * Validates and resolves a requested relative path strictly inside `<worktreeRoot>/.usagii/mocks/`.
 * Returns `null` on traversal, NUL bytes, symlink escape, missing file, or disallowed extension.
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

  const mocksRoot = resolve(worktreeRoot, '.usagii', 'mocks');
  if (!existsSync(mocksRoot)) return null;

  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(mocksRoot);
  } catch {
    return null;
  }

  const candidate = resolve(canonicalRoot, ...segments);
  const relFromRoot = relative(canonicalRoot, candidate);
  if (!relFromRoot || relFromRoot.startsWith('..') || isAbsolute(relFromRoot)) {
    return null;
  }

  if (!existsSync(candidate)) return null;
  let canonicalTarget: string;
  try {
    canonicalTarget = realpathSync(candidate);
  } catch {
    return null;
  }
  const canonicalRel = relative(canonicalRoot, canonicalTarget);
  if (!canonicalRel || canonicalRel.startsWith('..') || isAbsolute(canonicalRel)) {
    return null;
  }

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

const textEncoder = new TextEncoder();

/**
 * Lazy loopback HTTP server (`127.0.0.1:0`) serving vendored offline Tailwind v4 (`/__usagii/tw.js`),
 * contained Tier 2 page mocks (`/mocks/<slug>.html`), and SSE live-reload (`/events`).
 */
export class MockPreviewServer {
  private server: ReturnType<typeof Bun.serve> | null = null;
  private baseUrl: string | null = null;
  private worktreeRoot: string | null;
  private readonly tailwindScriptOverride?: string;
  private readonly watchDebounceMs: number;
  private readonly onReady?: (baseUrl: string) => void;
  private watcher: FSWatcher | null = null;
  private watchedMocksDir: string | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sseClients = new Set<SseClient>();

  constructor(options: MockPreviewServerOptions = {}) {
    this.worktreeRoot = options.worktreeRoot ? resolve(options.worktreeRoot) : null;
    this.tailwindScriptOverride = options.tailwindScriptSource;
    this.watchDebounceMs = options.watchDebounceMs ?? 60;
    this.onReady = options.onReady;
  }

  /** Returns the active loopback base URL if already started, otherwise `null`. */
  getBaseUrl(): string | null {
    return this.baseUrl;
  }

  /** Updates the active worktree root and re-attaches the `.usagii/mocks/` watcher if running. */
  setWorktreeRoot(worktreeRoot: string): void {
    const resolved = resolve(worktreeRoot);
    if (this.worktreeRoot === resolved) return;
    this.worktreeRoot = resolved;
    if (this.server) {
      this.ensureWatcher();
    }
  }

  /** Lazily starts the loopback HTTP server on `127.0.0.1:0` and returns its base URL. */
  ensureStarted(worktreeRoot?: string): string {
    if (worktreeRoot) {
      this.setWorktreeRoot(worktreeRoot);
    }
    if (this.baseUrl) {
      this.ensureWatcher();
      return this.baseUrl;
    }

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => this.handleRequest(request),
    });

    this.server = server;
    this.baseUrl = `http://127.0.0.1:${server.port}`;
    this.ensureWatcher();
    this.onReady?.(this.baseUrl);
    return this.baseUrl;
  }

  /** Builds the loopback URL for a Tier 2 mock sub-path (lazily starting the server). */
  getMockUrl(subPath: string, worktreeRoot?: string): string {
    const base = this.ensureStarted(worktreeRoot);
    const encoded = subPath
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${base}${MOCK_PREVIEW_MOCKS_PREFIX}${encoded}`;
  }

  /** Broadcasts an SSE `reload` event to all open Tier 2 preview tabs immediately. */
  notifyReload(reason = 'change'): void {
    if (this.sseClients.size === 0) return;
    const payload = textEncoder.encode(
      `event: reload\ndata: ${JSON.stringify({ reason, ts: Date.now() })}\n\n`,
    );
    for (const client of Array.from(this.sseClients)) {
      try {
        client.controller.enqueue(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  /** Stops the HTTP server, closes the directory watcher, and disconnects SSE clients. */
  async close(): Promise<void> {
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    this.closeWatcher();
    for (const client of Array.from(this.sseClients)) {
      try {
        client.controller.close();
      } catch {
        // Ignore already-closed stream.
      }
      this.sseClients.delete(client);
    }
    if (this.server) {
      await this.server.stop(true);
      this.server = null;
    }
    this.baseUrl = null;
  }

  private handleRequest(request: Request): Response {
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

    if (pathname === MOCK_PREVIEW_EVENTS_PATH) {
      return this.handleSseRequest(request);
    }

    if (pathname.startsWith(MOCK_PREVIEW_MOCKS_PREFIX)) {
      if (!this.worktreeRoot) {
        return new Response('Not Found', { status: 404 });
      }
      const rawSubPath = pathname.slice(MOCK_PREVIEW_MOCKS_PREFIX.length);
      // Reject raw traversal before URL normalization can hide it.
      if (
        rawSubPath.includes('..') ||
        rawSubPath.includes('%2e') ||
        rawSubPath.includes('%2E') ||
        rawSubPath.includes('%5c') ||
        rawSubPath.includes('%5C') ||
        rawSubPath.includes('%00')
      ) {
        return new Response('Forbidden', { status: 403 });
      }
      const resolved = resolveContainedMockFile(this.worktreeRoot, rawSubPath);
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
        return new Response(injectMockLiveReload(html), { status: 200, headers });
      }

      const body = readFileSync(resolved.fullPath);
      return new Response(body, { status: 200, headers });
    }

    return new Response('Not Found', { status: 404 });
  }

  private handleSseRequest(request: Request): Response {
    let client: SseClient | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        client = { controller };
        this.sseClients.add(client);
        controller.enqueue(textEncoder.encode(': connected\n\n'));
      },
      cancel: () => {
        if (client) {
          this.sseClients.delete(client);
          client = null;
        }
      },
    });

    request.signal.addEventListener(
      'abort',
      () => {
        if (client) {
          this.sseClients.delete(client);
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

  private ensureWatcher(): void {
    if (!this.worktreeRoot) return;
    const mocksDir = join(this.worktreeRoot, '.usagii', 'mocks');
    if (this.watchedMocksDir === mocksDir && this.watcher) return;
    this.closeWatcher();
    if (!existsSync(mocksDir)) {
      try {
        mkdirSync(mocksDir, { recursive: true });
      } catch {
        return;
      }
    }
    try {
      this.watcher = watch(mocksDir, { recursive: true }, () => {
        this.scheduleReload();
      });
      this.watchedMocksDir = mocksDir;
    } catch {
      this.watcher = null;
      this.watchedMocksDir = null;
    }
  }

  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.notifyReload('fs');
    }, this.watchDebounceMs);
  }

  private closeWatcher(): void {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // Ignore close errors.
      }
      this.watcher = null;
      this.watchedMocksDir = null;
    }
  }
}
