import { describe, expect, test } from 'bun:test';
import {
  applyDeviceWithContextPort,
  computeMixedDpiMetrics,
  DEVICE_PRESETS,
  type EmulationContextPort,
  getDevicePreset,
  requiresContextRecreation,
  rotateDeviceDescriptor,
} from '../src/preview/device-presets';
import {
  isAllowedPreviewOrigin,
  isLoopbackDebugEndpoint,
  PreviewTargetRegistry,
} from '../src/preview/target-registry';
import {
  attachPreviewTarget,
  isAllowedPreviewTarget,
  PREVIEW_AUTOMATION_ENABLED,
  PreviewIsolationError,
} from '../src/spikes/preview-attach';

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
      return err.code;
    }
    throw err;
  }
}

describe('Native preview isolation guard (R10, AC8)', () => {
  test('preview automation is disabled by default while verdict is blocked', () => {
    expect(PREVIEW_AUTOMATION_ENABLED).toBe(false);
  });

  test('attachPreviewTarget fails closed with automation_blocked when disabled', async () => {
    await expect(
      attachPreviewTarget({
        cdpEndpoint: 'http://127.0.0.1:9222',
        targetUrl: 'http://127.0.0.1:3000/',
      }),
    ).rejects.toThrow(PreviewIsolationError);

    try {
      await attachPreviewTarget({
        cdpEndpoint: 'http://127.0.0.1:9222',
        targetUrl: 'http://127.0.0.1:3000/',
      });
    } catch (error) {
      expect(error).toBeInstanceOf(PreviewIsolationError);
      if (error instanceof PreviewIsolationError) {
        expect(error.code).toBe('automation_blocked');
      }
    }
  });

  test('isAllowedPreviewTarget refuses trusted shell origins and allows ordinary preview URLs', () => {
    expect(isAllowedPreviewTarget('http://tauri.localhost/')).toBe(false);
    expect(isAllowedPreviewTarget('https://tauri.localhost/index.html')).toBe(false);
    expect(isAllowedPreviewTarget('tauri://localhost/')).toBe(false);
    expect(isAllowedPreviewTarget('http://localhost:1420/')).toBe(false);
    expect(isAllowedPreviewTarget('http://127.0.0.1:1420/')).toBe(false);
    expect(isAllowedPreviewTarget('http://127.0.0.1:3000/app')).toBe(true);
    expect(isAllowedPreviewTarget('http://localhost:5173/')).toBe(true);
  });

  test('rejects trusted-shell target URLs even when enabled override is passed in tests', async () => {
    await expect(
      attachPreviewTarget(
        {
          cdpEndpoint: 'http://127.0.0.1:9222',
          targetUrl: 'http://tauri.localhost/',
        },
        { enabledOverride: true },
      ),
    ).rejects.toMatchObject({
      name: 'PreviewIsolationError',
      code: 'forbidden_target',
    });
  });
});

describe('Device presets, context recreation and mixed-DPI metrics', () => {
  test('ships desktop, tablet and mobile presets with honest non-device certification notices', () => {
    expect(DEVICE_PRESETS.length).toBeGreaterThanOrEqual(6);

    const desktop = getDevicePreset('desktop-1280');
    expect(desktop.viewportWidth).toBe(1280);
    expect(desktop.isMobile).toBe(false);
    expect(desktop.hasTouch).toBe(false);

    for (const id of ['android-pixel-emulated', 'ios-iphone-emulated']) {
      const mobile = getDevicePreset(id);
      expect(mobile.isMobile).toBe(true);
      expect(mobile.hasTouch).toBe(true);
      expect(mobile.deviceScaleFactor).toBeGreaterThanOrEqual(2);
      expect(mobile.certificationNotice).toBe('emulated_not_real_device');
    }
  });

  test('rotation swaps viewport dimensions and orientation while preserving DPR, UA and touch flags', () => {
    const portrait = getDevicePreset('android-pixel-emulated');
    const landscape = rotateDeviceDescriptor(portrait);
    expect(landscape.orientation).toBe('landscape');
    expect(landscape.viewportWidth).toBe(portrait.viewportHeight);
    expect(landscape.viewportHeight).toBe(portrait.viewportWidth);
    expect(landscape.deviceScaleFactor).toBe(portrait.deviceScaleFactor);
    expect(landscape.userAgent).toBe(portrait.userAgent);
    expect(landscape.hasTouch).toBe(portrait.hasTouch);
    expect(landscape.isMobile).toBe(portrait.isMobile);
  });

  test('recreates context when mobile/touch/UA/DPR change, reuses context on orientation/viewport resize', async () => {
    const desktop = getDevicePreset('desktop-1280');
    const desktopHidpi = getDevicePreset('desktop-1440-hidpi');
    const mobile = getDevicePreset('android-pixel-emulated');
    const mobileLandscape = rotateDeviceDescriptor(mobile);

    expect(requiresContextRecreation(null, desktop)).toBe(true);
    expect(requiresContextRecreation(desktop, { ...desktop, viewportWidth: 1024 })).toBe(false);
    expect(requiresContextRecreation(mobile, mobileLandscape)).toBe(false);
    expect(requiresContextRecreation(desktop, desktopHidpi)).toBe(true);
    expect(requiresContextRecreation(desktop, mobile)).toBe(true);

    const log: string[] = [];
    let seq = 0;
    const port: EmulationContextPort = {
      async createContext(d) {
        const contextId = `ctx-${++seq}`;
        log.push(`create:${contextId}:${d.presetId}`);
        return { contextId };
      },
      async resizeViewport(id, w, h) {
        log.push(`resize:${id}:${w}x${h}`);
      },
      async disposeContext(id) {
        log.push(`dispose:${id}`);
      },
    };

    const first = await applyDeviceWithContextPort(port, null, mobile);
    expect(first.recreated).toBe(true);

    const rotated = await applyDeviceWithContextPort(port, first, mobileLandscape);
    expect(rotated.recreated).toBe(false);
    expect(rotated.contextId).toBe(first.contextId);

    const switched = await applyDeviceWithContextPort(port, rotated, desktop);
    expect(switched.recreated).toBe(true);
    expect(switched.contextId).not.toBe(first.contextId);
    expect(log).toEqual([
      'create:ctx-1:android-pixel-emulated',
      `resize:ctx-1:${mobileLandscape.viewportWidth}x${mobileLandscape.viewportHeight}`,
      'dispose:ctx-1',
      'create:ctx-2:desktop-1280',
    ]);
  });

  test('computes mixed-DPI backing dimensions, effective scale and host ratio deterministically', () => {
    const metrics = computeMixedDpiMetrics({
      hostDpiScale: 1.5,
      targetDpr: 2,
      pageZoom: 1.25,
      viewportCss: { width: 800, height: 600 },
    });
    expect(metrics.effectiveScale).toBeCloseTo(2.5, 6);
    expect(metrics.backingPixelWidth).toBe(2000);
    expect(metrics.backingPixelHeight).toBe(1500);
    expect(metrics.hostToTargetRatio).toBeCloseTo(2 / 1.5, 6);
  });
});

describe('PreviewTargetRegistry isolation and exclusivity', () => {
  test('fails closed when WebView2 isolation verdict is blocked', () => {
    const registry = new PreviewTargetRegistry();
    expect(
      errorCode(() =>
        registry.registerIsolatedWebView2({
          targetId: 'preview-1',
          label: 'Preview',
          url: 'http://127.0.0.1:4173/',
          isolationVerdict: 'blocked',
          pipeName: '\\\\.\\pipe\\usagii-preview-test',
          attachNonce: 'nonce-12345678',
          blockingReasons: ['no_debug_port_false'],
        }),
      ),
    ).toBe('automation_blocked');
  });

  test('rejects unauthenticated loopback CDP endpoints and trusted-shell origins', () => {
    for (const forbidden of [
      'http://tauri.localhost/',
      'https://tauri.localhost/settings',
      'tauri://localhost/',
      'http://localhost:1420/',
      'http://127.0.0.1:1420/',
      'file:///C:/Windows/System32/cmd.exe',
      'javascript:alert(1)',
    ]) {
      expect(isAllowedPreviewOrigin(forbidden)).toBe(false);
    }
    expect(isAllowedPreviewOrigin('http://127.0.0.1:4173/')).toBe(true);
    expect(isAllowedPreviewOrigin('http://localhost:5173/app')).toBe(true);

    expect(isLoopbackDebugEndpoint('http://127.0.0.1:9222')).toBe(true);
    expect(isLoopbackDebugEndpoint('ws://localhost:9222/devtools/browser/1')).toBe(true);
    expect(isLoopbackDebugEndpoint('\\\\.\\pipe\\usagii-preview-broker-1')).toBe(false);

    const registry = new PreviewTargetRegistry();
    expect(
      errorCode(() =>
        registry.registerIsolatedWebView2({
          targetId: 'preview-bad-pipe',
          label: 'Preview',
          url: 'http://127.0.0.1:4173/',
          isolationVerdict: 'proven',
          pipeName: 'http://127.0.0.1:9222',
          attachNonce: 'nonce-12345678',
        }),
      ),
    ).toBe('unauthenticated_endpoint');

    expect(
      errorCode(() =>
        registry.registerIsolatedWebView2({
          targetId: 'preview-bad-url',
          label: 'Preview',
          url: 'http://tauri.localhost/',
          isolationVerdict: 'proven',
          pipeName: '\\\\.\\pipe\\usagii-preview-broker-1',
          attachNonce: 'nonce-12345678',
        }),
      ),
    ).toBe('forbidden_target');
  });

  test('enforces single exclusive attachment and releases on detach', () => {
    const registry = new PreviewTargetRegistry();
    registry.registerIsolatedWebView2({
      targetId: 'preview-1',
      label: 'Preview',
      url: 'http://127.0.0.1:4173/',
      isolationVerdict: 'proven',
      pipeName: '\\\\.\\pipe\\usagii-preview-broker-1',
      attachNonce: 'nonce-12345678',
    });

    const first = registry.attachExclusive('preview-1', 'playwright-runner-1');
    expect(first.targetId).toBe('preview-1');
    expect(first.ownerId).toBe('playwright-runner-1');

    expect(errorCode(() => registry.attachExclusive('preview-1', 'playwright-runner-2'))).toBe(
      'already_attached',
    );

    registry.detach('preview-1', 'playwright-runner-1');
    const second = registry.attachExclusive('preview-1', 'playwright-runner-2');
    expect(second.ownerId).toBe('playwright-runner-2');
    expect(registry.getTarget('preview-1')?.attachedBy).toBe('playwright-runner-2');
    expect(registry.listTargets()).toHaveLength(1);
    expect(errorCode(() => registry.detach('preview-1', 'other-owner'))).toBe('detach_denied');
    expect(errorCode(() => registry.attachExclusive('missing-id', 'owner'))).toBe('unknown_target');
    expect(errorCode(() => registry.detach('missing-id', 'owner'))).toBe('unknown_target');

    registry.unregister('preview-1');
    expect(registry.getTarget('preview-1')).toBeUndefined();
    expect(registry.listTargets()).toHaveLength(0);
  });

  test('pinned Chromium independent target uses disposable profile and refuses WebView2/real-device certification claims', () => {
    const registry = new PreviewTargetRegistry();

    expect(
      errorCode(() =>
        registry.registerIndependentChromium({
          targetId: 'chromium-1',
          label: 'Chromium fidelity',
          url: 'http://127.0.0.1:4173/',
          profileDir: 'C:\\temp\\usagii-m5-chromium-1',
          disposableProfile: false,
          browserBuild: '153.0.8010.12',
        }),
      ),
    ).toBe('non_disposable_profile');

    expect(
      errorCode(() =>
        registry.registerIndependentChromium({
          targetId: 'chromium-2',
          label: 'Chromium fidelity',
          url: 'http://127.0.0.1:4173/',
          profileDir: 'C:\\temp\\usagii-m5-chromium-2',
          disposableProfile: true,
          browserBuild: '153.0.8010.12',
          isWebView2Certification: true,
        }),
      ),
    ).toBe('invalid_certification_claim');

    const registered = registry.registerIndependentChromium({
      targetId: 'chromium-3',
      label: 'Chromium fidelity',
      url: 'http://127.0.0.1:4173/',
      profileDir: 'C:\\temp\\usagii-m5-chromium-3',
      disposableProfile: true,
      browserBuild: '153.0.8010.12',
    });
    expect(registered.certificationKind).toBe('independent_chromium_fidelity');
    expect(registered.isWebView2Certification).toBe(false);
    expect(registered.isRealDeviceCertification).toBe(false);
    expect(registered.disposableProfile).toBe(true);
  });
});
