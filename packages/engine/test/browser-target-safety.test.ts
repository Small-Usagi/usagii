import { describe, expect, test } from 'bun:test';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import { resolveClickablePoint } from '../src/preview/click-resolver';
import { IsolatedWorld } from '../src/preview/isolated-world';
import { allowedLoopbackFor, isAgentNavigationAllowed } from '../src/preview/navigation-guard';
import { caller, FakeElement, FakeTab, openTab } from './helpers/fake-browser-tab';

describe('resolveClickablePoint', () => {
  const setup = () => {
    const tab = new FakeTab();
    const button = tab.add(1, new FakeElement('BUTTON', '', 'button', 'Go'));
    const cover = new FakeElement('DIV', '', 'dialog', 'cookie');
    const resolve = () =>
      resolveClickablePoint(new IsolatedWorld(tab.host), tab.host, {
        frameId: 'main',
        backendNodeId: 1,
      });
    return { tab, button, cover, resolve };
  };

  test('uses the center when it is free, else another uncovered point', async () => {
    const { tab, cover, resolve } = setup();
    expect(await resolve()).toEqual({ x: 60, y: 25 });
    tab.hit = (x) => (x > 40 && x < 80 ? cover : null);
    const point = await resolve();
    expect(point.x < 40 || point.x > 80).toBe(true);
  });

  test('reports the covering element, and refuses disabled or removed targets', async () => {
    const { tab, button, cover, resolve } = setup();
    tab.hit = () => cover;
    await expect(resolve()).rejects.toMatchObject({
      code: 'ELEMENT_OCCLUDED',
      message: expect.stringContaining('<div> (role dialog)'),
    });
    tab.hit = () => null;
    button.disabled = true;
    await expect(resolve()).rejects.toMatchObject({ code: 'ELEMENT_NOT_ACTIONABLE' });
    tab.nodes.clear();
    await expect(resolve()).rejects.toMatchObject({ code: 'STALE_REF' });
  });
});

describe('localhost-pivot guard', () => {
  const allowed = allowedLoopbackFor([5173], 'http://127.0.0.1:3000/start');

  test('allows public pages, tracked dev servers and the opening loopback origin', () => {
    for (const url of [
      'https://accounts.example.com/oauth',
      'http://localhost:5173/x',
      'http://[::1]:5173/',
      'http://127.0.0.1:3000/callback?code=1',
    ]) {
      expect(isAgentNavigationAllowed(url, allowed)).toBe(true);
    }
  });

  test('blocks other local ports, private ranges, disguised addresses and other schemes', () => {
    for (const url of [
      'http://127.0.0.1:8080/',
      'http://localhost:3000/',
      'http://0.0.0.0:5173/',
      'http://2130706433:8080/',
      'http://0x7f.1:8080/',
      'http://[::ffff:127.0.0.1]:8080/',
      'http://localhost.:8080/',
      'http://a.localhost:8080/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest',
      'http://[fd00::1]/',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ]) {
      expect(isAgentNavigationAllowed(url, allowed)).toBe(false);
    }
    expect(allowedLoopbackFor([], 'http://192.168.1.5:80/')).toEqual([]);
  });

  test('a redirect into a private address blocks the tab until the agent leaves it', async () => {
    const tab = new FakeTab();
    const service = new BrowserAgentService({
      connect: () => tab.host,
      devServerPorts: () => [5173],
    });
    openTab(service, 'preview-1');
    service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
    await service.callTool(caller(), 'browser_snapshot', {});
    expect(tab.controls[0]).toBe('agent localhost:5173 127.0.0.1:5173 [::1]:5173');
    tab.navigate('http://127.0.0.1:9000/admin');
    const read = await service.callTool(caller(), 'browser_snapshot', {});
    expect(read.errorCode).toBe('NAVIGATION_BLOCKED');
    const go = await service.callTool(caller(), 'browser_navigate', {
      url: 'http://localhost:5173/',
    });
    expect(go.ok).toBe(true);
    expect((await service.callTool(caller(), 'browser_snapshot', {})).ok).toBe(true);
  });
});
