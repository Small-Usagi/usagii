import { createConnection } from 'node:net';

/**
 * @primitive PortProbe (`packages/engine/src/devserver/port-probe.ts`)
 * @invariants
 * - Zero-dependency loopback readiness prober (`127.0.0.1:<port>`) with exponential backoff
 *   bounded to `maxWaitMs` (default `5000ms`), abortable immediately via `AbortSignal`.
 * - Never polls idle ports in the background; runs only on-demand after passive stdout detection
 *   so WebView2 never flashes `ERR_CONNECTION_REFUSED`.
 * @consumers `DevServerManager`, `dev-server.test.ts`, future `AutoVerifyRunner`
 */

export interface ProbeLoopbackOptions {
  /** Loopback host to probe (default `'127.0.0.1'`). */
  readonly host?: string;
  /** Maximum total time to wait before giving up (default `5000ms`). */
  readonly maxWaitMs?: number;
  /** Initial backoff delay in ms (default `100ms`). */
  readonly initialDelayMs?: number;
  /** Backoff multiplier (default `1.6`). */
  readonly backoffFactor?: number;
  /** Single-attempt timeout in ms (default `600ms`). */
  readonly attemptTimeoutMs?: number;
  /** Injectable single-attempt probe for unit tests. */
  readonly probeOnce?: (port: number, host: string, signal: AbortSignal) => Promise<boolean>;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_MAX_WAIT_MS = 5_000;
const DEFAULT_INITIAL_DELAY_MS = 100;
const DEFAULT_BACKOFF_FACTOR = 1.6;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 600;

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function defaultHttpHeadProbe(
  port: number,
  host: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    // Any HTTP response (200, 302, 404, 500, etc.) proves the server is listening and accepting HTTP.
    await fetch(`http://${host}:${port}/`, {
      method: 'HEAD',
      redirect: 'manual',
      signal,
    });
    return true;
  } catch {
    if (signal.aborted) return false;
    // Fallback to raw TCP connect for non-HTTP or HEAD-rejecting loopback servers.
    return tcpConnectProbe(port, host, signal);
  }
}

function tcpConnectProbe(port: number, host: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      resolve(ok);
    };
    const onAbort = () => finish(false);
    signal.addEventListener('abort', onAbort, { once: true });
    const socket = createConnection({ host, port });
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/**
 * Probes `http://127.0.0.1:<port>/` (with TCP fallback) using exponential backoff up to `maxWaitMs`.
 * Returns `true` as soon as the port accepts connections, or `false` on timeout / abort.
 */
export async function probeLoopbackReady(
  port: number,
  signal?: AbortSignal,
  options: ProbeLoopbackOptions = {},
): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (signal?.aborted) return false;

  const host = options.host ?? DEFAULT_HOST;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const backoffFactor = options.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const probeOnce = options.probeOnce ?? defaultHttpHeadProbe;

  const deadline = Date.now() + maxWaitMs;
  let delayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;

  while (!signal?.aborted) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;

    const attemptController = new AbortController();
    const onOuterAbort = () => attemptController.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    const timeout = setTimeout(
      () => attemptController.abort(),
      Math.min(attemptTimeoutMs, remaining),
    );
    timeout.unref?.();

    let ok = false;
    try {
      ok = await probeOnce(port, host, attemptController.signal);
    } catch {
      ok = false;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onOuterAbort);
    }

    if (ok) return true;
    if (signal?.aborted) return false;

    const waitMs = Math.min(delayMs, Math.max(0, deadline - Date.now()));
    if (waitMs <= 0) return false;
    const slept = await sleepAbortable(waitMs, signal);
    if (!slept) return false;
    delayMs = Math.round(delayMs * backoffFactor);
  }

  return false;
}
