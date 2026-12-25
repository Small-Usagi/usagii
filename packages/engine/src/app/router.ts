import {
  APP_EVENTS,
  APP_METHODS,
  type AppEventData,
  type AppEventTopic,
  type AppMethodArgs,
  type AppMethodName,
  type AppMethodResult,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';

/** A refusal the UI can explain. `code` is stable; `detail` must be safe to show (no paths, keys or values). */
export class AppError extends Error {
  constructor(
    readonly code: string,
    readonly detail = '',
  ) {
    super(detail || code);
    this.name = 'AppError';
  }
}

export type AppHandler<M extends AppMethodName> = (
  params: AppMethodArgs<M>,
) => Promise<AppMethodResult<M>> | AppMethodResult<M>;

type AppCallMessage = Extract<Message, { type: 'app.call' }>;

/** The shell relays one request at a time, so a stuck handler must not hold up the whole app. */
const CALL_TIMEOUT_MS = 20_000;

/**
 * @primitive AppRouter (engine side of `app.call` / `app.event`)
 * @invariants
 * - Runs only methods from `APP_METHODS`; params and results are both parsed, so a handler can't leak extra fields.
 * - One handler per method. Handlers throw `AppError` for expected refusals; anything else becomes `failed`
 *   and is logged on stderr, never sent to the UI.
 * - Answers within `CALL_TIMEOUT_MS`. Long work returns early and reports with `emit`.
 * @consumers `EnginePipeServer`, `packages/engine/src/app/features.ts`
 */
export class AppRouter {
  private readonly handlers = new Map<string, (params: never) => unknown>();
  private readonly listeners = new Set<(msg: Message) => void>();
  private seq = 0;

  constructor(private readonly timeoutMs = CALL_TIMEOUT_MS) {}

  handle<M extends AppMethodName>(method: M, handler: AppHandler<M>): void {
    if (this.handlers.has(method)) throw new Error(`app method registered twice: ${method}`);
    this.handlers.set(method, handler as (params: never) => unknown);
  }

  /** Runs a method in-process, with the same checks as a call from the UI. */
  async call<M extends AppMethodName>(method: M, params: unknown): Promise<AppMethodResult<M>> {
    const def = Object.hasOwn(APP_METHODS, method) ? APP_METHODS[method] : undefined;
    const handler = this.handlers.get(method);
    if (!def || typeof handler !== 'function') throw new AppError('unknown_method');
    const parsed = def.params.safeParse(params);
    if (!parsed.success) throw new AppError('invalid_params');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AppError('timeout')), this.timeoutMs);
    });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => handler(parsed.data as never)),
        timeout,
      ]);
      return def.result.parse(result ?? {}) as AppMethodResult<M>;
    } finally {
      clearTimeout(timer);
    }
  }

  async handleMessage(msg: AppCallMessage): Promise<Message> {
    const { method, params } = msg.payload;
    try {
      const result = await this.call(method as AppMethodName, params);
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'app.result',
        payload: { method, result },
      };
    } catch (error) {
      const known = error instanceof AppError ? error : undefined;
      if (!known) {
        console.error(
          `usagii-engine: ${method} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: {
          code: (known?.code ?? 'failed').slice(0, 64),
          message: (known?.detail ?? '').slice(0, 1024),
        },
      };
    }
  }

  emit<T extends AppEventTopic>(topic: T, data: AppEventData<T>): void {
    const parsed = APP_EVENTS[topic].parse(data) as Record<string, unknown>;
    this.seq += 1;
    const msg: Message = {
      v: PROTOCOL_VERSION,
      // Unique across engine restarts: receivers drop an id they have already seen.
      id: `app-${process.pid}-${this.seq}`,
      type: 'app.event',
      payload: { topic, data: parsed },
    };
    for (const listener of this.listeners) listener(msg);
  }

  subscribe(listener: (msg: Message) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
