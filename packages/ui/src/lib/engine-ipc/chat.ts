import type {
  MessagePartDescriptor,
  PermissionLevel,
  ReasoningEffort,
  SendQueueMode,
  ThreadFilter,
} from '@usagii/shared';
import type { PushFrameBus } from './push-bus';
import {
  AppearanceIpcError,
  ENGINE_STATUS_EVENT,
  type EngineLinkStatus,
  type EngineTransport,
  type PayloadOf,
} from './transport';

export interface ChatSessionIpc {
  /** `side` opens an ephemeral side-chat thread (out of the list and search) beside `parentThreadId`. */
  createThread(
    title: string,
    options?: { readonly side?: { readonly parentThreadId: string | null } },
  ): Promise<PayloadOf<'thread.accepted'>>;
  listThreads(cursor?: string | null, limit?: number): Promise<PayloadOf<'thread.list.result'>>;
  /** `peek` reads rows only: it never resumes the thread's queued follow-ups. */
  openThread(
    threadId: string,
    afterSeq?: string | null,
    limit?: number,
    peek?: boolean,
  ): Promise<PayloadOf<'thread.snapshot'>>;
  sendTurn(input: {
    readonly threadId: string;
    readonly prompt: string;
    readonly presetId: string;
    readonly route: 'fake' | 'openrouter' | 'acp';
    readonly harnessId?: string | null;
    readonly parts?: readonly MessagePartDescriptor[];
    readonly modelId?: string;
    /** Custom endpoint (or openrouter) the model belongs to. */
    readonly providerId?: string;
    readonly effort?: ReasoningEffort;
    readonly permission?: PermissionLevel;
    readonly queueMode?: SendQueueMode;
    readonly renderMode?: 'auto' | 'cards' | 'text-only';
  }): Promise<PayloadOf<'thread.accepted'>>;
  stopTurn(threadId: string, turnId: string): Promise<PayloadOf<'thread.accepted'>>;
  /** `controls` replaces the settings the turn was sent with. */
  retryTurn(
    threadId: string,
    turnId: string,
    controls?: PayloadOf<'turn.retry'>['controls'],
  ): Promise<PayloadOf<'thread.accepted'>>;
  getTurnDisplay(
    threadId: string,
    turnId: string,
    afterByte: number,
    afterThoughtByte?: number,
  ): Promise<PayloadOf<'turn.display'>>;
  archiveThread(threadId: string, archived: boolean): Promise<PayloadOf<'thread.accepted'>>;
  /** Deletes a session (hidden from every list afterwards). Optional for test doubles. */
  deleteThread?(threadId: string): Promise<PayloadOf<'thread.accepted'>>;
  pinThread(threadId: string, pinned: boolean): Promise<PayloadOf<'thread.accepted'>>;
  setThreadFilter(filter: ThreadFilter): Promise<ThreadFilter>;
  getThreadFilter(): Promise<ThreadFilter>;
  searchThreads(text: string, limit?: number): Promise<PayloadOf<'search.result'>['hits']>;
  getMessageParts(
    threadId: string,
    turnId: string,
    afterOrdinal?: number,
  ): Promise<PayloadOf<'message.parts.result'>['parts']>;
  readAttachment(threadId: string, refId: string): Promise<PayloadOf<'attachment.result'>>;
  issueGrant(refId: string, scope?: 'read' | 'review'): Promise<PayloadOf<'attachment.result'>>;
  revokeGrant(refId: string): Promise<PayloadOf<'attachment.result'>>;
  getChecklist(threadId: string, turnId: string): Promise<PayloadOf<'checklist.result'>['items']>;
  toggleChecklist(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly itemId: string;
    readonly expectedRevision: number;
    readonly checked: boolean;
  }): Promise<
    | { readonly kind: 'accepted'; readonly payload: PayloadOf<'thread.accepted'> }
    | { readonly kind: 'stale'; readonly payload: PayloadOf<'checklist.stale'> }
  >;
  splitTurn(
    threadId: string,
    turnId: string,
    caretByte: number,
  ): Promise<PayloadOf<'turn.split.result'>>;
  putBlob(input: PayloadOf<'blob.put'>): Promise<PayloadOf<'blob.put.result'>>;
  getBlob(
    digest: string,
  ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentBase64: string }>>;
  /** On-demand fetch of a large tool output stored as a text blob (`outputRef` digest). */
  getTextBlob?(
    digest: string,
  ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentText: string }>>;
  listHarnesses(): Promise<PayloadOf<'harness.list.result'>['harnesses']>;
  upsertCustomHarness(
    input: PayloadOf<'harness.custom.upsert'>,
  ): Promise<PayloadOf<'harness.list.result'>['harnesses']>;
  removeCustomHarness(harnessId: string): Promise<PayloadOf<'harness.list.result'>['harnesses']>;
  setThreadWorktree(
    threadId: string,
    rootPath: string,
  ): Promise<PayloadOf<'thread.worktree.result'>>;
  switchHarness(input: PayloadOf<'harness.switch'>): Promise<PayloadOf<'harness.switched'>>;
  listApprovals(threadId: string): Promise<PayloadOf<'approval.list.result'>['pending']>;
  respondApproval(input: PayloadOf<'approval.respond'>): Promise<PayloadOf<'approval.resolved'>>;
  submitUiInteraction?(
    input: PayloadOf<'ui_interaction_submit'>,
  ): Promise<PayloadOf<'ui_action_result'>>;
  subscribeGenUi?(
    listener: (payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void,
  ): () => void;
  /** Runs a command through the engine's inline shell runner (0 LLM calls). */
  runInlineShell?(
    input: PayloadOf<'shell:runInline'>,
  ): Promise<PayloadOf<'shell:runInline.result'>>;
  abortInlineShell?(
    input: PayloadOf<'shell:abortInline'>,
  ): Promise<PayloadOf<'shell:abortInline.result'>>;
  setInlineShellInclude?(
    input: PayloadOf<'shell:setIncludeInPrompt'>,
  ): Promise<PayloadOf<'shell:setIncludeInPrompt.result'>>;
  /** Live `inline_shell_started` / `_chunk` / `_completed` events from `shell:event` pushes. */
  subscribeInlineShell?(listener: (event: PayloadOf<'shell:event'>['event']) => void): () => void;
  subscribeMockPreview?(listener: (payload: PayloadOf<'open_mock_preview'>) => void): () => void;
  subscribeMockPreviewServer?(
    listener: (payload: PayloadOf<'mock_preview.server.ready'>) => void,
  ): () => void;
  getMockPreviewServer?(): Promise<PayloadOf<'mock_preview.server.ready'>>;
  rewindTurn?(input: PayloadOf<'turn.rewind'>): Promise<PayloadOf<'turn.rewind.result'>>;
  rewindSymbol?(
    input: PayloadOf<'turn.rewind.symbol'>,
  ): Promise<PayloadOf<'turn.rewind.symbol.result'>>;
  /** Turn ids with captured pre-edit files (the only turns a rewind can restore). */
  listCheckpoints?(threadId: string): Promise<PayloadOf<'checkpoint.list.result'>>;
  listQueue?(threadId: string): Promise<PayloadOf<'queue.items'>>;
  cancelQueued?(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>>;
  promoteQueued?(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>>;
  subscribeQueue?(listener: (payload: PayloadOf<'queue.updated'>) => void): () => void;
  /** Live context compaction start/settle pushes (`context.compaction.state`). */
  subscribeCompaction?(
    listener: (payload: PayloadOf<'context.compaction.state'>) => void,
  ): () => void;
  /** Stores a person's rename in the engine (`title_source = 'user'`, never replaced automatically). */
  setThreadTitle?(threadId: string, title: string): Promise<PayloadOf<'thread.title.result'>>;
  /** Titles the engine changed on its own (auto-titling, a harness's own title). */
  subscribeThreadTitles?(
    listener: (payload: PayloadOf<'thread_title_updated'>) => void,
  ): () => void;
  /** Unsolicited engine pushes from AI model side-chat / subagent-pane tools. */
  subscribeSideChatPaneAction?(
    listener: (payload: PayloadOf<'sidechat.pane.action'>) => void,
  ): () => void;
  /** Who controls each browser tab right now. */
  getBrowserControl?(): Promise<PayloadOf<'browser.control.state'>>;
  /** Control pill actions; the reply carries the resulting state. */
  browserControlAction?(
    tabId: string,
    action: PayloadOf<'browser.control.action'>['action'],
  ): Promise<PayloadOf<'browser.control.state'>>;
  /** Unsolicited browser control changes, including takeovers by real mouse or keyboard input. */
  subscribeBrowserControl?(
    listener: (payload: PayloadOf<'browser.control.state'>) => void,
  ): () => void;
  /** Arms, changes or turns off the annotation tool of a browser tab. */
  setBrowserAnnotation?(
    input: PayloadOf<'browser.annotation.set'>,
  ): Promise<PayloadOf<'browser.annotation.state'>>;
  /** Annotation tool changes made on the page or by the engine, and finished annotations. */
  subscribeBrowserAnnotations?(listener: {
    readonly onState: (payload: PayloadOf<'browser.annotation.state'>) => void;
    readonly onCreated: (payload: PayloadOf<'browser.annotation.created'>) => void;
  }): () => void;
  /** Engine crash/restart notifications from the shell watchdog. */
  subscribeEngineStatus?(listener: (status: EngineLinkStatus) => void): () => void;
  /** Queries the current shell watchdog link state so a reloaded UI never misses `"online"`. */
  getEngineStatus?(): Promise<EngineLinkStatus>;
}

export function createChatIpc(transport: EngineTransport, pushBus: PushFrameBus): ChatSessionIpc {
  const { invoke, listen, request, sendAndDecode } = transport;

  return {
    createThread(
      title: string,
      options?: { readonly side?: { readonly parentThreadId: string | null } },
    ): Promise<PayloadOf<'thread.accepted'>> {
      const side = options?.side;
      return request(
        'thread.create',
        side
          ? {
              title,
              kind: 'side',
              ...(side.parentThreadId ? { parentThreadId: side.parentThreadId } : {}),
            }
          : { title },
        'thread.accepted',
      );
    },

    listThreads(
      cursor: string | null = null,
      limit = 64,
    ): Promise<PayloadOf<'thread.list.result'>> {
      return request('thread.list', { cursor, limit }, 'thread.list.result');
    },

    openThread(
      threadId: string,
      afterSeq: string | null = null,
      limit = 16,
      peek = false,
    ): Promise<PayloadOf<'thread.snapshot'>> {
      return request(
        'thread.open',
        peek ? { threadId, afterSeq, limit, peek: true } : { threadId, afterSeq, limit },
        'thread.snapshot',
      );
    },

    sendTurn(input): Promise<PayloadOf<'thread.accepted'>> {
      return request(
        'thread.send',
        {
          threadId: input.threadId,
          prompt: input.prompt,
          presetId: input.presetId,
          route: input.route,
          ...(input.harnessId !== undefined ? { harnessId: input.harnessId } : {}),
          ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
          ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
          ...(input.permission !== undefined ? { permission: input.permission } : {}),
          ...(input.renderMode !== undefined ? { renderMode: input.renderMode } : {}),
          ...(input.queueMode !== undefined ? { queueMode: input.queueMode } : {}),
          ...(input.parts && input.parts.length > 0 ? { parts: [...input.parts] } : {}),
        },
        'thread.accepted',
      );
    },

    stopTurn(threadId: string, turnId: string): Promise<PayloadOf<'thread.accepted'>> {
      return request('turn.stop', { threadId, turnId }, 'thread.accepted');
    },

    retryTurn(threadId, turnId, controls): Promise<PayloadOf<'thread.accepted'>> {
      return request(
        'turn.retry',
        { threadId, turnId, ...(controls ? { controls } : {}) },
        'thread.accepted',
      );
    },

    getTurnDisplay(
      threadId: string,
      turnId: string,
      afterByte: number,
      afterThoughtByte?: number,
    ): Promise<PayloadOf<'turn.display'>> {
      return request(
        'turn.display.get',
        {
          threadId,
          turnId,
          afterByte,
          ...(afterThoughtByte !== undefined ? { afterThoughtByte } : {}),
        },
        'turn.display',
      );
    },

    archiveThread(threadId: string, archived: boolean): Promise<PayloadOf<'thread.accepted'>> {
      return request('thread.archive', { threadId, archived }, 'thread.accepted');
    },

    deleteThread(threadId: string): Promise<PayloadOf<'thread.accepted'>> {
      return request('thread.delete', { threadId }, 'thread.accepted');
    },

    pinThread(threadId: string, pinned: boolean): Promise<PayloadOf<'thread.accepted'>> {
      return request('thread.pin', { threadId, pinned }, 'thread.accepted');
    },

    async setThreadFilter(filter: ThreadFilter): Promise<ThreadFilter> {
      return (await request('thread.filter.set', { filter }, 'thread.filter.result')).filter;
    },

    async getThreadFilter(): Promise<ThreadFilter> {
      return (await request('thread.filter.get', {}, 'thread.filter.result')).filter;
    },

    async searchThreads(text: string, limit = 20): Promise<PayloadOf<'search.result'>['hits']> {
      return (await request('search.query', { text, cursor: null, limit }, 'search.result')).hits;
    },

    async getMessageParts(
      threadId: string,
      turnId: string,
      afterOrdinal = 0,
    ): Promise<PayloadOf<'message.parts.result'>['parts']> {
      return (
        await request(
          'message.parts.get',
          { threadId, turnId, afterOrdinal },
          'message.parts.result',
        )
      ).parts;
    },

    readAttachment(threadId: string, refId: string): Promise<PayloadOf<'attachment.result'>> {
      return request('attachment.read', { threadId, refId }, 'attachment.result');
    },

    issueGrant(
      refId: string,
      scope: 'read' | 'review' = 'read',
    ): Promise<PayloadOf<'attachment.result'>> {
      return request('grant.issue', { refId, scope }, 'attachment.result');
    },

    revokeGrant(refId: string): Promise<PayloadOf<'attachment.result'>> {
      return request('grant.revoke', { refId }, 'attachment.result');
    },

    async getChecklist(
      threadId: string,
      turnId: string,
    ): Promise<PayloadOf<'checklist.result'>['items']> {
      return (await request('checklist.get', { threadId, turnId }, 'checklist.result')).items;
    },

    async toggleChecklist(input) {
      const reply = await sendAndDecode('checklist.toggle', { ...input });
      if (reply.type === 'thread.accepted') {
        return { kind: 'accepted', payload: reply.payload };
      }
      if (reply.type === 'checklist.stale') {
        return { kind: 'stale', payload: reply.payload };
      }
      throw new AppearanceIpcError('malformed');
    },

    splitTurn(
      threadId: string,
      turnId: string,
      caretByte: number,
    ): Promise<PayloadOf<'turn.split.result'>> {
      return request('turn.split', { threadId, turnId, caretByte }, 'turn.split.result');
    },

    putBlob(input: PayloadOf<'blob.put'>): Promise<PayloadOf<'blob.put.result'>> {
      return request('blob.put', input, 'blob.put.result');
    },

    getBlob(
      digest: string,
    ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentBase64: string }>> {
      return request('blob.get', { digest }, 'blob.get.result') as Promise<
        Extract<PayloadOf<'blob.get.result'>, { contentBase64: string }>
      >;
    },

    getTextBlob(
      digest: string,
    ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentText: string }>> {
      return request('blob.get', { digest, kind: 'text' }, 'blob.get.result') as Promise<
        Extract<PayloadOf<'blob.get.result'>, { contentText: string }>
      >;
    },

    async listHarnesses(): Promise<PayloadOf<'harness.list.result'>['harnesses']> {
      return (await request('harness.list', {}, 'harness.list.result')).harnesses;
    },

    async upsertCustomHarness(
      input: PayloadOf<'harness.custom.upsert'>,
    ): Promise<PayloadOf<'harness.list.result'>['harnesses']> {
      return (await request('harness.custom.upsert', input, 'harness.list.result')).harnesses;
    },

    async removeCustomHarness(harnessId: string) {
      return (await request('harness.custom.remove', { harnessId }, 'harness.list.result'))
        .harnesses;
    },

    setThreadWorktree(
      threadId: string,
      rootPath: string,
    ): Promise<PayloadOf<'thread.worktree.result'>> {
      return request('thread.worktree.set', { threadId, rootPath }, 'thread.worktree.result');
    },

    switchHarness(input: PayloadOf<'harness.switch'>): Promise<PayloadOf<'harness.switched'>> {
      return request('harness.switch', input, 'harness.switched');
    },

    async listApprovals(threadId: string): Promise<PayloadOf<'approval.list.result'>['pending']> {
      return (await request('approval.list', { threadId }, 'approval.list.result')).pending;
    },

    respondApproval(input: PayloadOf<'approval.respond'>): Promise<PayloadOf<'approval.resolved'>> {
      return request('approval.respond', input, 'approval.resolved');
    },

    submitUiInteraction(
      input: PayloadOf<'ui_interaction_submit'>,
    ): Promise<PayloadOf<'ui_action_result'>> {
      return request('ui_interaction_submit', input, 'ui_action_result');
    },

    subscribeGenUi(
      listener: (payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void,
    ): () => void {
      return pushBus.subscribe('ui_spec_patch', (msg) => {
        listener(msg.payload, msg.id);
      });
    },

    runInlineShell(input) {
      return request('shell:runInline', input, 'shell:runInline.result');
    },

    abortInlineShell(input) {
      return request('shell:abortInline', input, 'shell:abortInline.result');
    },

    setInlineShellInclude(input) {
      return request('shell:setIncludeInPrompt', input, 'shell:setIncludeInPrompt.result');
    },

    subscribeInlineShell(listener) {
      return pushBus.subscribe('shell:event', (msg) => {
        listener(msg.payload.event);
      });
    },

    subscribeMockPreview(listener: (payload: PayloadOf<'open_mock_preview'>) => void): () => void {
      return pushBus.subscribe('open_mock_preview', (msg) => {
        listener(msg.payload);
      });
    },

    subscribeMockPreviewServer(
      listener: (payload: PayloadOf<'mock_preview.server.ready'>) => void,
    ): () => void {
      return pushBus.subscribe('mock_preview.server.ready', (msg) => {
        listener(msg.payload);
      });
    },

    getMockPreviewServer(): Promise<PayloadOf<'mock_preview.server.ready'>> {
      return request('mock_preview.server.get', {}, 'mock_preview.server.ready');
    },

    rewindTurn(input: PayloadOf<'turn.rewind'>): Promise<PayloadOf<'turn.rewind.result'>> {
      return request('turn.rewind', input, 'turn.rewind.result');
    },

    rewindSymbol(
      input: PayloadOf<'turn.rewind.symbol'>,
    ): Promise<PayloadOf<'turn.rewind.symbol.result'>> {
      return request('turn.rewind.symbol', input, 'turn.rewind.symbol.result');
    },

    listCheckpoints(threadId: string): Promise<PayloadOf<'checkpoint.list.result'>> {
      return request('checkpoint.list', { threadId }, 'checkpoint.list.result');
    },

    listQueue(threadId: string): Promise<PayloadOf<'queue.items'>> {
      return request('queue.list', { threadId }, 'queue.items');
    },

    cancelQueued(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>> {
      return request('queue.cancel', { threadId, itemId }, 'queue.items');
    },

    promoteQueued(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>> {
      return request('queue.promote', { threadId, itemId }, 'queue.items');
    },

    async getEngineStatus(): Promise<EngineLinkStatus> {
      const raw = await invoke('engine_link_status');
      return raw === 'reconnecting' || raw === 'switching' ? raw : 'online';
    },

    subscribeEngineStatus(listener: (status: EngineLinkStatus) => void): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen(ENGINE_STATUS_EVENT, (raw) => {
        if (disposed) return;
        if (raw === 'reconnecting' || raw === 'switching' || raw === 'online') listener(raw);
      }).then(
        (fn) => {
          if (disposed) fn();
          else unlisten = fn;
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    subscribeQueue(listener: (payload: PayloadOf<'queue.updated'>) => void): () => void {
      return pushBus.subscribe('queue.updated', (msg) => {
        listener(msg.payload);
      });
    },

    subscribeCompaction(
      listener: (payload: PayloadOf<'context.compaction.state'>) => void,
    ): () => void {
      // Never evict seen ids while subscribed: a long compaction (up to the 5-minute deadline at
      // 4 Hz) can emit >1,024 frames, and a bounded FIFO window would thrash during a buffered
      // request-socket replay and re-deliver the terminal `done` frame.
      const seen = new Set<string>();
      const unsubscribe = pushBus.subscribe(
        'context.compaction.state',
        (msg) => {
          if (seen.has(msg.id)) return;
          seen.add(msg.id);
          listener(msg.payload);
        },
        { onReset: () => seen.clear() },
      );
      return () => {
        seen.clear();
        unsubscribe();
      };
    },

    subscribeThreadTitles(
      listener: (payload: PayloadOf<'thread_title_updated'>) => void,
    ): () => void {
      return pushBus.subscribe('thread_title_updated', (msg) => {
        listener(msg.payload);
      });
    },

    subscribeSideChatPaneAction(
      listener: (payload: PayloadOf<'sidechat.pane.action'>) => void,
    ): () => void {
      return pushBus.subscribe('sidechat.pane.action', (msg) => {
        listener(msg.payload);
      });
    },

    setThreadTitle(threadId, title) {
      return request('thread.title.set', { threadId, title }, 'thread.title.result');
    },

    getBrowserControl(): Promise<PayloadOf<'browser.control.state'>> {
      return request('browser.control.get', {}, 'browser.control.state');
    },

    browserControlAction(
      tabId: string,
      action: PayloadOf<'browser.control.action'>['action'],
    ): Promise<PayloadOf<'browser.control.state'>> {
      return request('browser.control.action', { tabId, action }, 'browser.control.state');
    },

    subscribeBrowserControl(
      listener: (payload: PayloadOf<'browser.control.state'>) => void,
    ): () => void {
      return pushBus.subscribe('browser.control.state', (msg) => {
        listener(msg.payload);
      });
    },

    setBrowserAnnotation(
      input: PayloadOf<'browser.annotation.set'>,
    ): Promise<PayloadOf<'browser.annotation.state'>> {
      return request('browser.annotation.set', input, 'browser.annotation.state');
    },

    subscribeBrowserAnnotations(listener): () => void {
      return pushBus.subscribeMany(
        ['browser.annotation.state', 'browser.annotation.created'],
        (msg) => {
          if (msg.type === 'browser.annotation.state') listener.onState(msg.payload);
          else if (msg.type === 'browser.annotation.created') listener.onCreated(msg.payload);
        },
      );
    },
  };
}
