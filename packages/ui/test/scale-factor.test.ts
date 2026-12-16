import { expect, test } from 'bun:test';
import { waitFor } from '@solidjs/testing-library';
import { emit, TauriEvent } from '@tauri-apps/api/event';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { subscribeOsScaleFactor } from '../src/primitives/webview-surface/scale-factor';

test('a monitor change takes precedence over an in-flight initial scale read', async () => {
  const initialRead = Promise.withResolvers<number>();
  let reading = false;
  mockWindows('main');
  mockIPC(
    (command) => {
      if (command === 'plugin:window|scale_factor') {
        reading = true;
        return initialRead.promise;
      }
    },
    { shouldMockEvents: true },
  );
  const scales: number[] = [];
  const stop = subscribeOsScaleFactor((scale) => scales.push(scale));

  try {
    await waitFor(() => expect(reading).toBe(true));
    await emit(TauriEvent.WINDOW_SCALE_FACTOR_CHANGED, {
      scaleFactor: 2,
      size: { width: 800, height: 600 },
    });
    expect(scales).toEqual([2]);
    initialRead.resolve(1);
    await Bun.sleep(0);
    expect(scales).toEqual([2]);
  } finally {
    initialRead.resolve(1);
    stop();
    clearMocks();
  }
});

test('disposal removes a scale listener whose registration is still pending', async () => {
  const registration = Promise.withResolvers<number>();
  const commands: string[] = [];
  mockWindows('main');
  mockIPC((command) => {
    commands.push(command);
    if (command === 'plugin:event|listen') return registration.promise;
  });
  const scales: number[] = [];
  const stop = subscribeOsScaleFactor((scale) => scales.push(scale));

  try {
    await waitFor(() => expect(commands).toEqual(['plugin:event|listen']));
    stop();
    registration.resolve(7);
    await waitFor(() => expect(commands).toEqual(['plugin:event|listen', 'plugin:event|unlisten']));
    expect(scales).toEqual([]);
  } finally {
    stop();
    registration.resolve(7);
    await Bun.sleep(0);
    clearMocks();
  }
});
