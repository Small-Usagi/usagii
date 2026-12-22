import { describe, expect, test } from 'bun:test';
import {
  BROWSER_DEVICE_PRESETS,
  type BrowserSetViewportResult,
  browserSetViewportInputSchema,
  browserSetViewportResultSchema,
  type DeviceState,
  deviceStateSchema,
} from '@usagii/shared';
import golden from '../../shared/fixtures/device-emulation-v1.json';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import { caller, FakeElement, FakeTab, openTab, refFor } from './helpers/fake-browser-tab';

const preset = (id: string): DeviceState => {
  const found = BROWSER_DEVICE_PRESETS.find(({ presetId }) => presetId === id);
  if (!found) throw new Error(`no preset ${id}`);
  return { ...found };
};
const IPAD = preset('tablet-ipad');
const PHONE = { mode: 'preset', presetId: 'mobile-iphone-emulated' };

function setup(device: DeviceState | null = null) {
  const tab = new FakeTab();
  tab.device = device;
  tab.add(1, new FakeElement('BUTTON', '', 'button', 'Go'));
  const service = new BrowserAgentService({ connect: () => tab.host });
  openTab(service, 'preview-1');
  service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
  const call = (tool: string, args: Record<string, unknown> = {}) =>
    service.callTool(caller(), tool as 'browser_snapshot', args);
  const set = async (args: Record<string, unknown>): Promise<BrowserSetViewportResult> => {
    const { ok, text } = await call('browser_set_viewport', args);
    if (!ok) throw new Error(text);
    return browserSetViewportResultSchema.parse(JSON.parse(text));
  };
  const fail = async (args: Record<string, unknown>) =>
    (await call('browser_set_viewport', args)).errorCode;
  return { tab, service, call, set, fail };
}

/** Lets a restore, which runs after Stop returns, reach the host. */
const settle = () => Bun.sleep(5);

describe('browser_set_viewport', () => {
  // The Rust tests turn these same devices and panes into the exact CDP sequence.
  test('sends the golden device of every case and no CDP emulation of its own', async () => {
    for (const { name, input, device, effectiveScale } of golden.cases) {
      const { tab, set } = setup();
      tab.scale = effectiveScale;
      // Only an agent that changed the device has something to reset.
      const earlier = input.mode === 'reset' ? 1 : 0;
      if (earlier) await set(PHONE);
      const result = await set(input);
      expect(tab.deviceWrites.slice(earlier), name).toEqual([device] as (DeviceState | null)[]);
      expect(result, name).toMatchObject({
        tabId: 'preview-1',
        revision: earlier + 1,
        applied: device,
        effectiveScale,
        dirtySinceSnapshot: true,
      } as Partial<BrowserSetViewportResult>);
      expect(tab.calls.filter(({ method }) => method.startsWith('Emulation.'))).toEqual([]);
    }
  });

  test('every preset is a valid device', () => {
    for (const device of BROWSER_DEVICE_PRESETS) {
      expect(deviceStateSchema.safeParse(device).success, device.presetId).toBe(true);
    }
  });

  test('a viewport change makes refs stale until the next snapshot', async () => {
    const { tab, call, set } = setup();
    const ref = refFor((await call('browser_snapshot')).text, 'Go');
    await set({ ...PHONE });
    const click = (target: string) => call('browser_interact', { action: 'click', ref: target });
    expect((await click(ref)).errorCode).toBe('REOBSERVE_REQUIRED');
    const fresh = refFor((await call('browser_snapshot')).text, 'Go');
    expect(fresh).not.toBe(ref);
    expect((await click(ref)).errorCode).toBe('STALE_REF');
    expect((await click(fresh)).ok).toBe(true);
    // The user's own change moves the page just the same.
    tab.pickDevice(IPAD);
    expect((await click(fresh)).errorCode).toBe('REOBSERVE_REQUIRED');
  });

  test('is refused during takeover and credential fill without reaching the host', async () => {
    const { tab, service, call, fail } = setup();
    const field = tab.add(2, new FakeElement('INPUT', 'password', 'textbox', 'Password'));
    const { text } = await call('browser_snapshot');
    let release: (value: 'canceled') => void = () => undefined;
    tab.onPrompt = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const filling = call('browser_request_credential_fill', {
      targetRef: refFor(text, field.name),
      fieldKind: 'password',
      reason: 'sign in',
    });
    while (tab.prompts.length === 0) await Bun.sleep(1);
    let calls = tab.calls.length;
    expect(await fail(PHONE)).toBe('CREDENTIAL_FILL_ACTIVE');
    expect(tab.calls.length).toBe(calls);
    release('canceled');
    await filling;

    service.handleControlAction('preview-1', 'take_over');
    calls = tab.calls.length;
    expect(await fail(PHONE)).toBe('USER_TAKEN_OVER');
    expect(tab.calls.length).toBe(calls);
    expect(tab.deviceWrites).toEqual([]);
  });

  test('Stop restores the device from before the first change, touch included', async () => {
    for (const before of [IPAD, null]) {
      const { tab, service, set } = setup(before);
      await set(PHONE);
      await set({ mode: 'custom', width: 500 });
      service.endTurn('thread-1', 'turn-1');
      await settle();
      expect(tab.device).toMatchObject({ viewportWidth: 500 });
      service.handleControlAction('preview-1', 'stop');
      await settle();
      expect(tab.device).toEqual(before);
    }
  });

  test('Stop restores a change whose action a takeover cut short', async () => {
    const { tab, service, fail } = setup(IPAD);
    let release: () => void = () => undefined;
    tab.beforeDevice = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const running = fail(PHONE);
    await settle();
    // The host accepted this write before it learned about the takeover.
    tab.beforeDevice = () => undefined;
    const controls = tab.controls.splice(0);
    release();
    await Promise.resolve();
    await Promise.resolve();
    service.handleControlAction('preview-1', 'take_over');
    expect(await running).toBe('USER_TAKEN_OVER');
    expect(controls.length).toBeGreaterThan(0);
    await settle();
    expect(tab.device).toMatchObject({ presetId: PHONE.presetId });
    service.handleControlAction('preview-1', 'stop');
    await settle();
    expect(tab.device).toEqual(IPAD);
  });

  test('a device the user picks after a takeover survives Stop and reset', async () => {
    const laptop = preset('laptop');
    for (const end of ['stop', 'reset'] as const) {
      const { tab, service, set } = setup(IPAD);
      await set(PHONE);
      service.handleControlAction('preview-1', 'take_over');
      tab.pickDevice(laptop);
      if (end === 'stop') service.handleControlAction('preview-1', 'stop');
      else {
        service.handleControlAction('preview-1', 'hand_back');
        expect((await set({ mode: 'reset' })).applied).toEqual(laptop);
      }
      await settle();
      expect(tab.device).toEqual(laptop);
    }
  });

  test('a user pick between read and write is kept as the device to restore', async () => {
    const { tab, service, set } = setup();
    let raced = false;
    tab.beforeDevice = () => {
      if (!raced) tab.pickDevice(IPAD);
      raced = true;
    };
    expect((await set(PHONE)).applied).toMatchObject({ presetId: PHONE.presetId });
    service.handleControlAction('preview-1', 'stop');
    await settle();
    expect(tab.device).toEqual(IPAD);
  });

  test('reset puts the previous device back and leaves nothing for Stop to undo', async () => {
    const { tab, service, set } = setup(IPAD);
    await set(PHONE);
    expect((await set({ mode: 'reset' })).applied).toEqual(IPAD);
    const writes = tab.deviceWrites.length;
    service.handleControlAction('preview-1', 'stop');
    await settle();
    expect(tab.deviceWrites.length).toBe(writes);
  });

  test("reset leaves the user's device alone when the agent changed nothing", async () => {
    const { tab, service, set } = setup(IPAD);
    expect(await set({ mode: 'reset', reload: true })).toMatchObject({
      applied: IPAD,
      requiresReload: false,
    });
    service.handleControlAction('preview-1', 'stop');
    await settle();
    expect(tab.deviceWrites).toEqual([]);
    expect(tab.device).toEqual(IPAD);
  });

  test('deleting the chat restores the device and frees the tab, also after a takeover', async () => {
    for (const takenOver of [false, true]) {
      const { tab, service, set } = setup(IPAD);
      await set(PHONE);
      if (takenOver) service.handleControlAction('preview-1', 'take_over');
      await service.closeSession('thread-1');
      await settle();
      expect(tab.device).toEqual(IPAD);
      const next = await service.callTool(
        caller({ sessionId: 'thread-2', turnId: 'turn-2' }),
        'browser_snapshot',
        {},
      );
      expect(next.ok, next.text).toBe(true);
    }
  });

  test('requiresReload covers mobile, touch and user agent, not size, rotation or DPR', async () => {
    const { tab, set } = setup();
    const reloads = () => tab.calls.filter(({ method }) => method === 'Page.reload').length;
    const base = { mode: 'custom', width: 400, height: 800 };
    expect((await set(base)).requiresReload).toBe(false);
    for (const tweak of [{ width: 500 }, { orientation: 'landscape' }, { deviceScaleFactor: 3 }]) {
      expect((await set({ mode: 'custom', ...tweak, reload: true })).requiresReload).toBe(false);
    }
    for (const change of [{ isMobile: true }, { hasTouch: true }, { userAgent: 'Bot' }]) {
      expect((await set({ mode: 'custom', ...change })).requiresReload).toBe(true);
    }
    expect(reloads()).toBe(0);
    tab.before = (method) => {
      if (method === 'Page.reload') setTimeout(() => tab.emit('Page.loadEventFired'), 1);
    };
    expect((await set({ mode: 'reset', reload: true })).requiresReload).toBe(true);
    expect(reloads()).toBe(1);
  });

  test('custom inherits from a device and needs a size without one', async () => {
    const { tab, set, fail } = setup();
    expect(await fail({ mode: 'custom', width: 400 })).toBe('INVALID_ARGUMENTS');
    expect(await fail({ mode: 'preset', presetId: 'nokia-3310' })).toBe('INVALID_ARGUMENTS');
    expect(await fail({ mode: 'preset' })).toBe('INVALID_ARGUMENTS');
    expect(await fail({ mode: 'custom', width: 400, height: 800, userAgent: 'a\r\nX: y' })).toBe(
      'INVALID_ARGUMENTS',
    );
    expect(tab.deviceWrites).toEqual([]);
    await set(PHONE);
    const { applied } = await set({ mode: 'custom', orientation: 'landscape' });
    expect(applied).toMatchObject({
      presetId: 'custom',
      viewportWidth: 844,
      viewportHeight: 390,
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: expect.stringContaining('iPhone'),
    });
  });

  test('sizes and pixel ratio are clamped', () => {
    const parse = (width: number, deviceScaleFactor: number) =>
      browserSetViewportInputSchema.parse({ mode: 'custom', width, height: 1, deviceScaleFactor });
    expect(parse(99_999, 9)).toMatchObject({ width: 4096, height: 240, deviceScaleFactor: 4 });
    expect(parse(-5, 0)).toMatchObject({ width: 240, height: 240, deviceScaleFactor: 1 });
  });
});
