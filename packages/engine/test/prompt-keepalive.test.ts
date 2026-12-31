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
});
