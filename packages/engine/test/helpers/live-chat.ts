import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { HarnessRegistry, type LaunchResolution } from '../../src/acp/registry';
import type {
  AdapterContract,
  AdapterEvent,
  TurnInput,
  TurnPolicy,
} from '../../src/adapters/contract';
import { DiskBlobStore } from '../../src/blobs/disk-store';
import { createWorkerCheckpointStore } from '../../src/db/checkpoint-store';
import { CheckpointManager } from '../../src/git/checkpoint-manager';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../../src/turns/durable-chat';
import { isolatedNativeGitExec } from './isolated-git';
import { memoryWorker } from './memory-worker';
import { nativeRoute, temps } from './snapshot-repo';
import { waitIdle } from './timing';

/** What the agent received for one turn. */
export interface AgentTurn {
  readonly prompt: string;
  readonly handoffPrefix: string | undefined;
  readonly context: TurnPolicy['context'];
  readonly resumeSessionId: string | undefined;
  readonly sessionId: string;
  readonly mcpServers: TurnPolicy['mcpServers'];
}

type AgentScript = (turn: TurnInput) => AdapterEvent[] | Promise<AdapterEvent[]>;

type PayloadOf<T extends Message['type']> =
  Extract<Message, { type: T }> extends { readonly payload: infer P } ? P : never;

export const CERTIFIED = {
  state: 'available',
  blocker: null,
  verifiedVersion: '2.1.0',
  capabilityTestDate: '2026-12-02',
} as const;

/**
 * A `DurableChatService` over the real stores and real Git, talking to a scripted agent that
 * keeps its session between turns. `script` runs as the agent's turn and may change files.
 */
export async function liveChat(
  options: { readonly root: string; readonly script?: AgentScript } & Partial<DurableChatOptions>,
) {
  const { root, script, ...overrides } = options;
  const dir = temps.make('usagii-live-chat-');
  const { db, worker } = memoryWorker();
  const registry = new HarnessRegistry();
  registry.setCertification('opencode', CERTIFIED, 'C:\\Tools\\opencode.exe');
  registry.setCertification('gemini-cli', CERTIFIED, 'C:\\Tools\\gemini.cmd');
  const agentTurns: AgentTurn[] = [];
  const state = { script: script ?? ((): AdapterEvent[] => []) };
  let sessions = 0;
  const manager = new CheckpointManager({
    store: createWorkerCheckpointStore(worker),
    execGit: isolatedNativeGitExec,
    resolveRoute: nativeRoute,
    tempRoot: join(dir, 'temp'),
    log: () => undefined,
  });
  const chat = new DurableChatService({
    worker,
    blobStore: new DiskBlobStore(join(dir, 'blobs')),
    principalId: 'principal-live',
    profileId: 'profile-live',
    flushIntervalMs: 5,
    registry,
    defaultWorktreeRoot: root,
    checkpointManager: manager,
    handoffGitExec: isolatedNativeGitExec,
    snapshotFolder: join(dir, 'snapshots'),
    acpAdapterFactory: (input: {
      readonly launch: LaunchResolution;
      readonly resumeSessionId?: string;
    }): AdapterContract & { readonly sessionId: string } => {
      const sessionId = input.resumeSessionId ?? `session-${++sessions}`;
      return {
        sessionId,
        probe: async () => ({
          routeKind: 'officialBinary',
          observableTurnEnd: true,
          toolIntents: true,
          enforceableReadOnly: true,
          modelSelection: false,
          systemPrefixControl: false,
          images: false,
          usage: true,
          nativeApprovals: true,
        }),
        async *start(turn, policy) {
          agentTurns.push({
            prompt: turn.prompt,
            handoffPrefix: policy.handoffPrefix,
            context: policy.context,
            resumeSessionId: input.resumeSessionId,
            sessionId,
            mcpServers: policy.mcpServers,
          });
          yield* await state.script(turn);
          yield { kind: 'text', text: `reply to ${turn.prompt}`, tokenIndex: 0 };
        },
        requestStop: async () => ({ stopped: true, reason: 'requested' }),
        settle: async () => ({
          outcome: 'completed',
          observedEffects: [],
          usage: { inputTokens: 10, outputTokens: 12, provenance: 'reported' },
        }),
      };
    },
    ...overrides,
  } as DurableChatOptions);

  const ask = async <T extends DurableInboundMessage['type'], R extends Message['type']>(
    type: T,
    payload: Extract<DurableInboundMessage, { type: T }>['payload'],
    reply: R,
  ): Promise<PayloadOf<R>> => {
    const id = randomUUID();
    const msg = await chat.handleCommand({ v: 1, id, type, payload } as DurableInboundMessage);
    if (msg.type !== reply) throw new Error(`expected ${reply}, got ${JSON.stringify(msg)}`);
    return Reflect.get(msg, 'payload') as PayloadOf<R>;
  };
  const { threadId } = await ask('thread.create', { title: 'Live' }, 'thread.accepted');
  return {
    chat,
    db,
    worker,
    manager,
    threadId,
    agentTurns,
    ask,
    /** Replaces what the agent does from the next turn on. */
    onTurn: (next: AgentScript) => {
      state.script = next;
    },
    send: async (prompt: string, harnessId = 'opencode'): Promise<string> => {
      const accepted = await ask(
        'thread.send',
        { threadId, prompt, presetId: 'builder', route: 'acp', harnessId },
        'thread.accepted',
      );
      await waitIdle(chat);
      if (!accepted.turnId) throw new Error('no turn started');
      return accepted.turnId;
    },
    /** The rows the chat shows, oldest first. */
    rows: async () => {
      const out: { kind: string; turnId: string | null; payloadJson?: string; seq: string }[] = [];
      let afterSeq: string | null = null;
      do {
        const page: PayloadOf<'thread.snapshot'> = await ask(
          'thread.open',
          { threadId, afterSeq, limit: 16 },
          'thread.snapshot',
        );
        out.push(...(page.rows as typeof out));
        afterSeq = page.nextAfterSeq;
      } while (afterSeq);
      return out;
    },
    close: () => db.close(),
  };
}
