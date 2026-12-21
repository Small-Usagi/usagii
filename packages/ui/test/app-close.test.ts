import { describe, expect, test } from 'bun:test';
import { APP_BEFORE_CLOSE_EVENT, createAppCloseBridge } from '../src/lib/app-close';

function fakeTauri() {
  const listeners = new Map<string, () => void>();
  const log: string[] = [];
  return {
    log,
    listen: async (event: string, handler: () => void) => {
      listeners.set(event, handler);
      return () => {
        listeners.delete(event);
      };
    },
    ack: async () => {
      log.push('ack');
    },
    emit: (event: string) => listeners.get(event)?.(),
    has: (event: string) => listeners.has(event),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('app close bridge', () => {
  test('app:before-close waits for every handler, then acks once', async () => {
    const tauri = fakeTauri();
    const bridge = createAppCloseBridge({ listen: tauri.listen, ack: tauri.ack });
    await tick();
    let release: () => void = () => {};
    bridge.onBeforeClose(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            tauri.log.push('slow done');
            resolve();
          };
        }),
    );
    bridge.onBeforeClose(() => {
      tauri.log.push('fast done');
    });
    tauri.emit(APP_BEFORE_CLOSE_EVENT);
    await tick();
    expect(tauri.log).toEqual(['fast done']);
    release();
    await tick();
    await tick();
    expect(tauri.log).toEqual(['fast done', 'slow done', 'ack']);
  });

  test('a failing handler still lets the close ack', async () => {
    const tauri = fakeTauri();
    const bridge = createAppCloseBridge({ listen: tauri.listen, ack: tauri.ack });
    await tick();
    bridge.onBeforeClose(async () => {
      throw new Error('boom');
    });
    tauri.emit(APP_BEFORE_CLOSE_EVENT);
    await tick();
    await tick();
    expect(tauri.log).toEqual(['ack']);
  });

  test('pagehide runs handlers without an ack; handlers run once per close', async () => {
    const pageHide = new Set<() => void>();
    const target = {
      addEventListener: (_type: string, handler: () => void) => pageHide.add(handler),
      removeEventListener: (_type: string, handler: () => void) => pageHide.delete(handler),
    };
    const tauri = fakeTauri();
    const bridge = createAppCloseBridge({
      listen: tauri.listen,
      ack: tauri.ack,
      target: target as unknown as Window,
    });
    await tick();
    let runs = 0;
    bridge.onBeforeClose(() => {
      runs += 1;
    });
    for (const handler of pageHide) handler();
    tauri.emit(APP_BEFORE_CLOSE_EVENT);
    await tick();
    await tick();
    expect(runs).toBe(1);
    expect(tauri.log).toEqual(['ack']);
  });

  test('an unregistered handler and a disposed bridge do nothing', async () => {
    const tauri = fakeTauri();
    const bridge = createAppCloseBridge({ listen: tauri.listen, ack: tauri.ack });
    await tick();
    let runs = 0;
    const off = bridge.onBeforeClose(() => {
      runs += 1;
    });
    off();
    bridge.dispose();
    expect(tauri.has(APP_BEFORE_CLOSE_EVENT)).toBe(false);
    tauri.emit(APP_BEFORE_CLOSE_EVENT);
    await tick();
    expect(runs).toBe(0);
  });
});
