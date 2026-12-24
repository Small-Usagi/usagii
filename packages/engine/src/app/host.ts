import { AppError, type AppRouter } from './router';

type NoticeListener = (data: Readonly<Record<string, unknown>>) => void;

/**
 * @primitive HostBridge (engine side of `src-tauri/src/host_bridge.rs`)
 * @invariants
 * - The way for the engine to ask Windows for something only the desktop host can do. Requests go out as
 *   `host.request` events; the shell answers with `host.reply`, which it refuses from the webview.
 * - Every request ends: an answer, `host_timeout`, or `host_<code>` from the host.
 * - Request arguments travel over the engine pipe, so they never contain secrets.
 * - Notices are things the host reports by itself (`onNotice`).
 * @consumers notifications, computer use, passwords, updates
 */
export class HostBridge {
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly notices = new Map<string, Set<NoticeListener>>();

  constructor(private readonly router: AppRouter) {
    router.handle('host.reply', ({ requestId, ok, value, code }) => {
      const waiting = this.pending.get(requestId);
      this.pending.delete(requestId);
      if (ok) waiting?.resolve(value);
      else waiting?.reject(new AppError(`host_${code ?? 'failed'}`.slice(0, 64)));
      return {};
    });
    router.handle('host.notice', ({ kind, data }) => {
      for (const listener of this.notices.get(kind) ?? []) listener(data);
      return {};
    });
  }

  request<T = unknown>(
    kind: string,
    args: Readonly<Record<string, unknown>> = {},
    options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
  ): Promise<T> {
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        this.pending.delete(requestId);
      };
      const fail = (error: Error) => {
        done();
        reject(error);
      };
      const abort = () => fail(new AppError('aborted'));
      const timer = setTimeout(
        () => fail(new AppError('host_timeout')),
        options.timeoutMs ?? 15_000,
      );
      if (options.signal?.aborted) {
        abort();
        return;
      }
      options.signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(requestId, {
        resolve: (value) => {
          done();
          resolve(value as T);
        },
        reject: fail,
      });
      this.router.emit('host.request', { requestId, kind, args: { ...args } });
    });
  }

  onNotice(kind: string, listener: NoticeListener): () => void {
    const set = this.notices.get(kind) ?? new Set<NoticeListener>();
    this.notices.set(kind, set);
    set.add(listener);
    return () => set.delete(listener);
  }
}
