import type { AcpJsonRpcPeer } from '../../acp/transport/json-rpc-peer';

/** An agent that sends nothing for this long, with nothing running, has hung. */
const IDLE_LIMIT_MS = 120_000;
const TICK_MS = 30_000;

/**
 * @primitive createPromptKeepAlive
 * @invariants
 * - A prompt has no limit on its whole length: long work is fine as long as something still happens.
 * - An agent sends nothing while a command runs or while it waits for the user, so silence then is not a hang: the
 *   idle limit starts again as long as `tools.toolOpen()` says so or one of the agent's requests is unanswered.
 * @consumers `AcpAdapter`
 */
export function createPromptKeepAlive(tools: { toolOpen(): boolean }, tickMs: number = TICK_MS) {
  let openRequests = 0;
  let touch = (): void => {};
  return {
    /** Counts a request from the agent, such as a permission question, as work until it is answered. */
    async request<T>(answer: Promise<T>): Promise<T> {
      openRequests += 1;
      try {
        return await answer;
      } finally {
        openRequests -= 1;
        touch();
      }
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
