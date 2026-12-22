import { describe, expect, test } from 'bun:test';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import { diffSnapshots, InteractiveRefTable } from '../src/preview/interactive-refs';
import { caller, FakeElement, FakeTab, openTab, refFor } from './helpers/fake-browser-tab';

const node = (id: number, role: string, name: string, value = '') => ({
  backendDOMNodeId: id,
  role: { value: role },
  name: { value: name },
  value: { value },
});
const tree = (...nodes: ReturnType<typeof node>[]) => [
  { frameId: 'main', origin: 'https://a.example', nodes },
];

describe('InteractiveRefTable', () => {
  test('renders compact refs, keeps them for live nodes and never reuses a number', () => {
    const table = new InteractiveRefTable();
    const first = table.render(
      tree(node(1, 'button', 'Sign in'), node(2, 'textbox', 'Email'), node(3, 'generic', 'noise')),
      () => false,
    );
    expect(first).toBe('@e1 [button] "Sign in"\n@e2 [textbox] "Email"');
    table.render(tree(node(2, 'textbox', 'Email'), node(9, 'link', 'Help')), () => false);
    expect(() => table.resolve('@e1')).toThrow();
    expect(table.resolve('@e2')).toMatchObject({ backendNodeId: 2, frameId: 'main' });
    expect(table.resolve('@e3').name).toBe('Help');
    table.invalidate();
    expect(() => table.resolve('@e2')).toThrow();
  });

  test('redacts tainted values and masked fields, including their length', () => {
    const text = new InteractiveRefTable().render(
      tree(node(1, 'textbox', 'Token', 'abc'), node(2, 'textbox', 'Password', '•••••')),
      (_frame, id) => id === 1,
    );
    expect(text.match(/value=\[REDACTED\]/g)).toHaveLength(2);
    expect(text).not.toMatch(/abc|•/);
  });

  test('diffSnapshots marks added, removed and changed elements', () => {
    const before = '[heading] "A"\n@e1 [button] "Go"\n@e2 [link] "Old"';
    const after = '[heading] "A"\n@e1 [button] "Go" disabled\n@e3 [link] "New"';
    expect(diffSnapshots(before, after).split('\n').sort()).toEqual([
      '+ @e3 [link] "New"',
      '- @e2 [link] "Old"',
      '~ @e1 [button] "Go" disabled',
    ]);
    expect(diffSnapshots(after, after)).toBe('');
  });
});

describe('snapshot diff and screenshots', () => {
  async function setup() {
    const tab = new FakeTab();
    tab.add(1, new FakeElement('BUTTON', '', 'button', 'Go'));
    const service = new BrowserAgentService({ connect: () => tab.host });
    openTab(service, 'preview-1');
    service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
    const snap = (args = {}) => service.callTool(caller(), 'browser_snapshot', args);
    const shoot = (args = {}) => service.callTool(caller(), 'browser_screenshot', args);
    return { tab, service, snap, shoot };
  }

  test('diff returns only changes and resets on navigation and takeover', async () => {
    const { tab, service, snap } = await setup();
    expect((await snap({ diff: true })).text).toContain('No earlier snapshot');
    tab.add(2, new FakeElement('A', '', 'link', 'Help'));
    const diff = (await snap({ diff: true })).text;
    expect(diff).toContain('+ @e2 [link] "Help"');
    expect(diff).not.toContain('"Go"');
    expect((await snap({ diff: true })).text).toContain('(no changes)');
    tab.navigate('https://app.example/next');
    expect((await snap({ diff: true })).text).toContain('No earlier snapshot');
    tab.emit('Usagii.humanInput');
    service.handleControlAction('preview-1', 'hand_back');
    expect((await snap({ diff: true })).text).toContain('No earlier snapshot');
  });

  test('navigation makes old refs stale', async () => {
    const { tab, service, snap } = await setup();
    const ref = refFor((await snap()).text, 'Go');
    tab.navigate('https://app.example/next');
    const click = await service.callTool(caller(), 'browser_interact', { action: 'click', ref });
    expect(click.errorCode).toBe('STALE_REF');
  });

  test('annotate draws current refs and removes them, also when the capture fails', async () => {
    const { tab, snap, shoot } = await setup();
    await snap();
    let drawn: string[] = [];
    tab.before = (method) => {
      if (method === 'Page.captureScreenshot') drawn = [...tab.boxes];
    };
    const shot = await shoot({ annotate: true });
    expect(shot.image).toEqual({ mimeType: 'image/jpeg', data: 'aW1n' });
    expect(drawn).toEqual(['Go:@e1']);
    expect(tab.boxes).toEqual([]);

    tab.before = (method) => {
      if (method !== 'Page.captureScreenshot') return;
      tab.emit('Usagii.humanInput');
      throw new Error('capture failed');
    };
    expect((await shoot({ annotate: true })).errorCode).toBe('USER_TAKEN_OVER');
    expect(tab.boxes).toEqual([]);
  });

  test('a plain screenshot draws nothing and fullPage is bounded', async () => {
    const { tab, shoot } = await setup();
    let drawn = -1;
    tab.before = (method) => {
      if (method === 'Page.captureScreenshot') drawn = tab.boxes.length;
    };
    await shoot({ fullPage: true });
    expect(drawn).toBe(0);
    const call = tab.calls.find(({ method }) => method === 'Page.captureScreenshot');
    expect(call?.params).toMatchObject({ captureBeyondViewport: true, clip: { height: 10_000 } });
  });
});
