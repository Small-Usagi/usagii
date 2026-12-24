import { describe, expect, test } from 'bun:test';
import { isParentOnlyBrowserTool } from '../src/orchestrator/tool-aliases';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import { BrowserControlLeaseManager } from '../src/preview/control-lease';
import { caller, FakeElement, FakeTab, openTab, refFor } from './helpers/fake-browser-tab';

function setup() {
  const tabs = new Map([
    ['preview-1', new FakeTab()],
    ['preview-2', new FakeTab()],
  ]);
  const service = new BrowserAgentService({
    connect: ({ tabId }) => (tabs.get(tabId) as FakeTab).host,
  });
  for (const [tabId, tab] of tabs) {
    tab.add(1, new FakeElement('BUTTON', '', 'button', `Go ${tabId}`));
    openTab(service, tabId);
  }
  service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
  return { service, one: tabs.get('preview-1') as FakeTab, two: tabs.get('preview-2') as FakeTab };
}

describe('BrowserControlLeaseManager', () => {
  test('the epoch only grows and takeover aborts the running action synchronously', async () => {
    const leases = new BrowserControlLeaseManager();
    leases.acquire('preview-1', 's', 'agent');
    const ticket = leases.enter('preview-1', 's');
    let reason: unknown;
    const run = leases.run(ticket, 'observe', async (signal) => {
      signal.addEventListener('abort', () => {
        reason = signal.reason;
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return 'page text';
    });
    expect(leases.takeOver('preview-1', 'user_input')).toBe(true);
    expect(reason).toBe('USER_TAKEN_OVER');
    expect(leases.get('preview-1')).toMatchObject({
      mode: 'human_takeover',
      dirtySinceSnapshot: true,
    });
    await expect(run).rejects.toMatchObject({ code: 'USER_TAKEN_OVER' });

    const epochs = [ticket.expectedEpoch, leases.get('preview-1')?.leaseEpoch ?? 0];
    leases.handBack('preview-1');
    epochs.push(leases.get('preview-1')?.leaseEpoch ?? 0);
    leases.stopControl('preview-1');
    epochs.push(leases.get('preview-1')?.leaseEpoch ?? 0);
    expect(epochs).toEqual([...new Set(epochs)].sort((a, b) => a - b));
    expect(() => leases.assertCurrent(ticket)).toThrow();
  });
});

describe('BrowserAgentService control', () => {
  test('rejects reads and writes during takeover, then needs a fresh snapshot', async () => {
    const { service, one } = setup();
    const { text } = await service.callTool(caller(), 'browser_snapshot', {});
    const ref = refFor(text, 'Go preview-1');
    one.emit('Usagii.humanInput', { kind: 'pointer' });
    const before = one.calls.length;
    for (const [tool, args] of [
      ['browser_snapshot', {}],
      ['browser_screenshot', {}],
      ['browser_interact', { action: 'click', ref }],
      ['browser_navigate', { url: 'https://example.com' }],
    ] as const) {
      expect((await service.callTool(caller(), tool, args)).errorCode).toBe('USER_TAKEN_OVER');
    }
    expect(one.calls.length).toBe(before);

    service.handleControlAction('preview-1', 'hand_back');
    const click = () => service.callTool(caller(), 'browser_interact', { action: 'click', ref });
    expect((await click()).errorCode).toBe('REOBSERVE_REQUIRED');
    const again = await service.callTool(caller(), 'browser_snapshot', {});
    // Takeover invalidated the old ref; the same element gets a new number.
    expect((await click()).errorCode).toBe('STALE_REF');
    const fresh = refFor(again.text, 'Go preview-1');
    expect(fresh).not.toBe(ref);
    const ok = await service.callTool(caller(), 'browser_interact', {
      action: 'click',
      ref: fresh,
    });
    expect(ok.ok).toBe(true);
  });

  test('switching the active tab does not redirect a pinned session', async () => {
    const { service, two } = setup();
    await service.callTool(caller(), 'browser_snapshot', {});
    service.handleHostTab({ state: 'activated', tabId: 'preview-2' });
    const next = await service.callTool(caller(), 'browser_snapshot', {});
    expect(next.text).toContain('Go preview-1');
    expect(two.calls).toHaveLength(0);
    const other = await service.callTool(caller(), 'browser_snapshot', { tabId: 'preview-2' });
    expect(other.errorCode).toBe('TAB_PINNED');
    const rival = caller({ sessionId: 'thread-2' });
    const busy = await service.callTool(rival, 'browser_snapshot', { tabId: 'preview-1' });
    expect(busy.errorCode).toBe('TAB_BUSY');
  });

  test('handing back after the turn ended leaves the tab idle', async () => {
    const { service } = setup();
    const who = caller();
    await service.callTool(who, 'browser_snapshot', {});
    service.handleControlAction('preview-1', 'take_over');
    service.endTurn(who.sessionId, who.turnId);
    expect(service.controlState().leases[0]?.mode).toBe('human_takeover');
    service.handleControlAction('preview-1', 'hand_back');
    expect(service.controlState().leases[0]?.mode).toBe('idle');
  });

  test('a turn end pauses control, and Stop refuses the rest of that turn only', async () => {
    const { service } = setup();
    await service.callTool(caller(), 'browser_snapshot', {});
    service.endTurn('thread-1', 'turn-1');
    expect(service.controlState().leases[0]?.mode).toBe('idle');
    const second = caller({ turnId: 'turn-2' });
    expect((await service.callTool(second, 'browser_snapshot', {})).ok).toBe(true);
    service.handleControlAction('preview-1', 'stop');
    const stopped = await service.callTool(second, 'browser_snapshot', {});
    expect(stopped.errorCode).toBe('CONTROL_STOPPED');
    service.endTurn('thread-1', 'turn-2');
    const third = await service.callTool(caller({ turnId: 'turn-3' }), 'browser_snapshot', {});
    expect(third.ok).toBe(true);
  });

  test('tabs of an earlier shell process are dropped when a new shell announces one', () => {
    const { service } = setup();
    service.handleHostTab({
      state: 'opened',
      tabId: 'preview-1',
      openedUrl: 'https://app.example/',
      pipeName: 'other-preview-1',
      attachNonce: 'nonce-new-shell',
    });
    expect(service.handleHostTab({ state: 'activated', tabId: 'preview-1' })).toBe(true);
    expect(service.handleHostTab({ state: 'activated', tabId: 'preview-2' })).toBe(false);
  });

  test('subagents and read-only turns can look but not act or ask for credentials', async () => {
    const { service } = setup();
    const acting = [
      'browser_navigate',
      'browser_interact',
      'browser_set_viewport',
      'browser_request_credential_fill',
      'browser_fallback_agent',
    ] as const;
    for (const tool of acting) {
      const sub = await service.callTool(caller({ isSubagent: true }), tool, {});
      expect(sub.errorCode).toBe('SUBAGENT_FORBIDDEN');
      const read = await service.callTool(caller({ readOnly: true }), tool, {});
      expect(read.errorCode).toBe('READ_ONLY');
      expect(isParentOnlyBrowserTool(`mcp__usagii-subagents__${tool}`)).toBe(true);
    }
    expect(isParentOnlyBrowserTool('browser_snapshot')).toBe(false);
    const look = await service.callTool(caller({ isSubagent: true }), 'browser_snapshot', {});
    expect(look.ok).toBe(true);
  });
});
