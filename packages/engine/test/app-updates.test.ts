import { describe, expect, test } from 'bun:test';
import type { Message } from '@usagii/shared';
import { AppError, AppRouter } from '../src/app/router';
import { attachUpdates, isNewerVersion } from '../src/app/updates';

function eventOf(
  router: AppRouter,
  topic: string,
  predicate: (data: Record<string, unknown>) => boolean = () => true,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const stop = router.subscribe((message: Message) => {
      if (message.type !== 'app.event' || message.payload.topic !== topic) return;
      const data = message.payload.data as Record<string, unknown>;
      if (!predicate(data)) return;
      stop();
      resolve(data);
    });
  });
}

describe('updates', () => {
  test('compares versions and reports available or offline checks', async () => {
    expect(isNewerVersion('0.2.0', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('v0.0.9', '0.1.0')).toBe(false);

    const router = new AppRouter();
    const opened: string[] = [];
    let fail = false;
    let channelSeen = '';
    attachUpdates({
      router,
      version: '0.1.0',
      fetchLatest: async (channel) => {
        channelSeen = channel;
        if (fail) throw new Error('offline');
        return { status: 'available', version: '0.2.0', url: 'https://example.com/release' };
      },
      openUrl: async (url) => {
        opened.push(url);
      },
    });

    const info = await router.call('updates.info', {});
    expect(info.version).toBe('0.1.0');
    expect(info.releases.length).toBeGreaterThan(0);

    const found = eventOf(router, 'updates.checked');
    const { checkId } = await router.call('updates.check', {});
    expect(await found).toMatchObject({
      checkId,
      status: 'available',
      version: '0.2.0',
      url: 'https://example.com/release',
    });
    expect(channelSeen).toBe('stable');

    await router.call('updates.open', { url: 'https://example.com/release' });
    expect(opened).toEqual(['https://example.com/release']);
    try {
      await router.call('updates.open', { url: 'http://example.com/release' });
      throw new Error('expected invalid_url');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('invalid_url');
    }

    fail = true;
    const offline = eventOf(router, 'updates.checked');
    await router.call('updates.check', {});
    expect((await offline).status).toBe('offline');
  });
});
