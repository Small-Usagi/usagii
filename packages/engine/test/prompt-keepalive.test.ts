import { describe, expect, test } from 'bun:test';
import { createPromptKeepAlive } from '../src/adapters/acp/prompt-keepalive';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A connection that only counts how often the prompt was kept alive. */
function fakePeer() {
  let end = (): void => {};
  const seen = { touches: 0, limits: undefined as unknown };
  return {
    seen,
    end: () => end(),
    touchIdleKey: () => {
      seen.touches += 1;
      return 1;
    },
    request: <T>(_method: string, _params?: unknown, limits?: unknown) => {
      seen.limits = limits;
      return new Promise<T>((resolve) => {
        end = () => resolve('done' as T);
      });
    },
  };
}

describe('createPromptKeepAlive', () => {
  test('a prompt has an idle limit but no total limit', async () => {
    const peer = fakePeer();
    const prompt = createPromptKeepAlive({ toolOpen: () => false }).prompt(peer, {
      sessionId: 's',
    });
    expect(peer.seen.limits).toEqual({ timeoutMs: null, idleTimeoutMs: 120_000 });
    peer.end();
    expect(await prompt).toBe('done');
  });

  test('a running tool or an open question keeps it alive, silence alone does not', async () => {
    const peer = fakePeer();
    let toolOpen = false;
    const alive = createPromptKeepAlive({ toolOpen: () => toolOpen }, 5);
    const prompt = alive.prompt(peer, { sessionId: 's' });
    await wait(30);
    expect(peer.seen.touches).toBe(0);

    toolOpen = true;
    await wait(30);
    expect(peer.seen.touches).toBeGreaterThan(0);

    toolOpen = false;
    let answer = (): void => {};
    const question = alive.request(new Promise<void>((resolve) => (answer = resolve)));
    const before = peer.seen.touches;
    await wait(30);
    expect(peer.seen.touches).toBeGreaterThan(before);
    answer();
    await question;

    const after = peer.seen.touches;
    await wait(30);
    expect(peer.seen.touches).toBe(after);
    peer.end();
    await prompt;
    toolOpen = true;
    await wait(30);
    expect(peer.seen.touches).toBe(after);
  });

  test('a question arriving after the last tick and before the idle deadline keeps the prompt alive', async () => {
    const idleLimitMs = 1_000;
    const tickMs = 250;
    let touches = 0;
    let deadline = 0;
    let timedOut = false;
    let end = (): void => {};
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timeoutTimer);
      deadline = Date.now() + idleLimitMs;
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        end();
      }, idleLimitMs);
    };
    const peer = {
      touchIdleKey: () => {
        touches += 1;
        schedule();
        return 1;
      },
      request: <T>() => {
        schedule();
        return new Promise<T>((resolve) => {
          end = () => {
            clearTimeout(timeoutTimer);
            resolve('done' as T);
          };
        });
      },
    };
    try {
      const alive = createPromptKeepAlive({ toolOpen: () => false }, tickMs);
      const prompt = alive.prompt(peer, { sessionId: 's' }, idleLimitMs);
      // Wait until after the last tick before the deadline (tickMs=250, idleLimitMs=1000 -> after 750ms, 230ms margin).
      await wait(770);
      expect(timedOut).toBe(false);
      expect(Date.now()).toBeLessThan(deadline);
      expect(touches).toBe(0);

      let answer = (): void => {};
      const question = alive.request(new Promise<void>((resolve) => (answer = resolve)));
      // touch() must fire immediately on arrival, not wait for the next interval tick.
      expect(touches).toBe(1);
      await wait(280);
      expect(timedOut).toBe(false);

      answer();
      await question;
      peer.touchIdleKey();
      end();
      expect(await prompt).toBe('done');
    } finally {
      clearTimeout(timeoutTimer);
    }
  });

  test('excludes terminal/fs waits from the unbounded question counter while keeping user questions exempt', async () => {
    const { isUserAcpCallback } = await import('../src/adapters/acp/prompt-keepalive');
    expect(isUserAcpCallback('claude-code', 'terminal/wait_for_exit')).toBe(false);
    expect(isUserAcpCallback('claude-code', 'terminal/create')).toBe(false);
    expect(isUserAcpCallback('claude-code', 'fs/read_text_file')).toBe(false);
    expect(isUserAcpCallback('claude-code', 'session/request_permission')).toBe(true);
    expect(isUserAcpCallback('claude-code', 'session/elicit')).toBe(true);
    expect(isUserAcpCallback('claude-code', 'elicitation/create')).toBe(true);
    expect(isUserAcpCallback('cursor-agent', 'cursor/ask_question')).toBe(true);
    expect(isUserAcpCallback('grok-build', '_x.ai/ask_user_question')).toBe(true);
    expect(isUserAcpCallback('grok-build', 'x.ai/mcp/elicit')).toBe(true);
    expect(isUserAcpCallback('claude-code', 'cursor/ask_question')).toBe(false);

    const peer = fakePeer();
    const alive = createPromptKeepAlive({ toolOpen: () => false }, 5);
    const prompt = alive.prompt(peer, { sessionId: 's' });
    let exit = (): void => {};
    const waitCall = alive.callback(
      'terminal/wait_for_exit',
      new Promise<void>((resolve) => (exit = resolve)),
      'claude-code',
    );
    await wait(30);
    expect(peer.seen.touches).toBe(0);
    exit();
    await waitCall;
    peer.end();
    await prompt;
  });
});
