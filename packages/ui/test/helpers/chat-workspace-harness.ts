import { fireEvent } from '@solidjs/testing-library';
import type { HydratedMessagePart, ThreadFilter, ThreadListItem } from '@usagii/shared';
import { flush as flushSolid } from 'solid-js';
import type { ChatSessionIpc, PayloadOf } from '../../src/lib/engine-ipc';

export { createFakeAppearanceIpc, createStaticMediaPort } from './appearance-ipc';
export { flushMacrotasks as flush } from './timing';

/** Types into the composer's message box: replaces its text (chips stay) and fires input. */
export function typeComposer(box: HTMLElement, text: string): void {
  for (const node of Array.from(box.childNodes)) if (node.nodeType === 3) node.remove();
  box.insertBefore(document.createTextNode(text), box.firstChild);
  fireEvent.input(box);
}

/** The text in the composer's message box, without chips. */
export function composerText(box: HTMLElement): string {
  return Array.from(box.childNodes)
    .filter((node) => node.nodeType === 3)
    .map((node) => node.textContent ?? '')
    .join('');
}

export type SendInput = Parameters<ChatSessionIpc['sendTurn']>[0];

export interface StoredTurn
  extends Pick<SendInput, 'modelId' | 'effort' | 'permission' | 'providerId'> {
  turnId: string;
  presetId: 'builder' | 'reviewer';
  route: 'fake' | 'openrouter' | 'acp';
  harnessId?: string | null;
  prompt: string;
  parts: HydratedMessagePart[];
  replyText: string;
  status: 'open' | 'completed' | 'stopped';
  needsReview: boolean;
  reason?: string;
  errorMessage?: string | null;
  errorCode?: string | null;
  seqStart: number;
  extraEvents?: Array<{ kind: string; payload: Record<string, unknown> }>;
}

export interface StoredThread {
  threadId: string;
  title: string;
  archived: boolean;
  pinned: boolean;
  updatedAt: number;
  turns: StoredTurn[];
}

export function createStatefulChatIpc(options?: {
  deferBlobPut?: Map<string, { resolve: () => void; reject: (err: unknown) => void }>;
  initialTurn?: Partial<StoredTurn>;
}) {
  let seq = 0;
  let threadCounter = 0;
  let turnCounter = 0;
  let filter: ThreadFilter = 'active';
  const grants = new Map<string, boolean>();
  let harnesses: PayloadOf<'harness.list.result'>['harnesses'] = [
    {
      harnessId: 'opencode',
      displayName: 'OpenCode',
      availability: 'available',
      blocker: null,
      verifiedVersion: '2.1.0',
      enforceableReadOnly: true,
      isCustom: false,
      supportsModel: false,
      supportsEffort: false,
      customEndpointStyles: [],
    },
    {
      harnessId: 'gemini-cli',
      displayName: 'Gemini CLI',
      availability: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      enforceableReadOnly: false,
      isCustom: false,
      supportsModel: true,
      supportsEffort: false,
      customEndpointStyles: [],
    },
  ];
  const pendingApprovals = new Map<string, PayloadOf<'approval.list.result'>['pending']>();
  const checklistByTurn = new Map<
    string,
    Array<{ itemId: string; label: string; checked: boolean; revision: number }>
  >();
  let forceStaleOnce = false;

  const t1 = '11111111-1111-4111-8111-111111111111';
  const initialTurnId = '22222222-2222-4222-8222-222222222222';
  const threads = new Map<string, StoredThread>([
    [
      t1,
      {
        threadId: t1,
        title: 'Alpha initial thread',
        archived: false,
        pinned: false,
        updatedAt: 100,
        turns: [
          {
            turnId: initialTurnId,
            presetId: 'builder',
            route: 'fake',
            prompt: 'Hello Usagii',
            parts: [{ ordinal: 0, kind: 'text', text: 'Hello Usagii' }],
            replyText: 'Initial completed reply with selectable passage.',
            status: 'completed',
            needsReview: false,
            seqStart: 1,
            ...options?.initialTurn,
          },
        ],
      },
    ],
  ]);

  checklistByTurn.set(initialTurnId, [
    { itemId: 'chk-1', label: 'Verify build step', checked: false, revision: 0 },
  ]);

  const counts = {
    sendTurn: 0,
    stopTurn: 0,
    retryTurn: 0,
    splitTurn: 0,
    switchHarness: 0,
    respondApproval: 0,
    worktreeSet: 0,
    prompts: [] as string[],
    sent: [] as SendInput[],
  };

  const ipc: ChatSessionIpc = {
    async createThread(title) {
      threadCounter += 1;
      const hex = threadCounter.toString(16).padStart(12, '0');
      const threadId = `aaaaaaaa-aaaa-4aaa-8aaa-${hex}`;
      threads.set(threadId, {
        threadId,
        title,
        archived: false,
        pinned: false,
        updatedAt: ++seq + 100,
        turns: [],
      });
      return { threadId, turnId: null, firstSeq: String(seq), lastSeq: String(seq) };
    },

    async listThreads() {
      const items: ThreadListItem[] = [...threads.values()]
        .filter((t) => {
          if (filter === 'active') return !t.archived;
          if (filter === 'archived') return t.archived;
          if (filter === 'pinned') return t.pinned && !t.archived;
          return true;
        })
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
        .map((t) => ({
          threadId: t.threadId,
          title: t.title,
          archived: t.archived,
          pinned: t.pinned,
          updatedAt: t.updatedAt,
          activeTurnId: t.turns.find((tr) => tr.status === 'open')?.turnId ?? null,
        }));
      return { items, nextCursor: null };
    },

    async openThread(threadId) {
      const t = threads.get(threadId);
      if (!t) throw new Error('not_found');
      const rows: PayloadOf<'thread.snapshot'>['rows'] = [];
      let localSeq = 1;
      for (const turn of t.turns) {
        rows.push({
          seq: String(localSeq++),
          eventId: `e-${turn.turnId.slice(0, 8)}-0`,
          turnId: turn.turnId,
          kind: 'turn.started',
          presetId: turn.presetId,
          presetVersion: 1,
          createdAt: 1000,
          payloadJson: JSON.stringify({
            prompt: turn.prompt,
            agent: {
              route: turn.route,
              harnessId: turn.harnessId ?? null,
              model:
                turn.modelId ??
                (turn.route === 'openrouter'
                  ? 'openai/gpt-4.1-mini'
                  : turn.route === 'acp'
                    ? `acp:${turn.harnessId ?? 'unknown'}`
                    : 'fake-v1'),
              effort: turn.effort,
              permission: turn.permission,
              providerId: turn.providerId,
            },
          }),
        });
        for (const extra of turn.extraEvents ?? []) {
          rows.push({
            seq: String(localSeq++),
            eventId: `e-${turn.turnId.slice(0, 8)}-x-${localSeq}`,
            turnId: turn.turnId,
            kind: extra.kind,
            presetId: turn.presetId,
            presetVersion: 1,
            createdAt: 1000,
            payloadJson: JSON.stringify(extra.payload),
          });
        }
        if (turn.replyText) {
          rows.push({
            seq: String(localSeq++),
            eventId: `e-${turn.turnId.slice(0, 8)}-1`,
            turnId: turn.turnId,
            kind: 'text.range',
            presetId: turn.presetId,
            presetVersion: 1,
            createdAt: 1001,
            payloadJson: JSON.stringify({ startByte: 0, text: turn.replyText }),
          });
        }
        if (turn.status !== 'open') {
          rows.push({
            seq: String(localSeq++),
            eventId: `e-${turn.turnId.slice(0, 8)}-2`,
            turnId: turn.turnId,
            kind: 'turn.ended',
            presetId: turn.presetId,
            presetVersion: 1,
            createdAt: 3100,
            payloadJson: JSON.stringify({
              status: turn.status,
              needsReview: turn.needsReview,
              reason: turn.reason ?? (turn.status === 'stopped' ? 'requested' : 'completed'),
              errorMessage: turn.errorMessage ?? null,
              errorCode: turn.errorCode ?? null,
              usage: null,
            }),
          });
        }
      }
      return {
        threadId: t.threadId,
        title: t.title,
        archived: t.archived,
        pinned: t.pinned,
        rows,
        nextAfterSeq: null,
      };
    },

    async sendTurn(input) {
      const t = threads.get(input.threadId);
      if (!t) throw new Error('not_found');
      counts.sendTurn += 1;
      counts.prompts.push(input.prompt);
      counts.sent.push(input);
      turnCounter += 1;
      const hex = turnCounter.toString(16).padStart(12, '0');
      const turnId = `bbbbbbbb-bbbb-4bbb-8bbb-${hex}`;
      const hydratedParts: HydratedMessagePart[] = (input.parts ?? []).map((p, idx) => {
        if (p.kind === 'text') return { ordinal: idx, kind: 'text', text: p.text };
        if (p.kind === 'image') {
          return {
            ordinal: idx,
            kind: 'image',
            digest: p.digest,
            mediaType: p.mediaType,
            width: p.width,
            height: p.height,
            label: p.label,
          };
        }
        return {
          ordinal: idx,
          kind: 'forge_ref',
          refId: p.refId,
          label: grants.get(p.refId) ? p.label : '[unavailable]',
          resourceKind: p.resourceKind,
          denied: !grants.get(p.refId),
        };
      });

      const isStreamingMock = input.prompt.includes('STREAM_ME');
      const extraEvents: StoredTurn['extraEvents'] = [];
      if (input.route === 'acp') {
        extraEvents.push(
          { kind: 'thought.range', payload: { startByte: 0, text: 'Planning ACP edit...' } },
          {
            kind: 'tool.call',
            payload: {
              toolCallId: 'tc-ui-1',
              title: 'Edit README',
              toolKind: 'edit',
              status: 'pending',
            },
          },
          {
            kind: 'tool.update',
            payload: {
              toolCallId: 'tc-ui-1',
              status: 'completed',
              summary: 'Updated 1 file',
            },
          },
          {
            kind: 'plan.update',
            payload: {
              entries: [{ content: 'Apply patch', status: 'completed', priority: 'high' }],
            },
          },
          {
            kind: 'approval.requested',
            payload: {
              requestId: 'apr-ui-1',
              toolCallId: 'tc-ui-1',
              toolKey: 'fs.write',
              title: 'Write workspace file',
              toolKind: 'edit',
            },
          },
          { kind: 'acp.unknown', payload: { variant: 'custom_vendor_ping' } },
          { kind: 'acp.unknown', payload: { variant: 'available_commands_update' } },
          { kind: 'acp.unknown', payload: { variant: 'usage_update' } },
          { kind: 'acp.unknown', payload: { variant: 'current_mode_update' } },
          { kind: 'acp.unknown', payload: { variant: 'config_option_update' } },
          { kind: 'acp.unknown', payload: { variant: 'session_info_update' } },
        );
        pendingApprovals.set(t.threadId, [
          {
            requestId: 'apr-ui-1',
            turnId,
            toolCallId: 'tc-ui-1',
            toolKey: 'fs.write',
            title: 'Write workspace file',
            toolKind: 'edit',
          },
        ]);
      }
      t.turns.push({
        turnId,
        presetId: input.presetId,
        route: input.route,
        harnessId: input.harnessId ?? null,
        modelId: input.modelId,
        providerId: input.providerId,
        effort: input.effort,
        permission: input.permission,
        prompt: input.prompt,
        parts: hydratedParts,
        replyText: isStreamingMock ? '' : `Reply(${input.presetId}): ${input.prompt}`,
        status: isStreamingMock ? 'open' : 'completed',
        needsReview: false,
        seqStart: ++seq,
        extraEvents,
      });
      t.updatedAt = ++seq + 100;
      return { threadId: t.threadId, turnId, firstSeq: String(seq), lastSeq: String(seq) };
    },

    async stopTurn(threadId, turnId) {
      counts.stopTurn += 1;
      const t = threads.get(threadId);
      const turn = t?.turns.find((item) => item.turnId === turnId);
      if (turn) {
        turn.status = 'stopped';
        if (!turn.replyText) turn.replyText = 'Partial streamed text ';
      }
      return { threadId, turnId, firstSeq: String(++seq), lastSeq: String(seq) };
    },

    async retryTurn(threadId, turnId) {
      counts.retryTurn += 1;
      const t = threads.get(threadId);
      const old = t?.turns.find((item) => item.turnId === turnId);
      const newTurnId = `cccccccc-cccc-4ccc-8ccc-${(++turnCounter).toString(16).padStart(12, '0')}`;
      if (t && old) {
        t.turns.push({
          turnId: newTurnId,
          presetId: old.presetId,
          route: old.route,
          prompt: old.prompt,
          parts: old.parts,
          replyText: 'Completed after retry',
          status: 'completed',
          needsReview: false,
          seqStart: ++seq,
        });
      }
      return { threadId, turnId: newTurnId, firstSeq: String(seq), lastSeq: String(seq) };
    },

    async getTurnDisplay(threadId, turnId, afterByte) {
      const t = threads.get(threadId);
      const turn = t?.turns.find((item) => item.turnId === turnId);
      if (turn && afterByte === 0) {
        turn.replyText = 'Delta output chunk';
        return {
          threadId,
          turnId,
          batch: ++seq,
          committedSeq: String(seq),
          delivery: { kind: 'delta', startByte: 0, text: turn.replyText },
        };
      }
      return {
        threadId,
        turnId,
        batch: seq,
        committedSeq: String(seq),
        delivery: { kind: 'unchanged' },
      };
    },

    async archiveThread(threadId, archived) {
      const t = threads.get(threadId);
      if (t) {
        t.archived = archived;
        t.updatedAt = ++seq + 100;
      }
      return { threadId, turnId: null, firstSeq: String(++seq), lastSeq: String(seq) };
    },

    async pinThread(threadId, pinned) {
      const t = threads.get(threadId);
      if (t) {
        t.pinned = pinned;
        t.updatedAt = ++seq + 100;
      }
      return { threadId, turnId: null, firstSeq: String(++seq), lastSeq: String(seq) };
    },

    async setThreadFilter(next) {
      filter = next;
      return filter;
    },

    async getThreadFilter() {
      return filter;
    },

    async searchThreads(text) {
      const needle = text.trim().toLowerCase();
      const hits: PayloadOf<'search.result'>['hits'] = [];
      for (const t of threads.values()) {
        if (t.title.toLowerCase().includes(needle)) {
          hits.push({
            sourceId: `th:${t.threadId.slice(0, 12)}`,
            threadId: t.threadId,
            seq: '1',
            caret: 0,
            title: t.title,
            excerpt: t.title,
          });
        }
      }
      return hits;
    },

    async getMessageParts(threadId, turnId) {
      const t = threads.get(threadId);
      const turn = t?.turns.find((item) => item.turnId === turnId);
      return (turn?.parts ?? []).map((p) =>
        p.kind === 'forge_ref'
          ? {
              ...p,
              denied: !grants.get(p.refId ?? ''),
              label: grants.get(p.refId ?? '') ? p.label : '[unavailable]',
            }
          : p,
      );
    },

    async readAttachment(threadId, refId) {
      const granted = Boolean(grants.get(refId));
      return granted
        ? {
            threadId,
            refId,
            granted: true,
            resourceKind: refId.startsWith('pr:') ? 'pr' : 'issue',
            title: `Granted ${refId}`,
            summary: `Summary for ${refId}`,
          }
        : { threadId, refId, granted: false };
    },

    async issueGrant(refId) {
      grants.set(refId, true);
      return { threadId: t1, refId, granted: true };
    },

    async revokeGrant(refId) {
      grants.set(refId, false);
      return { threadId: t1, refId, granted: false };
    },

    async getChecklist(_threadId, turnId) {
      return checklistByTurn.get(turnId) ?? [];
    },

    async toggleChecklist(input) {
      const list = checklistByTurn.get(input.turnId) ?? [];
      const item = list.find((i) => i.itemId === input.itemId);
      if (!item) {
        throw new Error('not_found');
      }
      if (forceStaleOnce || item.revision !== input.expectedRevision) {
        forceStaleOnce = false;
        item.revision = item.revision + 1;
        return {
          kind: 'stale',
          payload: {
            threadId: input.threadId,
            turnId: input.turnId,
            itemId: item.itemId,
            currentRevision: item.revision,
            checked: !item.checked,
          },
        };
      }
      item.checked = input.checked;
      item.revision += 1;
      return {
        kind: 'accepted',
        payload: {
          threadId: input.threadId,
          turnId: input.turnId,
          firstSeq: String(++seq),
          lastSeq: String(seq),
        },
      };
    },

    async splitTurn(threadId, sourceTurnId, caretByte) {
      counts.splitTurn += 1;
      const src = threads.get(threadId);
      const newThreadId = `dddddddd-dddd-4ddd-8ddd-${(++threadCounter).toString(16).padStart(12, '0')}`;
      if (src) {
        threads.set(newThreadId, {
          threadId: newThreadId,
          title: `${src.title} (split)`,
          archived: false,
          pinned: false,
          updatedAt: ++seq + 100,
          turns: src.turns.map((t) => ({ ...t })),
        });
      }
      return {
        threadId: newThreadId,
        sourceThreadId: threadId,
        sourceTurnId,
        caretByte,
        firstSeq: String(++seq),
        lastSeq: String(seq),
      };
    },

    async putBlob(input) {
      if (options?.deferBlobPut) {
        await new Promise<void>((resolve, reject) => {
          options.deferBlobPut?.set(input.contentBase64, { resolve, reject });
        });
      }
      const hex = (++seq).toString(16).padStart(64, 'a');
      return {
        digest: hex,
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        byteLength: 16,
      };
    },

    async getBlob(digest) {
      return {
        digest,
        mediaType: 'image/png',
        width: 1,
        height: 1,
        contentBase64: 'AQIDBA==',
      };
    },

    async listHarnesses() {
      return harnesses;
    },

    async removeCustomHarness() {
      return [];
    },
    async upsertCustomHarness(input) {
      harnesses = [
        ...harnesses.filter((h) => h.harnessId !== input.harnessId),
        {
          harnessId: input.harnessId,
          displayName: input.displayName,
          availability: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          enforceableReadOnly: false,
          isCustom: true,
          supportsModel: false,
          supportsEffort: false,
          customEndpointStyles: [],
        },
      ];
      return harnesses;
    },

    async setThreadWorktree(threadId, rootPath) {
      counts.worktreeSet += 1;
      if (rootPath.startsWith('relative')) {
        throw new Error('invalid_worktree');
      }
      return { threadId, rootPath, envKind: 'windows', distro: null };
    },

    async switchHarness(input) {
      counts.switchHarness += 1;
      const packetId = `pkt-ui-${counts.switchHarness}`;
      const digest = 'f'.repeat(64);
      const t = threads.get(input.threadId);
      const latestTurn = t?.turns.at(-1);
      if (latestTurn) {
        latestTurn.extraEvents = [
          ...(latestTurn.extraEvents ?? []),
          {
            kind: 'handoff.packet',
            payload: {
              packetId,
              digest,
              prefixHash: digest,
              selectedCount: 2,
              omittedCount: 0,
              targetRoute: input.targetRoute,
              targetHarnessId: input.targetHarnessId ?? null,
            },
          },
        ];
      }
      return {
        threadId: input.threadId,
        packetId,
        digest,
        prefixHash: digest,
        selectedCount: 2,
        omittedCount: 0,
        targetRoute: input.targetRoute,
        targetHarnessId: input.targetHarnessId ?? null,
      };
    },

    async listApprovals(threadId) {
      return pendingApprovals.get(threadId) ?? [];
    },

    async respondApproval(input) {
      counts.respondApproval += 1;
      const current = pendingApprovals.get(input.threadId) ?? [];
      pendingApprovals.set(
        input.threadId,
        current.filter((item) => item.requestId !== input.requestId),
      );
      const t = threads.get(input.threadId);
      const latestTurn = t?.turns.at(-1);
      if (latestTurn) {
        latestTurn.extraEvents = [
          ...(latestTurn.extraEvents ?? []),
          {
            kind: 'approval.resolved',
            payload: {
              requestId: input.requestId,
              decision: input.decision,
              reason: 'user_decision',
            },
          },
        ];
      }
      return {
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
        applied: true,
      };
    },
  };

  return {
    ipc,
    counts,
    triggerStaleNextToggle: () => {
      forceStaleOnce = true;
    },
    setHarnesses: (next: PayloadOf<'harness.list.result'>['harnesses']) => {
      harnesses = next;
    },
    threads,
  };
}

/** Clears layout, project-removed, and composer persistence keys from `window.localStorage`. */
export function resetChatWorkspaceStorage(): void {
  window.localStorage.removeItem('usagii.layout.v1');
  window.localStorage.removeItem('usagii.projectRemoved');
  // Composer model/target persistence is now default-on; clear it so each test starts fresh.
  const composerKeys: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key?.startsWith('usagii.composer.v1:')) composerKeys.push(key);
  }
  for (const key of composerKeys) window.localStorage.removeItem(key);
}

/** Selects the first occurrence of `text` inside `root` and dispatches `selectionchange`. */
export function selectPassage(root: Element, text: string): void {
  const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const start = node.textContent?.indexOf(text) ?? -1;
    if (start >= 0) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      flushSolid();
      return;
    }
    node = walker.nextNode();
  }
  throw new Error(`Cannot select "${text}"`);
}
