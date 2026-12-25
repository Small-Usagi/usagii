import type { PushFrameBus } from './push-bus';
import { ENGINE_RECONNECTED_EVENT, type EngineTransport, type PayloadOf } from './transport';

export interface SubagentSessionIpc {
  listSubagents(threadId: string, turnId?: string): Promise<PayloadOf<'subagent.list.result'>>;
  abortSubagent(threadId: string, runId: string): Promise<PayloadOf<'subagent.abort.result'>>;
  getSubagentSettings(): Promise<PayloadOf<'subagents.settings.result'>>;
  setSubagentSettings(
    settings: PayloadOf<'subagents.settings.set'>['settings'],
  ): Promise<PayloadOf<'subagents.settings.result'>>;
  subscribeSubagent?(listener: (payload: PayloadOf<'subagent.update'>) => void): () => void;
  /** Runs `listener` each time the engine connection is re-established after a loss/restart. */
  onEngineReconnected?(listener: () => void): () => void;
}

/**
 * User-initiated subagent work: `/spawn:<role>` dispatch and the manual Sync Repo Agents flow
 * (`subagent.dispatch`, `subagents.repoAgents.scan` / `.import`). Scans happen only when called.
 */
export interface SubagentDispatchIpc {
  dispatchSubagent(
    threadId: string,
    profileId: string,
    task: string,
  ): Promise<PayloadOf<'subagent.dispatch.result'>>;
  scanRepoAgents(input: {
    readonly threadId?: string;
    readonly includeForeign?: boolean;
  }): Promise<PayloadOf<'subagents.repoAgents.scan.result'>>;
  importRepoAgents(
    profiles: PayloadOf<'subagents.repoAgents.import'>['profiles'],
  ): Promise<PayloadOf<'subagents.settings.result'>>;
}

export function createSubagentIpc(
  transport: EngineTransport,
  pushBus: PushFrameBus,
): SubagentSessionIpc & SubagentDispatchIpc {
  const { listen, request } = transport;

  return {
    listSubagents(threadId: string, turnId?: string): Promise<PayloadOf<'subagent.list.result'>> {
      return request(
        'subagent.list',
        { threadId, ...(turnId ? { turnId } : {}) },
        'subagent.list.result',
      );
    },

    abortSubagent(threadId: string, runId: string): Promise<PayloadOf<'subagent.abort.result'>> {
      return request('subagent.abort', { threadId, runId }, 'subagent.abort.result');
    },

    getSubagentSettings(): Promise<PayloadOf<'subagents.settings.result'>> {
      return request('subagents.settings.get', {}, 'subagents.settings.result');
    },

    setSubagentSettings(
      settings: PayloadOf<'subagents.settings.set'>['settings'],
    ): Promise<PayloadOf<'subagents.settings.result'>> {
      return request('subagents.settings.set', { settings }, 'subagents.settings.result');
    },

    dispatchSubagent(
      threadId: string,
      profileId: string,
      task: string,
    ): Promise<PayloadOf<'subagent.dispatch.result'>> {
      return request(
        'subagent.dispatch',
        { threadId, profileId, task },
        'subagent.dispatch.result',
      );
    },

    scanRepoAgents(input: {
      readonly threadId?: string;
      readonly includeForeign?: boolean;
    }): Promise<PayloadOf<'subagents.repoAgents.scan.result'>> {
      return request(
        'subagents.repoAgents.scan',
        {
          ...(input.threadId ? { threadId: input.threadId } : {}),
          ...(input.includeForeign !== undefined ? { includeForeign: input.includeForeign } : {}),
        },
        'subagents.repoAgents.scan.result',
      );
    },

    importRepoAgents(
      profiles: PayloadOf<'subagents.repoAgents.import'>['profiles'],
    ): Promise<PayloadOf<'subagents.settings.result'>> {
      return request('subagents.repoAgents.import', { profiles }, 'subagents.settings.result');
    },

    subscribeSubagent(listener: (payload: PayloadOf<'subagent.update'>) => void): () => void {
      return pushBus.subscribe('subagent.update', (msg) => {
        listener(msg.payload);
      });
    },

    onEngineReconnected(listener: () => void): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen(ENGINE_RECONNECTED_EVENT, () => {
        if (!disposed) listener();
      }).then(
        (fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  };
}
