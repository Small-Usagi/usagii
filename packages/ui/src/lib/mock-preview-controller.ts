/**
 * @primitive MockPreviewController
 * @invariants
 * - Coordinates Tier 1 loopback Tailwind v4 base URL (`mock_preview.server.ready`) and Tier 2
 *   full-page mock auto-open (`open_mock_preview`) IPC events in the UI.
 * - Uses `EXTERNAL_STORE_SIGNAL` + `syncFlush` (Solid 2.0 imperative controller contract).
 * - Deduplicates Tier 2 preview receipts per `(threadId, turnId, filePath)` so iterative
 *   `apply_patch` edits update the receipt without cluttering the timeline.
 * - Receipt URLs are re-homed onto the current server origin at open time via
 *   `resolveMockPreviewUrl`, keeping the opaque path/query (worktree id survives port changes).
 * - Only auto-opens `<RightSplitHost />` when `open_mock_preview` arrives on the active thread.
 * @consumers `AppShell.tsx`, `ChatWorkspace.tsx`, `Timeline.tsx`, `packages/ui/test/mock-canvas.test.tsx`
 */

import type { OpenMockPreviewWirePayload } from '@usagii/shared';
import { createSignal } from 'solid-js';
import type { ChatSessionIpc } from './engine-ipc';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from './sync-signal';

export interface MockPreviewReceipt {
  readonly threadId: string;
  readonly turnId: string;
  readonly url: string;
  readonly title: string;
  readonly filePath: string;
}

/**
 * Re-homes a mock preview URL onto the current server origin while preserving its opaque path,
 * query and hash (e.g. `/w/<worktree-id>/...` survives a server restart on a new port).
 */
export function resolveMockPreviewUrl(url: string, baseUrl: string | null): string {
  if (!baseUrl) return url;
  try {
    const target = new URL(url);
    const base = new URL(baseUrl);
    return `${base.origin}${target.pathname}${target.search}${target.hash}`;
  } catch {
    return url;
  }
}

export interface CreateMockPreviewControllerOptions {
  readonly ipc?: Pick<
    ChatSessionIpc,
    'subscribeMockPreview' | 'subscribeMockPreviewServer' | 'getMockPreviewServer'
  >;
  readonly getActiveThreadId: () => string | null;
  readonly onOpenInRightSplit: (url: string, title: string) => void;
}

export interface MockPreviewController {
  readonly baseUrl: () => string | null;
  readonly receiptsForTurn: (threadId: string, turnId: string) => readonly MockPreviewReceipt[];
  readonly requestServerBaseUrl: () => Promise<string | null>;
  readonly handleOpenMockPreview: (payload: OpenMockPreviewWirePayload) => void;
  readonly dispose: () => void;
}

export function createMockPreviewController(
  options: CreateMockPreviewControllerOptions,
): MockPreviewController {
  const [baseUrl, rawSetBaseUrl] = createSignal<string | null>(null, EXTERNAL_STORE_SIGNAL);
  const [receiptsByKey, rawSetReceiptsByKey] = createSignal<
    Readonly<Record<string, readonly MockPreviewReceipt[]>>
  >({}, EXTERNAL_STORE_SIGNAL);

  const setBaseUrl = (next: string | null): void => {
    syncFlush(() => rawSetBaseUrl(next));
  };

  const handleOpenMockPreview = (payload: OpenMockPreviewWirePayload): void => {
    // Derive loopback origin for Tier 1 as well if not yet set.
    try {
      const origin = new URL(payload.url).origin;
      if (!baseUrl() && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) {
        setBaseUrl(origin);
      }
    } catch {
      // Ignore invalid URL.
    }

    const key = `${payload.threadId}:${payload.turnId}`;
    syncFlush(() =>
      rawSetReceiptsByKey((prev) => {
        const current = prev[key] ?? [];
        const nextReceipt: MockPreviewReceipt = {
          threadId: payload.threadId,
          turnId: payload.turnId,
          url: payload.url,
          title: payload.title,
          filePath: payload.filePath,
        };
        const existingIdx = current.findIndex((item) => item.filePath === payload.filePath);
        const updated =
          existingIdx === -1
            ? [...current, nextReceipt]
            : current.map((item, idx) => (idx === existingIdx ? nextReceipt : item));
        return { ...prev, [key]: updated };
      }),
    );

    if (options.getActiveThreadId() === payload.threadId) {
      options.onOpenInRightSplit(payload.url, payload.title);
    }
  };

  const unsubPreview = options.ipc?.subscribeMockPreview?.((payload) => {
    handleOpenMockPreview(payload);
  });

  const unsubServer = options.ipc?.subscribeMockPreviewServer?.((payload) => {
    setBaseUrl(payload.baseUrl);
  });

  let inflightBaseUrl: Promise<string | null> | null = null;
  const requestServerBaseUrl = async (): Promise<string | null> => {
    if (!options.ipc?.getMockPreviewServer) return null;
    if (!inflightBaseUrl) {
      inflightBaseUrl = options.ipc
        .getMockPreviewServer()
        .then((res) => {
          setBaseUrl(res.baseUrl);
          return res.baseUrl;
        })
        .catch(() => null)
        .finally(() => {
          inflightBaseUrl = null;
        });
    }
    return inflightBaseUrl;
  };

  return {
    baseUrl,
    receiptsForTurn: (threadId, turnId) => receiptsByKey()[`${threadId}:${turnId}`] ?? [],
    requestServerBaseUrl,
    handleOpenMockPreview,
    dispose: () => {
      unsubPreview?.();
      unsubServer?.();
    },
  };
}
