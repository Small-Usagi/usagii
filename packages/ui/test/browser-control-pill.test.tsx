import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { BrowserControlLeaseState } from '@usagii/shared';
import { flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { type BrowserControlPort, createBrowserControl } from '../src/lib/browser-control';
import { createPreviewHistory } from '../src/lib/preview-history';
import { createPreviewSession } from '../src/lib/preview-session';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { BrowserPreviewPanel } from '../src/pages/BrowserPreviewPanel';
import {
  BrowserControlPill,
  type BrowserControlPillStatus,
  WebView2Surface,
} from '../src/primitives/webview-surface';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.instantMotion;
});

const labels = {
  group: 'Browser control',
  agent: 'Agent in control',
  human: 'You have control',
  credential: 'Credential prompt',
  takeOver: 'Take over',
  handBack: 'Hand back',
  stop: 'Stop',
};

function lease(
  mode: BrowserControlLeaseState['mode'],
  leaseEpoch = 1,
  tabId = 'preview-1',
): BrowserControlLeaseState {
  return { tabId, mode, leaseEpoch, ownerLabel: 'Fix login' };
}

function createPort() {
  let push: (state: { leases: BrowserControlLeaseState[] }) => void = () => undefined;
  let status: (next: 'online' | 'reconnecting') => void = () => undefined;
  const actions: string[] = [];
  const replies: Array<(state: { leases: BrowserControlLeaseState[] }) => void> = [];
  const port: BrowserControlPort = {
    getBrowserControl: () => new Promise((resolve) => replies.push(resolve)),
    browserControlAction: async (tabId, action) => {
      actions.push(`${tabId}:${action}`);
      return new Promise(() => undefined);
    },
    subscribeBrowserControl: (listener) => {
      push = listener;
      return () => {
        push = () => undefined;
      };
    },
    subscribeEngineStatus: (listener) => {
      status = listener;
      return () => undefined;
    },
  };
  return {
    port,
    actions,
    replies,
    push: (...leases: BrowserControlLeaseState[]) => {
      push({ leases });
      flush();
    },
    status: (next: 'online' | 'reconnecting') => {
      status(next);
      flush();
    },
  };
}

describe('BrowserControlPill', () => {
  test('swaps Take over for Hand back in place and reports each action', () => {
    const [status, setStatus] = createSyncedSignal<BrowserControlPillStatus>('agent');
    const calls: string[] = [];
    const view = render(() => (
      <BrowserControlPill
        status={status()}
        labels={labels}
        ownerLabel="Fix login"
        onTakeOver={() => calls.push('take')}
        onHandBack={() => calls.push('back')}
        onStop={() => calls.push('stop')}
      />
    ));
    const spinner = () => view.container.querySelector('.ura-orbital-spinner');
    expect(view.getByRole('status').textContent).toBe('Agent in control');
    expect(view.container.querySelector('[data-tooltip*="Fix login"]')).not.toBeNull();
    expect(spinner()?.getAttribute('data-active')).toBe('true');
    const hand = view.getByRole('button', { name: 'Take over' });
    fireEvent.click(hand);

    setStatus('human');
    flush();
    expect(view.getByRole('status').textContent).toBe('You have control');
    expect(spinner()?.getAttribute('data-active')).toBe('false');
    const back = view.getByRole('button', { name: 'Hand back' });
    expect(back).toBe(hand);
    expect(view.queryByRole('button', { name: 'Take over' })).toBeNull();
    fireEvent.click(back);
    fireEvent.click(view.getByRole('button', { name: 'Stop' }));
    expect(calls).toEqual(['take', 'back', 'stop']);

    setStatus('credential');
    flush();
    expect(view.getByRole('status').textContent).toBe('Credential prompt');
    expect(view.getByRole('button', { name: 'Take over' })).toBeTruthy();
  });

  test('keeps its status for screen readers in a compact pane', () => {
    const view = render(() => (
      <BrowserControlPill
        compact
        status="agent"
        labels={labels}
        onTakeOver={() => undefined}
        onHandBack={() => undefined}
        onStop={() => undefined}
      />
    ));
    expect(view.getByRole('status').classList.contains('sr-only')).toBe(true);
    expect(view.getByRole('status').textContent).toBe('Agent in control');
  });

  test('pill, frame and orbit stop moving under instant motion and reduced motion', async () => {
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const rule = (selector: RegExp) => css.match(selector)?.[1] ?? '';
    const still = rule(
      /:is\(\[data-instant-motion="true"\], \[data-reduced-motion="true"\]\)\s+:is\(\.ura-browser-control, \.ura-webview-frame\) \{([^}]*)\}/,
    );
    expect(still).toContain('animation: none');
    expect(still).toContain('transition: none');
    expect(
      rule(
        /\[data-instant-motion="true"\][^{}]*\.ura-browser-control\s+:is\(\.ura-orbital-arc[^{]*\{([^}]*)\}/,
      ),
    ).toContain('animation: none');
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s+\.ura-browser-control,\s+\.ura-webview-frame \{\s+animation: none;/,
    );
  });
});

describe('WebView2Surface frameTone', () => {
  test('recolours a permanent frame around the slot without touching the slot', () => {
    const [tone, setTone] = createSyncedSignal<'idle' | 'active'>('idle');
    const view = render(() => (
      <WebView2Surface
        surfaceId="framed"
        targetLabel={null}
        active={false}
        frameTone={tone()}
        frameRadii={{ bl: 15, br: 0 }}
      />
    ));
    const slot = view.container.querySelector('[data-webview2-surface="framed"]');
    const frame = view.container.querySelector<HTMLElement>('.ura-webview-frame');
    expect(slot?.parentElement).toBe(frame as HTMLElement);
    expect(frame?.getAttribute('data-frame-tone')).toBe('idle');
    expect(frame?.style.borderBottomLeftRadius).toBe('15px');
    const slotBefore = slot?.outerHTML;
    setTone('active');
    flush();
    expect(frame?.getAttribute('data-frame-tone')).toBe('active');
    expect(view.container.querySelector('[data-webview2-surface="framed"]')).toBe(slot);
    expect(slot?.outerHTML).toBe(slotBefore as string);
  });

  test('draws no frame unless asked, and only the colour depends on the tone', async () => {
    const view = render(() => (
      <WebView2Surface surfaceId="plain" targetLabel={null} active={false} />
    ));
    expect(view.container.querySelector('.ura-webview-frame')).toBeNull();
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const active = css.match(/\.ura-webview-frame\[data-frame-tone="active"\] \{([^}]*)\}/)?.[1];
    expect(active?.trim()).toBe('border-color: var(--ura-accent-solid);');
  });
});

describe('createBrowserControl', () => {
  test('a push wins over an older reply, and a lost engine clears the state', async () => {
    const fake = createPort();
    const control = createBrowserControl(fake.port);
    fake.push(lease('human_takeover', 5));
    fake.replies[0]?.({ leases: [lease('agent', 4)] });
    await Promise.resolve();
    await Promise.resolve();
    expect(control.leaseFor('preview-1')?.mode).toBe('human_takeover');
    expect(control.leaseFor('preview-2')).toBeUndefined();
    expect(control.leaseFor(null)).toBeUndefined();

    fake.status('reconnecting');
    expect(control.leaseFor('preview-1')).toBeUndefined();
    fake.status('online');
    fake.replies[1]?.({ leases: [lease('agent', 1)] });
    await Promise.resolve();
    await Promise.resolve();
    expect(control.leaseFor('preview-1')?.mode).toBe('agent');

    control.dispose();
    fake.push();
    expect(control.leaseFor('preview-1')?.mode).toBe('agent');
  });
});

describe('BrowserPreviewPanel control', () => {
  test('shows the pill outside the surface, only for a controlled active tab', async () => {
    const tabs = createRecordingPreviewTabIpc(({ cmd }) =>
      cmd === 'tab_list'
        ? {
            tabs: [
              {
                tabId: 'preview-1',
                label: 'preview-1',
                url: 'http://localhost:3000/',
                title: 'App',
                faviconUrl: null,
                generation: 0,
                loading: false,
                canGoBack: false,
                canGoForward: false,
              },
            ],
            activeTabId: 'preview-1',
          }
        : undefined,
    );
    const tabSession = createPreviewTabSession({ ipc: tabs.port as never });
    await tabSession.loadTabs();
    const fake = createPort();
    const control = createBrowserControl(fake.port);
    const session = createPreviewSession({
      ipc: { getStatus: mock(async () => Promise.reject(new Error('unused'))) } as never,
    });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <BrowserPreviewPanel
          session={session}
          locale="en"
          chrome={{
            session: tabSession,
            history: createPreviewHistory({
              projectId: 'pill',
              storage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined,
              },
            }),
            control,
            findOpen: false,
            onOpenFind: () => undefined,
            onCloseFind: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));
    const pill = () => view.queryByRole('group', { name: 'Browser control' });
    const tone = () =>
      view.container.querySelector('.ura-webview-frame')?.getAttribute('data-frame-tone');
    expect(pill()).toBeNull();
    expect(tone()).toBe('idle');

    fake.push(lease('agent', 1, 'preview-2'));
    expect(pill()).toBeNull();

    fake.push(lease('agent'));
    expect(pill()).not.toBeNull();
    expect(pill()?.closest('[data-browser-chrome="true"]')).not.toBeNull();
    expect(pill()?.closest('[data-webview2-surface]')).toBeNull();
    expect(tone()).toBe('active');
    fireEvent.click(view.getByRole('button', { name: 'Take over' }));

    fake.push(lease('human_takeover', 2));
    expect(tone()).toBe('idle');
    fireEvent.click(view.getByRole('button', { name: 'Hand back to agent' }));
    fake.push(lease('credential_fill', 3));
    expect(tone()).toBe('active');
    fireEvent.click(view.getByRole('button', { name: 'Stop agent' }));
    expect(fake.actions).toEqual(['preview-1:take_over', 'preview-1:hand_back', 'preview-1:stop']);

    // Between turns the engine reports the tab idle.
    fake.push(lease('idle', 4));
    expect(pill()).toBeNull();
    expect(tone()).toBe('idle');
    control.dispose();
    tabSession.dispose();
  });
});
