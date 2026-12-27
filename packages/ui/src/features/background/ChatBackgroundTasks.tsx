import type { JSX } from '@solidjs/web';
import type { BackgroundCommandState } from '@usagii/shared';
import { createEffect } from 'solid-js';
import { useAppRpc } from '../../lib/app-rpc';
import { createSyncedSignal } from '../../lib/sync-signal';
import { spawnToast, usePrimitiveTranslate } from '../../primitives/shared';
import { type BackgroundCommand, BackgroundTasksPill } from './BackgroundTasksPill';

/** The open chat's background tasks, followed live from the engine. */
export function ChatBackgroundTasks(props: { readonly threadId: string | null }): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const [state, setState] = createSyncedSignal<{
    readonly threadId: string;
    readonly commands: readonly BackgroundCommandState[];
  } | null>(null);
  const commands = () => {
    const current = state();
    return current && current.threadId === props.threadId ? current.commands : [];
  };

  createEffect(
    () => props.threadId,
    (threadId) => {
      if (!threadId) return;
      let events = 0;
      let closed = false;
      const load = async (): Promise<void> => {
        const before = events;
        const listed = await rpc.call('background.list', { threadId }).catch(() => null);
        // An event that came in meanwhile is newer than this answer.
        if (listed && !closed && before === events) setState({ threadId, ...listed });
      };
      const stops = [
        rpc.on('background.changed', (change) => {
          if (change.threadId !== threadId) return;
          events += 1;
          setState(change);
        }),
        rpc.onReconnect(() => void load()),
      ];
      void load();
      return () => {
        closed = true;
        for (const stop of stops) stop();
      };
    },
  );

  const stop = (command: BackgroundCommand): void => {
    const threadId = props.threadId;
    if (!threadId) return;
    rpc
      .call('background.stop', { threadId, id: command.id })
      .catch(() => spawnToast('error', t('chat.background.stopFailed')));
  };

  return <BackgroundTasksPill commands={commands()} onStop={stop} />;
}
