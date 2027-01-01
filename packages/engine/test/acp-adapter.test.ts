import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { type ToolPermissionRule, ToolPermissionRuleSchema } from '@usagii/shared';
import { AcpAdapter, type AcpApprovedPermissionCall } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  dialectForHarness,
  GEMINI_ACP_DIALECT,
  GENERIC_CUSTOM_ACP_DIALECT,
  isGeminiSignInLine,
  OPENCODE_ACP_DIALECT,
} from '../src/acp/dialects';
import {
  extractUsageReport,
  normalizeSessionUpdate,
  sanitizeToolText,
  toolTitle,
} from '../src/acp/normalize';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpConnectionClosedError,
  AcpFrameTooLargeError,
  AcpInvalidResponseError,
  AcpRpcError,
  AcpTimeoutError,
  AcpUnavailableError,
} from '../src/acp/transport/errors';
import { AcpJsonRpcPeer } from '../src/acp/transport/json-rpc-peer';
import {
  containedPermissionPaths,
  inspectContainedPermissionPaths,
} from '../src/adapters/acp/acp-adapter';
import type { AdapterEvent } from '../src/adapters/contract';
import type { AnnouncedToolCalls } from '../src/security/acp-permission-call';
import { classifyTurnError } from '../src/turns/durable-chat';
import { createTempDirTracker } from './helpers/temp-dir';
import { settle as settleMs } from './helpers/timing';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const temps = createTempDirTracker();
const { dirs: tempDirs, make: tempDir } = temps;

afterEach(() => {
  temps.cleanup();
});

function makeMockLaunch(harnessId = 'custom:mock'): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:mock',
    displayName: 'Mock ACP',
    command: process.execPath,
    args: ['run', PEER_SCRIPT],
    envAllowlist: ['MOCK_ACP_MODE'],
  });
  registry.setCertification('custom:mock', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-11-22',
  });
  const base = registry.resolveLaunchable('custom:mock');
  return {
    ...base,
    manifest: {
      ...base.manifest,
      harnessId,
    },
  };
}

async function drainAdapter(
  adapter: AcpAdapter,
  turnId: string,
  prompt: string,
  approvals: ApprovalPolicyEngine,
  decision: 'allow_once' | 'allow_tool_in_thread' | 'reject_once' = 'allow_once',
  policyExtra: { readonly handoffPrefix?: string; readonly instructions?: string } = {},
): Promise<AdapterEvent[]> {
  const events: AdapterEvent[] = [];
  for await (const ev of adapter.start(
    { turnId, prompt, seed: 1 },
    { mode: 'build', ...policyExtra },
  )) {
    events.push(ev);
    if (ev.kind === 'approval_requested') {
      approvals.resolveRequest(ev.requestId, decision);
    }
  }
  return events;
}

const rule = (decision: ToolPermissionRule['decision'], matcher: string): ToolPermissionRule =>
  ToolPermissionRuleSchema.parse({ id: matcher, scope: 'user', decision, matcher });

describe('AcpAdapter end-to-end against scripted mock-acp-peer', () => {
  test('probes, streams tool/plan/unknown updates, injects handoff once, and settles with reported usage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-plan-'));
    tempDirs.push(dir);
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-1',
      approvals,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'tool_and_plan' },
    });

    const caps = await adapter.probe();
    expect(caps.routeKind).toBe('officialBinary');
    expect(caps.nativeApprovals).toBe(true);

    // Settling before start returns clean empty result.
    const preSettle = await adapter.settle();
    expect(preSettle.outcome).toBe('completed');

    const events = await drainAdapter(
      adapter,
      'turn-1',
      'TRIGGER_TOOL_AND_PLAN',
      approvals,
      'allow_once',
      {
        handoffPrefix: 'PRIOR_HANDOFF_CONTEXT',
        instructions: 'SYSTEM_INSTRUCTIONS',
      },
    );
    expect(adapter.sessionId).toBe('mock-acp-sess-1');
    expect(events.some((e) => e.kind === 'tool_call')).toBe(true);
    const toolUpdate = events.find((e) => e.kind === 'tool_call_update');
    expect(toolUpdate?.kind).toBe('tool_call_update');
    if (toolUpdate?.kind === 'tool_call_update') {
      expect(toolUpdate.exitCode).toBe(0);
      expect(toolUpdate.summary).toBe('ok');
    }
    expect(events.some((e) => e.kind === 'plan')).toBe(true);
    expect(
      events.some((e) => e.kind === 'unknown_update' && e.variant === 'future_experimental_event'),
    ).toBe(true);
    const textChunk = events.find((e) => e.kind === 'text');
    expect(textChunk?.kind === 'text' && textChunk.text).toContain('PRIOR_HANDOFF_CONTEXT');

    const settled = await adapter.settle();
    expect(settled.outcome).toBe('completed');
    expect(settled.usage).toEqual({ inputTokens: 20, outputTokens: 15, provenance: 'reported' });
    expect(settled.observedEffects.length).toBeGreaterThan(0);

    // Calling requestStop after settle reports already_done.
    expect(await adapter.requestStop()).toEqual({ stopped: false, reason: 'already_done' });
    await adapter.dispose();
  });

  test('supports session/load resume and fragmented UTF-8 thought/text chunks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-load-'));
    tempDirs.push(dir);
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-2',
      approvals,
      resumeSessionId: 'resumed-sess-9',
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'fragments' },
    });

    const events = await drainAdapter(adapter, 'turn-2', 'TRIGGER_FRAGMENTS', approvals);
    expect(adapter.sessionId).toBe('resumed-sess-9');
    expect(events.some((e) => e.kind === 'thought' && e.text.includes('Thinking'))).toBe(true);
    expect(events.some((e) => e.kind === 'text' && e.text.includes('世界🌊'))).toBe(true);
    await adapter.dispose();
  });

  test('handles permission approval + worktree write, rejection, and traversal blocking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-perm-'));
    tempDirs.push(dir);

    // Allow approval + brokered fs write.
    const approvalsAllow = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const allowAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-3',
      approvals: approvalsAllow,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'approval_write' },
    });
    const allowEvents = await drainAdapter(
      allowAdapter,
      'turn-3',
      'TRIGGER_APPROVAL_WRITE',
      approvalsAllow,
      'allow_once',
    );
    expect(allowEvents.some((e) => e.kind === 'approval_requested')).toBe(true);
    expect(allowEvents.some((e) => e.kind === 'approval_resolved')).toBe(true);
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('approved write payload');
    await allowAdapter.dispose();

    // Reject approval yields stopped outcome.
    const approvalsReject = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const rejectAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-4',
      approvals: approvalsReject,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'approval_write' },
    });
    await drainAdapter(
      rejectAdapter,
      'turn-4',
      'TRIGGER_APPROVAL_WRITE',
      approvalsReject,
      'reject_once',
    );
    expect((await rejectAdapter.settle()).outcome).toBe('stopped');
    await rejectAdapter.dispose();

    // Path traversal read is blocked by WorktreeBroker without crashing the turn.
    const approvalsTrav = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const travAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-5',
      approvals: approvalsTrav,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'traversal' },
    });
    const travEvents = await drainAdapter(
      travAdapter,
      'turn-5',
      'TRIGGER_TRAVERSAL',
      approvalsTrav,
    );
    const travText = travEvents.find((e) => e.kind === 'text');
    expect(travText?.kind === 'text' && travText.text).toBe('traversal_blocked');
    await travAdapter.dispose();
  });

  test('a deny rule sees a command from an update that the chat cannot show', async () => {
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      rules: [rule('deny', 'Bash(rm *)')],
    });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: tempDir('usagii-acp-announced-'),
      threadId: 'thread-announced-command',
      approvals,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'announced_command' },
    });
    const events = await drainAdapter(adapter, 'turn-announced', 'go', approvals);
    expect(events.flatMap((e) => (e.kind === 'text' ? [e.text] : []))).toEqual(['reject_once']);
    await adapter.dispose();
  });

  test('fails closed with AcpAuthRequiredError on 401 and Gemini sign-in prompt, and stops hanging peers cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-auth-'));
    tempDirs.push(dir);

    for (const mode of ['auth_401', 'gemini_signin'] as const) {
      const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
      const adapter = new AcpAdapter({
        launch: makeMockLaunch('gemini-cli'),
        dialect: GEMINI_ACP_DIALECT,
        worktreeRoot: dir,
        threadId: `thread-${mode}`,
        approvals,
        baseEnv: { ...process.env, MOCK_ACP_MODE: mode },
      });
      for await (const _ev of adapter.start(
        { turnId: 'turn-auth', prompt: 'hi', seed: 1 },
        { mode: 'ask' },
      )) {
        // Consume queue until close.
      }
      let caught: unknown;
      try {
        await adapter.settle();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AcpAuthRequiredError);
      await adapter.dispose();
    }

    const approvalsHang = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const hangAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-hang',
      approvals: approvalsHang,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'spawn_hang' },
    });
    const events: AdapterEvent[] = [];
    const iter = hangAdapter
      .start({ turnId: 'turn-hang', prompt: 'TRIGGER_SPAWN_HANG', seed: 1 }, { mode: 'build' })
      [Symbol.asyncIterator]();
    const first = await iter.next();
    if (!first.done) events.push(first.value);
    expect(await hangAdapter.requestStop()).toEqual({ stopped: true, reason: 'requested' });
    while (!(await iter.next()).done) {
      // Drain closed queue.
    }
    expect((await hangAdapter.settle()).outcome).toBe('stopped');
    await hangAdapter.dispose();
  });
});

describe('ACP dialects, normalization, errors, and JSON-RPC peer edge paths', () => {
  test('dialects classify auth errors, rate/quota failures, tool updates, and session load', () => {
    expect(dialectForHarness('gemini-cli')).toBe(GEMINI_ACP_DIALECT);
    expect(dialectForHarness('opencode')).toBe(OPENCODE_ACP_DIALECT);
    expect(dialectForHarness('custom:other')).toBe(GENERIC_CUSTOM_ACP_DIALECT);

    expect(GEMINI_ACP_DIALECT.isAuthRequired(new AcpAgentError(401, 'unauth'))).toBe(true);
    expect(GEMINI_ACP_DIALECT.isAuthRequired(new AcpAgentError(500, 'err'))).toBe(false);
    expect(GEMINI_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(429, 'slow'))).toBe(
      'rate_limit',
    );
    expect(GEMINI_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(500, 'err'))).toBe('unknown');
    expect(GEMINI_ACP_DIALECT.normalizeToolUpdate({ a: 1 })).toEqual({ a: 1 });
    expect(
      GEMINI_ACP_DIALECT.supportsSessionLoad({ agentCapabilities: { loadSession: true } }),
    ).toBe(true);
    expect(GEMINI_ACP_DIALECT.supportsSessionLoad(null)).toBe(false);
    expect(isGeminiSignInLine('not a google url')).toBe(false);

    expect(
      OPENCODE_ACP_DIALECT.isAuthRequired(new AcpAgentError(-32000, 'Authentication required')),
    ).toBe(true);
    // A bare JSON-RPC server error is no longer treated as a sign-in prompt.
    expect(OPENCODE_ACP_DIALECT.isAuthRequired(new AcpAgentError(-32000, 'auth'))).toBe(false);
    expect(OPENCODE_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(429, 'rate'))).toBe(
      'rate_limit',
    );
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(
        new AcpAgentError(-32001, 'quota', { status: 402 }),
      ),
    ).toBe('provider_failure');
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(
        new AcpAgentError(-32001, 'limited', { errorName: 'provider.rate-limit' }),
      ),
    ).toBe('rate_limit');
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(
        new AcpAgentError(-32001, 'sess', { service: 'session' }),
      ),
    ).toBe('provider_failure');
    expect(OPENCODE_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(500, 'other', {}))).toBe(
      'unknown',
    );
    expect(
      OPENCODE_ACP_DIALECT.normalizeToolUpdate({
        rawOutput: { metadata: { exit: 2, output: 'failed step' } },
      }),
    ).toMatchObject({ rawOutput: { outputSummary: 'failed step', exitCode: 2 } });
    expect(OPENCODE_ACP_DIALECT.normalizeToolUpdate({ rawOutput: {} })).toEqual({ rawOutput: {} });
    expect(
      OPENCODE_ACP_DIALECT.supportsSessionLoad({
        agentCapabilities: { sessionCapabilities: { load: {} } },
      }),
    ).toBe(true);

    expect(GENERIC_CUSTOM_ACP_DIALECT.isAuthRequired(new AcpAgentError(401, 'x'))).toBe(true);
    expect(GENERIC_CUSTOM_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(429, 'x'))).toBe(
      'rate_limit',
    );
    expect(GENERIC_CUSTOM_ACP_DIALECT.normalizeToolUpdate({ k: 1 })).toEqual({ k: 1 });
    expect(GENERIC_CUSTOM_ACP_DIALECT.supportsSessionLoad({})).toBe(false);
  });

  test('normalizeSessionUpdate, sanitizeToolText, extractUsageReport, and error constructors behave consistently', () => {
    const counters = { tokenIndex: 0, ordinal: 0 };
    expect(normalizeSessionUpdate({}, counters)).toBeNull();
    expect(
      normalizeSessionUpdate(
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 't1',
            title: 'Read C:\\secret\\file.ts',
          },
        },
        counters,
      ),
    ).toMatchObject({ kind: 'tool_call', title: 'Read file.ts' });
    // Two paths, or a command, never shrink to one name.
    expect(toolTitle('Delete C:\\a\\b.txt and /home/x')).toBe('Delete [path] and [path]');
    expect(toolTitle('rm -rf /home/alice/x')).toBe('rm -rf [path]');
    expect(toolTitle('Read `C:\\My Work\\my notes.txt`')).toBe('Read my notes.txt');
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't1',
            rawOutput: 'Failed in \\\\server\\share\\file and /Users/alice/x',
          },
        },
        counters,
      ),
    ).toMatchObject({ kind: 'tool_call_update', summary: 'Failed in [path] and [path]' });
    expect(
      ['Answer', ' as', ' Builder\n\nNext'].map((text) =>
        normalizeSessionUpdate(
          { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } },
          counters,
        ),
      ),
    ).toMatchObject([
      { kind: 'thought', text: 'Answer' },
      { kind: 'thought', text: ' as' },
      { kind: 'thought', text: ' Builder\n\nNext' },
    ]);
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Check C:\\secret\\file.ts now' },
          },
        },
        counters,
      ),
    ).toMatchObject({ kind: 'thought', text: 'Check [path] now' });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 't2',
            kind: 'search',
            locations: [{ path: 'C:\\repo\\src\\a.ts' }, 'src/b.ts'],
            rawInput: {
              query: 'lisbon',
              url: 'https://example.com/guide',
              command: 'rg foo',
              description: 'Search repo for foo',
              paths: ['/Users/alice/repo/c.ts'],
            },
          },
        },
        counters,
      ),
    ).toMatchObject({
      kind: 'tool_call',
      paths: ['a.ts', 'src/b.ts', 'c.ts'],
      urls: ['https://example.com/guide'],
      query: 'lisbon',
      command: 'rg foo',
      description: 'Search repo for foo',
    });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't3',
            title: 'Run tests',
            rawInput: {
              cmd: ['bun', 'test'],
              description: 'Execute test suite',
            },
          },
        },
        counters,
      ),
    ).toMatchObject({
      kind: 'tool_call_update',
      title: 'Run tests',
      command: 'bun test',
      description: 'Execute test suite',
    });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't2',
            locations: [{ path: '/home/dev/out.txt' }],
            rawInput: { urls: ['https://example.com/two', 'ftp://ignored'] },
          },
        },
        counters,
      ),
    ).toMatchObject({
      kind: 'tool_call_update',
      paths: ['out.txt'],
      urls: ['https://example.com/two'],
    });
    expect(sanitizeToolText('a'.repeat(5000)).length).toBe(4096);

    expect(extractUsageReport({ usage: { inputTokens: 4, outputTokens: 9 } })).toEqual({
      inputTokens: 4,
      outputTokens: 9,
      provenance: 'reported',
    });
    expect(extractUsageReport({})).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      provenance: 'unavailable',
    });

    expect(new AcpRpcError(-32001, 'rpc').name).toBe('AcpRpcError');
    expect(new AcpAgentError(-32002, 'agent').code).toBe(-32002);
    expect(new AcpAuthRequiredError().blocker).toBe('auth_required');
    expect(new AcpInvalidResponseError().code).toBe(-32603);
    expect(new AcpFrameTooLargeError('m', 20, 10).maxBytes).toBe(10);
    expect(new AcpConnectionClosedError().name).toBe('AcpConnectionClosedError');
    expect(new AcpTimeoutError('initialize', 50).method).toBe('initialize');
    expect(new AcpUnavailableError('binary_not_found').blocker).toBe('binary_not_found');
  });

  test('AcpJsonRpcPeer handles request timeout, abort signal, incoming RPC handlers, and drain/close', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies: string[] = [];
    output.on('data', (chunk) => replies.push(chunk.toString('utf8')));
    const otherLines: string[] = [];

    const peer = new AcpJsonRpcPeer(
      input,
      output,
      {
        onOtherLine: (line) => otherLines.push(line),
        onRequest: async (method, params) => {
          if (method === 'ok') return { echo: params };
          if (method === 'fail') throw new AcpRpcError(-32005, 'custom fail');
          throw new Error('boom');
        },
      },
      { requestTimeoutMs: 40 },
    );

    await peer.notify('client/hello', { ok: true });
    expect(replies.join('')).toContain('client/hello');

    // Timeout path.
    let timeoutErr: unknown;
    try {
      await peer.request('slow/method');
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(AcpTimeoutError);

    // AbortSignal path.
    const ac = new AbortController();
    const abortedCall = peer.request('abort/me', {}, { signal: ac.signal });
    ac.abort();
    let abortErr: unknown;
    try {
      await abortedCall;
    } catch (err) {
      abortErr = err;
    }
    expect(abortErr).toBeInstanceOf(AcpConnectionClosedError);

    // Incoming requests: ok, custom RPC error, generic error.
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'req-ok', method: 'ok', params: { x: 1 } })}\n`,
    );
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'req-ok', method: 'ok', params: { x: 2 } })}\n`,
    );
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'req-fail', method: 'fail' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'req-boom', method: 'other' })}\n`);
    await Bun.sleep(30);
    const outText = replies.join('');
    expect(outText).toContain('"echo":{"x":1}');
    expect(outText).toContain('-32005');
    expect(outText).toContain('ACP client handler failed');

    peer.cancelIncomingRequests();
    input.write('trailing non-json line');
    peer.drainNotifications();
    input.end();
    await Bun.sleep(20);
    expect(otherLines).toContain('trailing non-json line');
    peer.close();
  });

  test('classifyTurnError maps auth/expired-key errors to fixed messages without leaking secrets', () => {
    const secret = 'sk-or-v1-super-secret-marker-9999';
    const authRes = classifyTurnError(new Error(`HTTP 401 unauthorized for api key ${secret}`));
    expect(authRes.errorCode).toBe('auth_expired');
    expect(authRes.errorMessage).toContain('API key expired or invalid');
    expect(authRes.errorMessage).not.toContain(secret);

    const acpAuthRes = classifyTurnError(new AcpAuthRequiredError(`expired token ${secret}`));
    expect(acpAuthRes.errorCode).toBe('auth_expired');
    expect(acpAuthRes.errorMessage).not.toContain(secret);

    const limit = classifyTurnError(
      new Error("You've hit your 5-hour limit · resets 6am (Australia/Brisbane)"),
    );
    expect(limit.errorCode).toBe('rate_limited');
    expect(limit.errorMessage).toContain('It resets 6am (Australia/Brisbane).');

    // Bare "expired" unrelated to auth must not misclassify as auth_expired.
    const nonAuthRes = classifyTurnError(new Error(`local cache entry expired ${secret}`));
    expect(nonAuthRes.errorCode).toBe('adapter_failed');
    expect(nonAuthRes.errorMessage).not.toContain(secret);

    const closedRes = classifyTurnError(new AcpConnectionClosedError(`closed ${secret}`));
    expect(closedRes.errorCode).toBe('connection_closed');
    expect(closedRes.errorMessage).not.toContain(secret);
  });
});

describe('AcpAdapter permission paths, hook lifecycles, and terminal/create approvals', () => {
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  const callbackOf = (adapter: AcpAdapter) =>
    (
      adapter as unknown as {
        handleClientCallback: (m: string, p: unknown, s: AbortSignal) => Promise<unknown>;
      }
    ).handleClientCallback.bind(adapter);

  const allowAll = {
    requestApproval: async () => ({ decision: 'allow_once', reason: 'user_decision' }),
    cancelAllPending: () => undefined,
  } as unknown as ApprovalPolicyEngine;

  const PERMISSION_PARAMS = {
    sessionId: 'sess-1',
    toolCall: { toolCallId: 'call-1', title: 'Edit file', kind: 'edit' },
    options: [{ optionId: 'allow', kind: 'allow_once' }],
  };

  const settle = () => settleMs(15);

  test('a command allowed once in the harness runs here without a second question, exactly once', async () => {
    const root = tempDir('usagii-one-question-');
    const asked: string[] = [];
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-one-question',
      approvals: {
        requestApproval: async (request: { title: string }) => {
          asked.push(request.title);
          return { decision: 'allow_once', reason: 'user_decision' };
        },
        evaluateRules: () => ({ decision: null, rule: null }),
        cancelAllPending: () => undefined,
      } as unknown as ApprovalPolicyEngine,
    });
    // What the call said it was, before CodeBuddy asks with only its id.
    (
      adapter as unknown as { announcedTools: Map<string, { title: string; kind: string }> }
    ).announcedTools.set('call-1', { title: 'echo hi', kind: 'execute' });
    const callback = callbackOf(adapter);
    const signal = new AbortController().signal;
    await callback(
      'session/request_permission',
      {
        sessionId: 's',
        toolCall: { toolCallId: 'call-1', rawInput: { command: 'echo hi' } },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      },
      signal,
    );
    expect(asked).toEqual(['echo hi']);
    const run = { sessionId: 's', command: 'echo hi' };
    await callback('terminal/create', run, signal).catch(() => undefined);
    expect(asked).toHaveLength(1);
    await callback('terminal/create', run, signal).catch(() => undefined);
    await callback('terminal/create', { ...run, command: 'echo other' }, signal).catch(
      () => undefined,
    );
    expect(asked.slice(1)).toEqual([
      'Execute worktree command: echo hi',
      'Execute worktree command: echo other',
    ]);
    // The same for a file; the write itself may carry `_meta`, which ACP allows anywhere.
    const path = join(root, 'a.txt');
    await callback(
      'session/request_permission',
      {
        sessionId: 's',
        toolCall: {
          toolCallId: 'call-2',
          title: 'Write',
          kind: 'other',
          rawInput: { file_path: path },
        },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      },
      signal,
    );
    const before = asked.length;
    const write = { sessionId: 's', path, content: 'hi', _meta: { 'codebuddy.ai/x': 1 } };
    await callback('fs/write_text_file', write, signal);
    expect(readFileSync(path, 'utf8')).toBe('hi');
    expect(asked).toHaveLength(before);
    await callback('fs/write_text_file', write, signal);
    expect(asked).toHaveLength(before + 1);
    await adapter.dispose();
  });

  test('a rule sees what the call was announced as when the request carries only its id', async () => {
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      rules: [rule('deny', 'Bash(rm *)')],
    });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: tempDir('usagii-announced-'),
      threadId: 'thread-announced',
      approvals,
    });
    const { announcedTools } = adapter as unknown as { announcedTools: AnnouncedToolCalls };
    const update = {
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      title: 'rm -rf x',
      kind: 'execute',
    };
    announcedTools.remember({ update });
    const reply = await callbackOf(adapter)(
      'session/request_permission',
      {
        sessionId: 's',
        toolCall: { toolCallId: 'c' },
        options: [
          { optionId: 'allow', kind: 'allow_once' },
          { optionId: 'reject', kind: 'reject_once' },
        ],
      },
      new AbortController().signal,
    );
    expect(reply).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } });
    await adapter.dispose();
  });

  test('a tool that asks by itself skips the question, but not with a command or against a rule', async () => {
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('deny', 'Bash(rm *)'), rule('deny', 'Read(.env)')],
    });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: tempDir('usagii-asks-itself-'),
      threadId: 'thread-asks-itself',
      approvals,
      asksItself: (title) => title === 'mcp__docs__search',
    });
    const ask = async (rawInput: object) => {
      const reply = callbackOf(adapter)(
        'session/request_permission',
        {
          sessionId: 's',
          toolCall: { toolCallId: 'c', title: 'mcp__docs__search', kind: 'other', rawInput },
          options: [
            { optionId: 'allow', kind: 'allow_once' },
            { optionId: 'reject', kind: 'reject_once' },
          ],
        },
        new AbortController().signal,
      );
      await settle();
      const cards = approvals.listPending();
      for (const card of cards) approvals.resolveRequest(card.requestId, 'reject_once');
      const { outcome } = (await reply) as { outcome: { optionId?: string } };
      return [cards.length, outcome.optionId];
    };
    expect(await ask({ query: 'rules' })).toEqual([0, 'allow']);
    expect(await ask({ command: 'rm -rf x' })).toEqual([0, 'reject']);
    expect(await ask({ command: 'ls' })).toEqual([1, 'reject']);
    expect(await ask({ path: '.env' })).toEqual([0, 'reject']);
    await adapter.dispose();
  });

  test('a yes for the chat to one announced command never covers another with its title', async () => {
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: tempDir('usagii-announced-grant-'),
      threadId: 'thread-announced-grant',
      approvals,
    });
    const { announcedTools } = adapter as unknown as { announcedTools: AnnouncedToolCalls };
    const cards = async (toolCallId: string, command: string) => {
      announcedTools.set(toolCallId, {
        title: 'Run tests',
        kind: 'execute',
        rawInput: { command },
      });
      const reply = callbackOf(adapter)(
        'session/request_permission',
        {
          sessionId: 's',
          toolCall: { toolCallId },
          options: [{ optionId: 'allow', kind: 'allow_once' }],
        },
        new AbortController().signal,
      );
      await settle();
      const asked = approvals.listPending();
      for (const card of asked) approvals.resolveRequest(card.requestId, 'allow_tool_in_thread');
      await reply;
      return asked.length;
    };
    expect(await cards('a', 'npm test')).toBe(1);
    expect(await cards('b', 'npm test')).toBe(0);
    expect(await cards('c', 'rm -rf src')).toBe(1);
    await adapter.dispose();
  });

  test('a denied command is refused when the call names a harmless one too', async () => {
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: tempDir('usagii-two-commands-'),
      threadId: 'thread-two-commands',
      approvals: new ApprovalPolicyEngine({
        defaultMode: 'allow',
        rules: [rule('deny', 'Bash(rm *)')],
      }),
    });
    const answer = async (rawInput: object) => {
      const reply = await callbackOf(adapter)(
        'session/request_permission',
        {
          sessionId: 's',
          toolCall: { toolCallId: 'c', title: 'Tidy up', kind: 'execute', rawInput },
          options: [
            { optionId: 'allow', kind: 'allow_once' },
            { optionId: 'reject', kind: 'reject_once' },
          ],
        },
        new AbortController().signal,
      );
      return (reply as { outcome: { optionId?: string } }).outcome.optionId;
    };
    const script = "bash -c 'rm -rf build'";
    expect(await answer({ command: script, cmd: 'echo safe' })).toBe('reject');
    expect(await answer({ command: 'echo safe', cmd: script })).toBe('reject');
    expect(await answer({ command: 'echo safe', cmd: 'ls' })).toBe('allow');
    await adapter.dispose();
  });

  test('a request with only an id keeps the announced file for the checkpoint and the command as approved', async () => {
    const root = tempDir('usagii-announced-paths-');
    const prepared: AcpApprovedPermissionCall[] = [];
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-announced-paths',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'allow' }),
      onBeforeApprovedPermission: (call) => {
        prepared.push(call);
      },
    });
    const { announcedTools, approvedCalls } = adapter as unknown as {
      announcedTools: AnnouncedToolCalls;
      approvedCalls: { readonly size: number };
    };
    const path = join(root, 'a.ts');
    announcedTools.set('edit', { title: 'Edit', kind: 'edit', locations: [{ path }] });
    announcedTools.set('run', { title: 'List', kind: 'execute', rawInput: { command: 'ls' } });
    for (const toolCallId of ['edit', 'run']) {
      await callbackOf(adapter)(
        'session/request_permission',
        {
          sessionId: 's',
          toolCall: { toolCallId },
          options: [{ optionId: 'allow', kind: 'allow_once' }],
        },
        new AbortController().signal,
      );
    }
    const paths = containedPermissionPaths(root, { locations: [{ path }] });
    expect(paths).toHaveLength(1);
    expect(prepared.map((call) => call.paths)).toEqual([paths, undefined]);
    expect(approvedCalls.size).toBe(2);
    await adapter.dispose();
  });

  test('a yes in the harness never lifts a rule that denies the write itself', async () => {
    const root = tempDir('usagii-yes-then-deny-');
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      // Such as a role that may edit files but not create them.
      toolPolicy: (call) => (call.toolName === 'fs/write_text_file' ? 'deny' : 'inherit'),
    });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('codebuddy-code'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-yes-then-deny',
      approvals,
    });
    const callback = callbackOf(adapter);
    const signal = new AbortController().signal;
    const path = join(root, 'a.txt');
    const asked = callback(
      'session/request_permission',
      {
        sessionId: 's',
        toolCall: { toolCallId: 'w', title: 'Write', kind: 'other', rawInput: { file_path: path } },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      },
      signal,
    );
    await settle();
    const [card] = approvals.listPending();
    approvals.resolveRequest(card?.requestId ?? '', 'allow_once');
    expect(await asked).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    await callback('fs/write_text_file', { sessionId: 's', path, content: 'hi' }, signal).catch(
      () => undefined,
    );
    expect(existsSync(path)).toBe(false);
    await adapter.dispose();
  });

  test('a file read allowed once in the harness is read here without a second question, exactly once', async () => {
    const root = tempDir('usagii-one-read-');
    const path = join(root, 'a.txt');
    writeFileSync(path, 'hi');
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'always' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-one-read',
      approvals,
    });
    const callback = callbackOf(adapter);
    let cards = 0;
    const answered = async (method: string, params: unknown) => {
      const reply = callback(method, params, new AbortController().signal);
      await settle();
      for (const card of approvals.listPending()) {
        cards += 1;
        approvals.resolveRequest(card.requestId, 'allow_once');
      }
      return reply;
    };
    await answered('session/request_permission', {
      sessionId: 's',
      toolCall: { toolCallId: 'r', title: 'Read a.txt', kind: 'read', locations: [{ path }] },
      options: [{ optionId: 'allow', kind: 'allow_once' }],
    });
    expect(cards).toBe(1);
    await answered('fs/read_text_file', { sessionId: 's', path });
    expect(cards).toBe(1);
    await answered('fs/read_text_file', { sessionId: 's', path });
    expect(cards).toBe(2);
    await adapter.dispose();
  });

  describe('a yes in the harness covers here only what it was given for', () => {
    /** An adapter in a folder with `files`, and `cards`: how many questions one call raises, and its answer. */
    const setUp = (
      files: Readonly<Record<string, string>>,
      rules: readonly ToolPermissionRule[],
      options: Partial<ConstructorParameters<typeof AcpAdapter>[0]> = {},
    ) => {
      const root = tempDir('usagii-covered-');
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), text);
      }
      const approvals =
        options.approvals ?? new ApprovalPolicyEngine({ defaultMode: 'ask', rules: [...rules] });
      const adapter = new AcpAdapter({
        launch: makeMockLaunch('codebuddy-code'),
        dialect: OPENCODE_ACP_DIALECT,
        worktreeRoot: root,
        threadId: 'thread-covered',
        approvals,
        ...options,
      });
      const { announcedTools } = adapter as unknown as { announcedTools: AnnouncedToolCalls };
      const cards = async (
        method: string,
        params: unknown,
        decision: 'allow_once' | 'allow_tool_in_thread' | 'reject_once',
      ) => {
        const reply = callbackOf(adapter)(method, params, new AbortController().signal);
        const done = reply.then(
          (value) => {
            // A refused permission is an ordinary answer too.
            const outcome = (value as { outcome?: { optionId?: string } } | undefined)?.outcome;
            return outcome ? (outcome.optionId ?? 'cancelled') : 'done';
          },
          () => 'failed',
        );
        await settle();
        const asked = approvals.listPending();
        for (const card of asked) approvals.resolveRequest(card.requestId, decision);
        return [asked.length, await done];
      };
      let calls = 0;
      const request = (
        call: Parameters<AnnouncedToolCalls['set']>[1],
        decision: 'allow_once' | 'allow_tool_in_thread' = 'allow_once',
      ) => {
        calls += 1;
        const toolCallId = `call-${calls}`;
        announcedTools.set(toolCallId, call);
        const params = {
          sessionId: 's',
          toolCall: { toolCallId },
          options: [{ optionId: 'allow', kind: 'allow_once' }],
        };
        return cards('session/request_permission', params, decision);
      };
      return { root, adapter, cards, request };
    };

    test('a read, or a rule for a tool by name, is no yes to a write', async () => {
      const rules = [rule('allow', 'Read'), rule('allow', 'mcp__docs__open')];
      const { root, adapter, cards, request } = setUp({ 'notes.md': 'old' }, rules);
      const path = join(root, 'notes.md');
      const write = { sessionId: 's', path, content: 'new' };
      const call = { kind: 'other', locations: [{ path: 'notes.md' }] };
      for (const title of ['Read notes.md', 'mcp__docs__open']) {
        expect(await request({ ...call, title })).toEqual([0, 'allow']);
        expect(await cards('fs/write_text_file', write, 'reject_once')).toEqual([1, 'failed']);
        expect(readFileSync(path, 'utf8')).toBe('old');
      }
      const named = { ...call, kind: 'edit', title: 'mcp__docs__open' };
      expect(await request(named)).toEqual([0, 'allow']);
      expect(await cards('fs/write_text_file', write, 'reject_once')).toEqual([1, 'failed']);
      // A card for a tool that writes still covers its one write.
      expect(await request({ ...call, title: 'Write notes.md' })).toEqual([1, 'allow']);
      expect(await cards('fs/write_text_file', write, 'reject_once')).toEqual([0, 'done']);
      expect(readFileSync(path, 'utf8')).toBe('new');
      await adapter.dispose();
    });

    test('a chat-wide yes to a tool by name covers one write, a yes to Write each of its own', async () => {
      const { root, adapter, cards, request } = setUp({}, []);
      const write = { sessionId: 's', path: join(root, 'notes.md'), content: 'new' };
      for (const [title, later] of [
        ['mcp__docs__save', 1],
        ['Write notes.md', 0],
      ] as const) {
        const call = { title, kind: 'other', locations: [{ path: 'notes.md' }] };
        expect(await request(call, 'allow_tool_in_thread')).toEqual([1, 'allow']);
        expect(await cards('fs/write_text_file', write, 'allow_once')).toEqual([0, 'done']);
        expect(await request(call)).toEqual([0, 'allow']);
        expect(await cards('fs/write_text_file', write, 'allow_once')).toEqual([later, 'done']);
      }
      await adapter.dispose();
    });

    test('a yes to a tool by name is no yes to its command in a terminal', async () => {
      const call = { title: 'mcp__x__run', kind: 'other', rawInput: { command: 'rm -rf build' } };
      const terminal = { sessionId: 's', command: 'rm -rf build' };
      const byRule = setUp({}, [rule('allow', 'mcp__x__run')]);
      expect(await byRule.request(call)).toEqual([0, 'allow']);
      expect(await byRule.cards('terminal/create', terminal, 'reject_once')).toEqual([1, 'failed']);
      await byRule.adapter.dispose();

      const byChat = setUp({}, []);
      expect(await byChat.request(call, 'allow_tool_in_thread')).toEqual([1, 'allow']);
      expect(await byChat.request(call)).toEqual([0, 'allow']);
      expect(await byChat.cards('terminal/create', terminal, 'reject_once')).toEqual([1, 'failed']);
      await byChat.adapter.dispose();
    });

    test('a file swapped after the question is asked about again', async () => {
      const swap: { root?: string } = {};
      const { root, adapter, cards, request } = setUp(
        { 'open/a.txt': 'a', 'other/a.txt': 'b' },
        [rule('ask', 'Read')],
        {
          onBeforeApprovedPermission: () => {
            const folder = join(swap.root ?? '', 'open');
            renameSync(folder, `${folder}-before`);
            symlinkSync(join(swap.root ?? '', 'other'), folder, 'junction');
          },
        },
      );
      swap.root = root;
      const call = { title: 'Read', kind: 'read', locations: [{ path: 'open/a.txt' }] };
      expect(await request(call)).toEqual([1, 'allow']);
      const read = { sessionId: 's', path: join(root, 'other', 'a.txt') };
      expect(await cards('fs/read_text_file', read, 'reject_once')).toEqual([1, 'failed']);
      await adapter.dispose();
    });

    test('an edit nobody was asked about does not answer for a write that has to be asked', async () => {
      const policy = (call: { readonly toolName: string }): 'ask' | 'inherit' =>
        call.toolName === 'fs/write_text_file' ? 'ask' : 'inherit';
      for (const [mode, asked, later] of [
        ['allow', 0, 1],
        ['ask', 1, 0],
      ] as const) {
        const approvals = new ApprovalPolicyEngine({ defaultMode: mode, toolPolicy: policy });
        const { root, adapter, cards, request } = setUp({}, [], { approvals });
        const call = { title: 'Edit a.txt', kind: 'edit', locations: [{ path: 'a.txt' }] };
        expect(await request(call)).toEqual([asked, 'allow']);
        const write = { sessionId: 's', path: join(root, 'a.txt'), content: 'new' };
        expect(await cards('fs/write_text_file', write, 'allow_once')).toEqual([later, 'done']);
        await adapter.dispose();
      }
    });

    test('an allow for certain files goes by the files, not by the title', async () => {
      const { root, adapter, cards, request } = setUp({}, [rule('allow', 'Edit(*.md)')]);
      const call = { title: 'Write guide.md', kind: 'other' };
      const file = (path: string) => ({ ...call, locations: [{ path }] });
      expect(await request(file('secret.txt'))).toEqual([1, 'allow']);
      expect(await request(call)).toEqual([1, 'allow']);
      expect(await request(file('guide.md'))).toEqual([0, 'allow']);
      const write = { sessionId: 's', path: join(root, 'guide.md'), content: 'new' };
      expect(await cards('fs/write_text_file', write, 'reject_once')).toEqual([0, 'done']);
      await adapter.dispose();
    });
  });

  test('a yes for a file covers another spelling of its name only where that is the same file', async () => {
    const cards = async (caseSensitive: boolean) => {
      const root = tempDir('usagii-read-case-');
      if (caseSensitive && process.platform === 'win32') {
        // Not every Windows can do this; then both rounds check the same thing.
        Bun.spawnSync(['fsutil', 'file', 'setCaseSensitiveInfo', root, 'enable']);
      }
      for (const name of ['a.txt', 'A.txt']) writeFileSync(join(root, name), 'hi');
      const approvals = new ApprovalPolicyEngine({ defaultMode: 'always' });
      const adapter = new AcpAdapter({
        launch: makeMockLaunch('opencode'),
        dialect: OPENCODE_ACP_DIALECT,
        worktreeRoot: root,
        threadId: 'thread-read-case',
        approvals,
      });
      const asks = async (method: string, params: unknown) => {
        const reply = callbackOf(adapter)(method, params, new AbortController().signal);
        await settle();
        const asked = approvals.listPending();
        for (const card of asked) approvals.resolveRequest(card.requestId, 'allow_once');
        await reply;
        return asked.length;
      };
      const allowed = await asks('session/request_permission', {
        sessionId: 's',
        toolCall: { toolCallId: 'r', title: 'Read', kind: 'read', locations: [{ path: 'a.txt' }] },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      });
      const other = await asks('fs/read_text_file', { sessionId: 's', path: join(root, 'A.txt') });
      await adapter.dispose();
      return { allowed, other, files: readdirSync(root).length };
    };
    for (const caseSensitive of [false, true]) {
      const { allowed, other, files } = await cards(caseSensitive);
      expect(allowed).toBe(1);
      expect(other).toBe(files === 2 ? 1 : 0);
    }
  });

  test('AcpAdapter commits the release synchronously (a pending release promise never delays the reply)', async () => {
    const root = tempDir('usagii-r4-adapter-');
    const order: string[] = [];
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-r4',
      approvals: allowAll,
      onBeforeApprovedPermission: async () => {
        await Bun.sleep(5);
        order.push('prepared');
      },
      onApprovedPermissionReleased: (() => {
        order.push('released');
        return new Promise<void>(() => {});
      }) as unknown as (call: AcpApprovedPermissionCall) => void,
    });
    const reply = await callbackOf(adapter)(
      'session/request_permission',
      {
        sessionId: 's',
        toolCall: { toolCallId: 'call-1', title: 'Edit file', kind: 'edit' },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      },
      new AbortController().signal,
    );
    expect(reply).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(order).toEqual(['prepared', 'released']);
    await adapter.dispose();
  });

  test('containedPermissionPaths keeps names verbatim and drops names the host cannot represent', () => {
    const root = tempDir('usagii-r4-exact-');
    const paths = containedPermissionPaths(root, {
      rawInput: { paths: ['plain.txt', 'trail.txt '] },
    });
    if (process.platform === 'win32') {
      // NTFS would alias `trail.txt ` to `trail.txt`: refused instead of rewritten.
      expect(paths).toEqual([join(root, 'plain.txt')]);
    } else {
      expect(paths).toEqual([join(root, 'plain.txt'), join(root, 'trail.txt ')]);
    }
  });

  test('containedPermissionPaths reads locations/rawInput and drops paths outside the worktree', () => {
    const root = tempDir('usagii-perm-paths-');
    writeFileSync(join(root, 'a.txt'), 'x');
    const outside = tempDir('usagii-perm-outside-');
    const paths = containedPermissionPaths(root, {
      toolCallId: 't',
      locations: [{ path: join(root, 'a.txt') }, { path: join(outside, 'x.txt') }],
      rawInput: { file_path: 'b.txt', paths: ['c.txt', 42] },
    });
    expect(paths).toEqual([join(root, 'a.txt'), join(root, 'b.txt'), join(root, 'c.txt')]);
    expect(containedPermissionPaths(root, { toolCallId: 't' })).toEqual([]);
  });

  test('inspectContainedPermissionPaths detects >32 distinct contained paths', () => {
    const root = tempDir('usagii-acp-paths-');
    const paths = Array.from({ length: 33 }, (_, i) => join(root, `file-${i}.txt`));
    const inspected = inspectContainedPermissionPaths(root, { rawInput: { paths } });
    expect(inspected.truncated).toBe(true);
    expect(inspected.paths.length).toBe(32);

    const exact32 = inspectContainedPermissionPaths(root, {
      rawInput: { paths: paths.slice(0, 32) },
    });
    expect(exact32.truncated).toBe(false);
    expect(exact32.paths.length).toBe(32);
  });

  test('stop while onBeforeApprovedPermission awaits replies cancelled and calls onApprovedPermissionCancelled', async () => {
    const root = tempDir('usagii-pr6-perm-stop-');
    const hookEntered = deferred();
    const releaseHook = deferred();
    const cancelled: AcpApprovedPermissionCall[] = [];
    const released: AcpApprovedPermissionCall[] = [];
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-pr6-perm',
      approvals: allowAll,
      onBeforeApprovedPermission: async () => {
        hookEntered.resolve();
        await releaseHook.promise;
      },
      onApprovedPermissionCancelled: async (call) => {
        cancelled.push(call);
        throw new Error('cleanup failure must be swallowed');
      },
      onApprovedPermissionReleased: (call) => {
        released.push(call);
      },
    });

    const pending = callbackOf(adapter)(
      'session/request_permission',
      PERMISSION_PARAMS,
      new AbortController().signal,
    );
    await hookEntered.promise;
    await adapter.requestStop();
    releaseHook.resolve();

    expect(await pending).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(released).toEqual([]);
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toMatchObject({ callId: 'call-1', kind: 'edit', title: 'Edit file' });
    await adapter.dispose();
  });

  test('harness abort while the hook awaits also reports cancelled; an approved reply calls onApprovedPermissionReleased first', async () => {
    const root = tempDir('usagii-pr6-perm-abort-');
    const order: string[] = [];
    let abortDuringHook: (() => void) | undefined;
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-pr6-perm-2',
      approvals: allowAll,
      onBeforeApprovedPermission: () => {
        order.push('before');
        abortDuringHook?.();
      },
      onApprovedPermissionCancelled: (call) => {
        order.push(`cancelled:${call.callId}`);
      },
      onApprovedPermissionReleased: (call) => {
        order.push(`released:${call.callId}`);
        throw new Error('release failure must be swallowed');
      },
    });
    const callback = callbackOf(adapter);

    const ac = new AbortController();
    abortDuringHook = () => ac.abort();
    expect(await callback('session/request_permission', PERMISSION_PARAMS, ac.signal)).toEqual({
      outcome: { outcome: 'cancelled' },
    });
    expect(order).toEqual(['before', 'cancelled:call-1']);

    order.length = 0;
    abortDuringHook = undefined;
    expect(
      await callback('session/request_permission', PERMISSION_PARAMS, new AbortController().signal),
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(order).toEqual(['before', 'released:call-1']);
    await adapter.dispose();
  });

  test('requestStop while onBeforeTerminal awaits blocks the spawn (broker epoch bumped by teardown)', async () => {
    const root = tempDir('usagii-pr6-term-stop-');
    const hookEntered = deferred();
    const releaseHook = deferred();
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-pr6-term',
      approvals: allowAll,
      onBeforeTerminal: async () => {
        hookEntered.resolve();
        await releaseHook.promise;
      },
    });

    const marker = join(root, 'spawned.txt');
    const pending = callbackOf(adapter)(
      'terminal/create',
      {
        sessionId: 'sess-1',
        command: process.execPath,
        args: ['-e', "require('node:fs').writeFileSync('spawned.txt', 'x')"],
      },
      // Never aborted: only the epoch bump from requestStop() -> teardown -> disposeAll() can stop it.
      new AbortController().signal,
    );
    await hookEntered.promise;
    await adapter.requestStop();
    releaseHook.resolve();

    await expect(pending).rejects.toThrow('Worktree broker blocked: terminal_failed');
    await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(marker)).toBe(false);
    await adapter.dispose();
  });

  test('a scoped allow never authorises `sh -c <script> <positional…>`', async () => {
    const root = tempDir('usagii-r3-term-positional-');
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('allow', 'Bash(ls *)')],
    });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-r3',
      approvals,
    });
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: 'sh', args: ['-c', 'ls "$0"', 'x'] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    // Joined, this reads `ls "$0" x` and the allow would skip the card.
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    expect(String(await pending)).toContain('approval_denied');
    await adapter.dispose();
  });

  test('a scoped Bash allow never authorises an executable whose name contains a space', async () => {
    const root = tempDir('usagii-r2-term-opaque-');
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('allow', 'Bash(npm test)')],
    });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-r2',
      approvals,
    });
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: 'npm test', args: [] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    // Without argv boundaries the rule would match "npm test" and skip the card.
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    expect(String(await pending)).toContain('approval_denied');
    await adapter.dispose();
  });

  test('a scoped Bash allow never authorises a newline-separated second command in sh -c', async () => {
    const root = tempDir('usagii-r2-term-newline-');
    // Joined, the payload reads `echo OK rm -f victim`: the allow would match and skip the card, and the deny wouldn't.
    for (const [rules, cards] of [
      [[rule('allow', 'Bash(echo*)')], 1],
      [[rule('allow', 'Bash(echo*)'), rule('deny', 'Bash(rm*)')], 0],
    ] as const) {
      const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask', rules: [...rules] });
      const adapter = new AcpAdapter({
        launch: makeMockLaunch('opencode'),
        dialect: OPENCODE_ACP_DIALECT,
        worktreeRoot: root,
        threadId: 'thread-r2',
        approvals,
      });
      const ac = new AbortController();
      const pending = callbackOf(adapter)(
        'terminal/create',
        { sessionId: 'sess-1', command: 'sh', args: ['-c', 'echo OK\nrm -f victim'] },
        ac.signal,
      ).catch((err: unknown) => err);
      await settle();
      expect(approvals.listPending()).toHaveLength(cards);
      ac.abort();
      expect(String(await pending)).toContain('approval_denied');
      await adapter.dispose();
    }
  });

  test('a harness cancel dismisses the pending terminal approval card at once', async () => {
    const root = tempDir('usagii-r2-term-cancel-');
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-r2',
      approvals,
    });
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: process.execPath, args: ['-e', '0'] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    const outcome = await Promise.race([
      pending,
      new Promise((r) => setTimeout(() => r('still-waiting'), 500)),
    ]);
    expect(outcome).not.toBe('still-waiting');
    expect(String(outcome)).toContain('approval_denied');
    expect(approvals.listPending()).toHaveLength(0);
    await adapter.dispose();
  });
});
