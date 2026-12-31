import type { AcpJsonRpcPeer } from '../../acp/transport/json-rpc-peer';
import {
  CURSOR_ASK_QUESTION_METHOD,
  GROK_ASK_USER_QUESTION_METHODS,
  GROK_MCP_ELICIT_METHOD,
} from './native-questions';

/** An agent that sends nothing for this long, with nothing running, has hung. */
const IDLE_LIMIT_MS = 120_000;
const TICK_MS = 30_000;

/**
 * Top-level ACP client callbacks that wait for the user and stay exempt from the silent-tool limit.
 * Broker approval waits (`terminal/create`, `fs/write_text_file`, rule-gated `fs/read_text_file`)
 * wrap `approvals.requestApproval` directly in `keepAlive.request` so execution and
 * `terminal/wait_for_exit` stay outside the unbounded counter.
 */
export function isUserAcpCallback(harnessId: string, method: string): boolean {
  return (
    method === 'session/request_permission' ||
    method === 'session/elicit' ||
    method === 'elicitation/create' ||
    (harnessId === 'cursor-agent' && method === CURSOR_ASK_QUESTION_METHOD) ||
    (harnessId === 'grok-build' &&
      (GROK_ASK_USER_QUESTION_METHODS.has(method) || method === GROK_MCP_ELICIT_METHOD))
  );
}

/**
 * @primitive createPromptKeepAlive
 * @invariants
 * - A prompt has no limit on its whole length: long work is fine as long as something still happens.
 * - An agent sends nothing while a command runs or while it waits for the user, so silence then is not a hang: the
 *   idle limit starts again as long as `tools.toolOpen()` says so or one of the agent's requests is unanswered.
 * @consumers `AcpAdapter`
 */
export function createPromptKeepAlive(
  tools: { toolOpen(): boolean },
  tickMsOrOptions:
    | number
    | { readonly tickMs?: number; readonly harnessId?: string }
    | (() => { readonly manifest: { readonly harnessId: string } }) = TICK_MS,
) {
  const tickMs =
    typeof tickMsOrOptions === 'number'
      ? tickMsOrOptions
      : typeof tickMsOrOptions === 'function'
        ? TICK_MS
        : (tickMsOrOptions.tickMs ?? TICK_MS);
  const getHarnessId =
    typeof tickMsOrOptions === 'function'
      ? () => tickMsOrOptions().manifest.harnessId
      : typeof tickMsOrOptions === 'number'
        ? () => ''
        : () => tickMsOrOptions.harnessId ?? '';
  let openRequests = 0;
  let touch = (): void => {};
  const request = async <T>(answer: Promise<T>): Promise<T> => {
    openRequests += 1;
    touch();
    try {
      return await answer;
    } finally {
      openRequests -= 1;
      touch();
    }
  };
  return {
    /** Counts a request from the agent, such as a permission question, as work until it is answered. */
    request,
    /** Counts only user-waiting client callbacks; non-user waits (e.g. terminal/wait_for_exit) stay outside the counter. */
    callback<T>(
      method: string,
      answer: Promise<T>,
      harnessId: string = getHarnessId(),
    ): Promise<T> {
      return isUserAcpCallback(harnessId, method) ? request(answer) : answer;
    },
    async prompt(
      peer: Pick<AcpJsonRpcPeer, 'request' | 'touchIdleKey'>,
      params: { readonly sessionId: string },
      idleLimitMs: number = IDLE_LIMIT_MS,
    ): Promise<unknown> {
      touch = () => void peer.touchIdleKey(params.sessionId);
      const timer = setInterval(
        () => {
          if (openRequests > 0 || tools.toolOpen()) touch();
        },
        Math.min(tickMs, idleLimitMs / 4),
      );
      timer.unref?.();
      try {
        const limits = { timeoutMs: null, idleTimeoutMs: idleLimitMs };
        return await peer.request<unknown>('session/prompt', params, limits);
      } finally {
        clearInterval(timer);
      }
    },
  };
}
