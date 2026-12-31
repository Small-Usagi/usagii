import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { HarnessRegistry, type LaunchResolution } from '../../src/acp/registry';
import type { AcpAdapterOptions } from '../../src/adapters/acp/acp-adapter';
import type {
  AdapterContract,
  AdapterEvent,
  TurnInput,
  TurnPolicy,
} from '../../src/adapters/contract';
import { DiskBlobStore } from '../../src/blobs/disk-store';
import { createWorkerCheckpointStore } from '../../src/db/checkpoint-store';
import { CheckpointManager } from '../../src/git/checkpoint-manager';
import type { GitExecFn } from '../../src/git/service';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../../src/turns/durable-chat';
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
  /** Variables of the project, which the agent and its commands get. */
  readonly projectEnv: Readonly<Record<string, string>>;
}

/** What the agent does in a turn; `null` when it was stopped while its session was still opening. */
type AgentScript = (turn: TurnInput) => AdapterEvent[] | null | Promise<AdapterEvent[] | null>;

type PayloadOf<T extends Message['type']> =
  Extract<Message, { type: T }> extends { readonly payload: infer P } ? P : never;

export const CERTIFIED = {
  state: 'available',
  blocker: null,
  verifiedVersion: '2.1.0',
  capabilityTestDate: '2026-12-02',
} as const;

const noRepository: GitExecFn = async () => ({
  exitCode: 128,
  stdout: '',
  stderr: 'fatal: not a git repository',
});

/**
 * A `DurableChatService` over the real stores, talking to a scripted agent that keeps its session
 * between turns. `script` runs as the agent's turn and may change files. Starts no process: the
 * folder is no repository unless an integration test passes a real `git`.
 */
export async function liveChat(
  options: {
    readonly root: string;
    readonly script?: AgentScript;
    readonly git?: GitExecFn;
    /** Changes which harnesses are installed. */
    readonly setUp?: (registry: HarnessRegistry) => void;
  } & Partial<DurableChatOptions>,
) {
  const { root, script, git = noRepository, setUp, ...overrides } = options;
  const dir = temps.make('usagii-live-chat-');
  const { db, worker } = memoryWorker();
  const registry = new HarnessRegistry();
  registry.setCertification('opencode', CERTIFIED, 'C:\\Tools\\opencode.exe');
  registry.setCertification('gemini-cli', CERTIFIED, 'C:\\Tools\\gemini.cmd');
  setUp?.(registry);
  const agentTurns: AgentTurn[] = [];
  const state = { script: script ?? ((): AdapterEvent[] => []) };
  let sessions = 0;
  const manager = new CheckpointManager({
    store: createWorkerCheckpointStore(worker),
    execGit: git,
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
    handoffGitExec: git,
    snapshotFolder: join(dir, 'snapshots'),
    acpAdapterFactory: (input: {
      readonly launch: LaunchResolution;
      readonly resumeSessionId?: string;
      readonly projectEnv?: Readonly<Record<string, string>>;
      readonly preparePrompt?: AcpAdapterOptions['preparePrompt'];
    }): AdapterContract & { readonly sessionId: string } => {
      let sent = true;
      const sessionId = input.resumeSessionId ?? `session-${++sessions}`;
      return {
        sessionId,
        get promptSent() {
          return sent;
        },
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
            prompt:
              input.preparePrompt?.({
                ...turn,
                sessionId,
                resumed: input.resumeSessionId !== undefined,
              }).prompt ?? turn.prompt,
            handoffPrefix: policy.handoffPrefix,
            context: policy.context,
            resumeSessionId: input.resumeSessionId,
            sessionId,
            mcpServers: policy.mcpServers,
            projectEnv: input.projectEnv ?? {},
          });
          const events = await state.script(turn);
          sent = events !== null;
          if (!events) return;
          yield* events;
          yield { kind: 'text', text: `reply to ${turn.prompt}`, tokenIndex: 0 };
        },
        requestStop: async () => ({ stopped: true, reason: 'requested' }),
        settle: async () => ({
          outcome: sent ? 'completed' : 'stopped',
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
