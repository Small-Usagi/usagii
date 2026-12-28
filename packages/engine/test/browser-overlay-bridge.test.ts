import { describe, expect, test } from 'bun:test';
import type { Message } from '@usagii/shared';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import { caller, FakeElement, FakeTab, openTab, refFor } from './helpers/fake-browser-tab';

describe('page overlays while an agent works in the tab', () => {
  test('an action in a parked tab sends one fresh picture, and menus stay out of the page', async () => {
    const tab = new FakeTab();
    tab.add(1, new FakeElement('BUTTON', '', 'button', 'Go'));
    const service = new BrowserAgentService({ connect: () => tab.host });
    const frames: Message[] = [];
    service.subscribePush((message) => {
      if (message.type === 'browser.overlay.frame') frames.push(message);
    });
    openTab(service, 'preview-1');
    service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
    const click = async () => {
      const ref = refFor((await service.callTool(caller(), 'browser_snapshot', {})).text, 'Go');
      await service.callTool(caller(), 'browser_interact', { action: 'click', ref });
      await Bun.sleep(5);
    };

    await click();
    expect(frames).toHaveLength(0);
    expect((await service.overlays.probePageState('preview-1')).cdpReady).toBe(false);

    service.overlays.setTabParked('preview-1', true);
    await click();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.payload).toEqual({
      tabId: 'preview-1',
      mimeType: 'image/jpeg',
      data: 'aW1n',
    });

    service.overlays.setTabParked('preview-1', false);
    await click();
    expect(frames).toHaveLength(1);
  });
});
