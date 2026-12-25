import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessSessionConfigEntry, Message } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, UsageReport } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';
import { PlanAccessService } from '../src/providers/plan-access';
import { type ProviderInboundMessage, ProviderRegistryService } from '../src/providers/service';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../src/turns/durable-chat';
import { waitIdle } from './helpers/timing';

class ReplyAdapter implements AdapterContract {
  readonly sessionId = `sess-${randomUUID().slice(0, 8)}`;
  constructor(private readonly outcome: 'completed' | 'stopped' = 'completed') {}
  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      images: false,
      usage: true,
      nativeApprovals: true,
    };
  }
  async *start(): AsyncGenerator<AdapterEvent> {
    yield { kind: 'text', text: 'ok', tokenIndex: 0 };
    if (this.outcome === 'stopped') throw new Error('adapter died');
  }
  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }
  async settle() {
    const usage: UsageReport = { inputTokens: 1, outputTokens: 1, provenance: 'reported' };
    return { outcome: 'completed' as const, observedEffects: [], usage };
  }
}

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function code(msg: Message): string {
  return msg.type === 'error' ? (msg.payload as { code: string }).code : msg.type;
}

interface Launch {
  readonly harnessId: string;
  readonly sessionConfig: readonly HarnessSessionConfigEntry[];
  readonly endpointEnv: boolean;
}

describe('partner plan launch gate', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(
    options: { readonly withPlanAccess?: boolean; readonly signedInWsl?: boolean } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-plan-gate-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    for (const id of ['codex', 'opencode', 'pi', 'claude-code']) {
      registry.setCertification(
        id,
        {
          state: 'available',
          blocker: null,
          verifiedVersion: '9.0.0',
          capabilityTestDate: '2026-12-23',
        },
        `C:\\Tools\\${id}.exe`,
      );
    }
    const signedIn = { value: true };
    let now = 0;
    const planAccess = new PlanAccessService({
      registry,
      // Every read is stale, so the gate always asks the harness again.
      now: () => (now += 60_000),
      resolveCli: (candidate) => candidate,
      runCli: async () => ({
        exitCode: 0,
        stdout: JSON.stringify(
          signedIn.value
            ? [{ id: 'openai', connections: [{ type: 'credential', method: 'oauth' }] }]
            : [],
        ),
        stderr: '',
      }),
    });
    const launches: Launch[] = [];
    let nextOutcome: 'completed' | 'stopped' = 'completed';
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-plan-gate',
      profileId: 'profile-plan-gate',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: dir,
      ...(options.withPlanAccess === false ? {} : { planAccess }),
      ...(options.signedInWsl === undefined
        ? {}
        : {
            wslHarnesses: {
              check: async () => undefined,
              status: () => [],
              launch: async (_distro: string, harnessId: string) => ({
                ...registry.resolveLaunchable(harnessId),
                wsl: { engine: null },
              }),
              plans: async () => ({ isSignedIn: async () => options.signedInWsl }),
            },
          }),
      acpAdapterFactory: (input) => {
        launches.push({
          harnessId: input.launch.manifest.harnessId,
          sessionConfig: input.launch.sessionConfig ?? [],
          endpointEnv: input.endpointEnv !== undefined,
        });
        const outcome = nextOutcome;
        nextOutcome = 'completed';
        return new ReplyAdapter(outcome);
      },
    } as DurableChatOptions);
    const providers = new ProviderRegistryService({
      worker,
      registry,
      keyStore: new ProviderKeyStore(),
      planAccess,
    });
    const provider = (type: ProviderInboundMessage['type'], payload: unknown) =>
      providers.handleCommand({
        v: 1,
        id: randomUUID(),
        type,
        payload,
      } as unknown as ProviderInboundMessage);
    const created = await chat.handleCommand(cmd('thread.create', { title: 'Plan' }));
    if (created.type !== 'thread.accepted') throw new Error(created.type);
    const threadId = (Reflect.get(created, 'payload') as { threadId: string }).threadId;
    if (options.signedInWsl !== undefined) {
      await worker.acpOp('setThreadWorktree', {
        threadId,
        rootPath: '/home/me/app',
        envKind: 'wsl',
        distro: 'Ubuntu',
      });
    }
    const send = (overrides: object = {}) =>
      chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'hello',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
          providerId: 'chatgpt-subscription',
          modelId: 'openai/gpt-6-sol',
          ...overrides,
        }),
      );
    const give = (useWiths: string[], providerId = 'chatgpt-subscription') =>
      provider('provider.bindings.set', { providerId, useWiths });
    return {
      chat,
      worker,
      threadId,
      send,
      give,
      provider,
      launches,
      signedIn,
      failNext: () => {
        nextOutcome = 'stopped';
      },
    };
  }

  test('allowed, chosen and signed in: launches on the official route with the plan model', async () => {
    const t = await setup();
    expect((await t.give(['codex', 'opencode'])).type).toBe('provider.bindings.set.result');
    expect(code(await t.send())).toBe('thread.accepted');
    await waitIdle(t.chat);
    expect(t.launches).toEqual([
      {
        harnessId: 'opencode',
        sessionConfig: [{ configId: 'model', value: 'openai/gpt-6-sol' }],
        // No endpoint overlay: ambient API keys stay scrubbed and no key is injected.
        endpointEnv: false,
      },
    ]);
  });

  test('not chosen: refused', async () => {
    const t = await setup();
    expect(code(await t.send())).toBe('harness_unavailable');
    expect(t.launches).toEqual([]);
  });

  test('not signed in: refused', async () => {
    const t = await setup();
    await t.give(['codex', 'opencode']);
    t.signedIn.value = false;
    expect(code(await t.send())).toBe('harness_unavailable');
    expect(t.launches).toEqual([]);
  });

  test("inside WSL only the sign-in of the distro's own harness counts", async () => {
    const there = await setup({ signedInWsl: true });
    await there.give(['codex', 'opencode']);
    there.signedIn.value = false;
    expect(code(await there.send())).toBe('thread.accepted');
    await waitIdle(there.chat);
    expect(there.launches[0]?.sessionConfig).toEqual([
      { configId: 'model', value: 'openai/gpt-6-sol' },
    ]);
    const onlyWindows = await setup({ signedInWsl: false });
    await onlyWindows.give(['codex', 'opencode']);
    expect(code(await onlyWindows.send())).toBe('harness_unavailable');
    expect(onlyWindows.launches).toEqual([]);
  });

  test('unlisted pair: can neither be given nor launched', async () => {
    const t = await setup();
    expect(code(await t.give(['claude-code', 'opencode'], 'claude-subscription'))).toBe(
      'unsupported_binding',
    );
    expect(code(await t.give(['codex', 'hermes']))).toBe('unsupported_binding');
    expect(
      code(await t.send({ providerId: 'claude-subscription', modelId: 'anthropic/claude' })),
    ).toBe('not_found');
    expect(t.launches).toEqual([]);
  });

  test('plan switched off, or no sign-in service: refused', async () => {
    const t = await setup();
    await t.give(['codex', 'opencode']);
    await t.provider('provider.enable', { providerId: 'chatgpt-subscription', enabled: false });
    expect(code(await t.send())).toBe('harness_unavailable');
    const bare = await setup({ withPlanAccess: false });
    await bare.give(['codex', 'opencode']);
    expect(code(await bare.send())).toBe('harness_unavailable');
  });

  test('a model outside the plan, or none, never launches as a plan turn', async () => {
    const t = await setup();
    await t.give(['codex', 'opencode']);
    expect(code(await t.send({ modelId: 'openrouter/openai/gpt-6-sol' }))).toBe('not_found');
    expect(code(await t.send({ modelId: null }))).not.toBe('thread.accepted');
    expect(t.launches).toEqual([]);
  });

  test('an ordinary OpenCode turn does not depend on the plan', async () => {
    const t = await setup();
    t.signedIn.value = false;
    await t.provider('provider.enable', { providerId: 'chatgpt-subscription', enabled: false });
    expect(code(await t.send({ providerId: undefined, modelId: undefined }))).toBe(
      'thread.accepted',
    );
    await waitIdle(t.chat);
    expect(t.launches).toEqual([{ harnessId: 'opencode', sessionConfig: [], endpointEnv: false }]);
  });

  test('taking the plan away from its own harness stops that harness, not the partner', async () => {
    const t = await setup();
    await t.give(['opencode']);
    expect(
      code(await t.send({ harnessId: 'codex', providerId: undefined, modelId: undefined })),
    ).toBe('plan_disabled');
    expect(code(await t.send())).toBe('thread.accepted');
    await waitIdle(t.chat);
    expect(t.launches.map((l) => l.harnessId)).toEqual(['opencode']);
  });

  test('a retry and a switch pass the same gate', async () => {
    const t = await setup();
    await t.give(['codex', 'opencode']);
    t.failNext();
    const sent = await t.send();
    expect(sent.type).toBe('thread.accepted');
    const { turnId } = Reflect.get(sent, 'payload') as { turnId: string };
    await waitIdle(t.chat);
    const switchTo = () =>
      t.chat.handleCommand(
        cmd('harness.switch', {
          threadId: t.threadId,
          targetRoute: 'acp',
          targetHarnessId: 'opencode',
          targetProviderId: 'chatgpt-subscription',
        }),
      );
    t.signedIn.value = false;
    const retry = () => t.chat.handleCommand(cmd('turn.retry', { threadId: t.threadId, turnId }));
    expect(code(await retry())).toBe('harness_unavailable');
    expect(code(await switchTo())).toBe('harness_unavailable');
    expect(t.launches).toHaveLength(1);
    t.signedIn.value = true;
    expect(code(await switchTo())).toBe('harness.switched');
    expect(code(await retry())).toBe('thread.accepted');
    await waitIdle(t.chat);
    expect(t.launches.at(-1)?.sessionConfig).toEqual([
      { configId: 'model', value: 'openai/gpt-6-sol' },
    ]);
  });

  test('plan access frames report state and refuse a sign-in for an unlisted pair', async () => {
    const t = await setup();
    const reply = await t.provider('provider.plan.access.get', { refresh: true });
    if (reply.type !== 'provider.plan.access') throw new Error(reply.type);
    const claude = reply.payload.access.find((p) => p.providerId === 'claude-subscription');
    expect(claude?.locked).toBe('vendor_own_apps_only');
    expect(
      code(
        await t.provider('provider.plan.signin.start', {
          providerId: 'claude-subscription',
          harnessId: 'opencode',
        }),
      ),
    ).toBe('unsupported_binding');
    t.signedIn.value = false;
    const started = await t.provider('provider.plan.signin.start', {
      providerId: 'chatgpt-subscription',
      harnessId: 'opencode',
    });
    if (started.type !== 'provider.plan.access') throw new Error(started.type);
    expect(
      started.payload.access
        .find((p) => p.providerId === 'chatgpt-subscription')
        ?.harnesses.find((h) => h.harnessId === 'opencode')?.signIn,
    ).toBe('signing_in');
  });
});
