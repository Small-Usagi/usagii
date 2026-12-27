import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { BackgroundCommandState } from '@usagii/shared';
import { flush } from 'solid-js';
import { ChatBackgroundTasks } from '../src/features/background';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(cleanup);

const DEV: BackgroundCommandState = {
  id: 'cmd-1',
  command: 'bun run dev',
  status: 'running',
  startedAt: 1_000,
  output: ['ready'],
};
const settle = async (): Promise<void> => {
  await new Promise((done) => setTimeout(done, 0));
  flush();
};

describe('ChatBackgroundTasks', () => {
  test('shows the open chat commands, follows events and stops one', async () => {
    const calls: unknown[] = [];
    let push: (data: unknown) => void = () => {};
    const rpc = {
      call: async (method: string, params: { threadId: string }) => {
        calls.push([method, params]);
        if (method === 'background.stop') return { stopped: true };
        return { commands: params.threadId === 'chat-a' ? [DEV] : [] };
      },
      on: (_topic: string, listener: (data: never) => void) => {
        push = listener as typeof push;
        return () => {};
      },
      onReconnect: () => () => {},
    } as unknown as AppRpc;
    const [threadId, setThreadId] = createSyncedSignal<string | null>('chat-a');
    const view = render(() => (
      <AppRpcContext value={rpc}>
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <ChatBackgroundTasks threadId={threadId()} />
        </PrimitiveI18nProvider>
      </AppRpcContext>
    ));
    const pill = () => view.container.querySelector('[data-background-tasks]');
    expect(pill()).toBeNull();
    await settle();
    expect(pill()).not.toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'Background tasks: 1 running' }));
    fireEvent.click(view.getByRole('button', { name: 'Stop command' }));
    expect(calls.at(-1)).toEqual(['background.stop', { threadId: 'chat-a', id: 'cmd-1' }]);

    push({ threadId: 'chat-b', commands: [] });
    flush();
    expect(pill()).not.toBeNull();
    push({ threadId: 'chat-a', commands: [{ ...DEV, status: 'stopped', finishedAt: 2_000 }] });
    flush();
    expect(view.getByRole('button', { name: 'Background tasks: 1 finished' })).toBeTruthy();

    setThreadId('chat-b');
    flush();
    expect(pill()).toBeNull();
  });
});
