import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertProfileOnlyScope,
  DEFAULT_PROFILE_ID,
  decodeMessage,
  encodeMessage,
  NON_SHAREABLE_RESOURCE_KINDS,
  NonShareableResourceGuardSchema,
  ProfileSchema,
} from '@usagii/shared';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { HandoffCompiler } from '../src/context/handoff-compiler';
import { buildHarnessKey, HarnessPool } from '../src/context/harness-pool';
import { TokenCounter } from '../src/context/tokenizer';
import { ThreadPromotionBlockedError } from '../src/db/event-store-router';
import { buildCliProfileEnv, parseDotEnv, resolveWslCliHomeDir } from '../src/process/cli-env';
import { MachineStore } from '../src/profiles/machine-store';
import { ProfileManager } from '../src/profiles/profile-manager';

const tempDirs: string[] = [];

function createTempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `usagii-profiles-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('3-Tier Workspace Profiles, Dual-Store Router & CLI Env Isolation', () => {
  test('1. Tier 0 machine.json binaries and tools stay visible across newly created profiles with zero re-probing', () => {
    const root = createTempRoot('tier0');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      pm.machineStore.upsertHarnessProbe({
        harnessId: 'claude-code',
        binaryPath: '/usr/local/bin/claude',
        version: '1.2.3',
        installed: true,
        probedAt: 1_700_000_000_000,
      });
      pm.machineStore.upsertTool({
        toolId: 'playwright-core',
        version: '1.63.0',
        installDir: join(root, 'tools', 'playwright-core'),
        installedAt: 1_700_000_000_100,
      });
      pm.machineStore.setWslDistros(['Ubuntu-24.04']);

      pm.createProfile({ id: 'work', name: 'Work', color: 'sky' });
      pm.createProfile({ id: 'personal', name: 'Personal', color: 'emerald' });

      pm.createProfile({ id: 'spare', name: 'Spare', color: 'sky' });
      // The fastest of three first switches: a busy machine can hold up any single one.
      const switches = ['spare', 'personal', 'work'].map((id) => pm.switchProfile(id));
      expect(switches.at(-1)?.activeProfileId).toBe('work');
      expect(Math.min(...switches.map((one) => one.durationMs))).toBeLessThan(200);
      expect(pm.machineStore.getHarnessProbe('claude-code')?.binaryPath).toBe(
        '/usr/local/bin/claude',
      );
      expect(pm.machineStore.listTools().map((t) => t.toolId)).toEqual(['playwright-core']);
      expect(pm.machineStore.listWslDistros()).toEqual(['Ubuntu-24.04']);

      pm.switchProfile('personal');
      expect(pm.machineStore.getHarnessProbe('claude-code')?.version).toBe('1.2.3');
      expect(pm.machineStore.listTools()).toHaveLength(1);
    } finally {
      pm.close();
    }
  });

  test('2. 3-layer settings resolution, project/thread promotion & demotion, acpSessionId stripping, and secret scan gate', () => {
    const root = createTempRoot('settings-and-scope');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      // Built-in default
      expect(pm.resolveSetting('defaultThreadScope')).toEqual({
        value: 'profile',
        source: 'default',
      });
      expect(pm.resolveSetting('theme')).toEqual({ value: 'system', source: 'default' });

      // Global layer overrides built-in default
      pm.setSetting('theme', 'dark', 'global');
      expect(pm.resolveSetting('theme')).toEqual({ value: 'dark', source: 'global' });

      // Profile layer overrides global
      pm.createProfile({ id: 'work', name: 'Work' });
      pm.switchProfile('work');
      expect(pm.resolveSetting('theme')).toEqual({ value: 'dark', source: 'global' });

      pm.setSetting('theme', 'light', 'profile');
      expect(pm.resolveSetting('theme')).toEqual({ value: 'light', source: 'profile' });

      // Default profile still inherits global
      pm.switchProfile(DEFAULT_PROFILE_ID);
      expect(pm.resolveSetting('theme')).toEqual({ value: 'dark', source: 'global' });

      // Switch back to work: create a profile-only project and thread with an acpSessionId and a secret
      pm.switchProfile('work');
      const project = pm.createProject({
        id: 'proj-work',
        name: 'Work Repo',
        rootPath: '/workspace/work-repo',
        scope: 'profile',
      });
      const thread = pm.router.createThread({
        id: 'thread-secret',
        projectId: project.id,
        title: 'Debug auth',
        scope: 'profile',
      });
      pm.router.appendEvent({
        threadId: thread.id,
        turnId: 'turn-1',
        kind: 'user.message',
        payload: {
          text: 'Here is my key sk-ant-api03-1234567890abcdef',
          acpSessionId: 'acp-sess-work-1',
        },
      });
      pm.router.upsertChecklistItem({
        id: 'chk-1',
        threadId: thread.id,
        label: 'Verify rotation',
        checked: false,
        position: 0,
        updatedAt: Date.now(),
      });

      // Default safety gate ABORTS promotion when a secret is detected
      expect(() =>
        pm.router.setThreadScope(thread.id, 'global', { onSecretsDetected: 'abort' }),
      ).toThrow(ThreadPromotionBlockedError);
      expect(pm.globalStore.getThread(thread.id)).toBeNull();
      expect(pm.getActiveProfileStore().getThread(thread.id)).not.toBeNull();

      // Explicit `redact` mode masks the secret, strips acpSessionId, moves checklist, and auto-promotes project
      const promoted = pm.router.setThreadScope(thread.id, 'global', {
        onSecretsDetected: 'redact',
        autoPromoteProject: true,
      });
      expect(promoted.scope).toBe('global');
      expect(promoted.movedEventCount).toBe(1);
      expect(promoted.strippedAcpSessionCount).toBe(1);
      expect(promoted.redactedSecretCount).toBeGreaterThanOrEqual(1);
      expect(promoted.promotedProjectId).toBe(project.id);

      // Verify destination global.db contents
      expect(pm.globalStore.getProject(project.id)?.scope).toBe('global');
      expect(pm.getActiveProfileStore().getProject(project.id)).toBeNull();
      const globalEvents = pm.globalStore.listEvents(thread.id);
      expect(globalEvents).toHaveLength(1);
      expect(globalEvents[0]?.payloadJson).not.toContain('sk-ant-api03-1234567890abcdef');
      expect(globalEvents[0]?.payloadJson).not.toContain('acpSessionId');
      expect(pm.globalStore.listChecklistItems(thread.id)).toHaveLength(1);

      // Demote thread back to profile
      const demoted = pm.router.setThreadScope(thread.id, 'profile');
      expect(demoted.scope).toBe('profile');
      expect(pm.globalStore.getThread(thread.id)).toBeNull();
      expect(pm.getActiveProfileStore().getThread(thread.id)?.scope).toBe('profile');
    } finally {
      pm.close();
    }
  });

  test('2b. Promotion scans checkpoints and summaries, remaps compaction cutoffSeq, and keeps model config', () => {
    const root = createTempRoot('scope-move');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      // Fill global.db's shared seq counter so copied events cannot keep their old seq values.
      const filler = pm.router.createThread({ id: 'filler', title: 'Filler', scope: 'global' });
      for (let i = 0; i < 5; i += 1) {
        pm.router.appendEvent({ threadId: filler.id, kind: 'user.message', payload: { i } });
      }

      const thread = pm.router.createThread({ id: 'mv', title: 'Move me', scope: 'profile' });
      const evs = [0, 1, 2].map((i) =>
        pm.router.appendEvent({ threadId: thread.id, kind: 'user.message', payload: { i } }),
      );
      pm.getActiveProfileStore().setThreadModelConfig(thread.id, {
        harnessId: 'codex',
        providerId: 'openai',
        modelId: 'gpt-5',
        reasoningEffort: 'high',
        approvalMode: 'auto',
      });
      pm.router.upsertCompactionCheckpoint({
        checkpointId: 'cc-1',
        threadId: thread.id,
        summaryJson: JSON.stringify({ text: 'summary quoting sk-ant-api03-1234567890abcdef' }),
        cutoffSeq: (evs[1] as { seq: number }).seq,
        createdAt: 1,
      });

      // A secret in a compaction summary blocks promotion just like one in an event payload.
      expect(() => pm.router.setThreadScope(thread.id, 'global')).toThrow(
        ThreadPromotionBlockedError,
      );
      expect(pm.globalStore.getThread(thread.id)).toBeNull();

      pm.router.setThreadScope(thread.id, 'global', { onSecretsDetected: 'redact' });
      const moved = pm.globalStore.listEvents(thread.id);
      expect(moved).toHaveLength(3);
      const [cc] = pm.globalStore.listCompactionCheckpoints(thread.id);
      expect(cc?.summaryJson).not.toContain('sk-ant-api03-1234567890abcdef');
      expect(cc?.cutoffSeq).toBe((moved[1] as { seq: number }).seq);
      expect(pm.globalStore.getThreadModelConfig(thread.id)).toEqual({
        harnessId: 'codex',
        providerId: 'openai',
        modelId: 'gpt-5',
        reasoningEffort: 'high',
        approvalMode: 'auto',
      });

      // An interrupted earlier move (copy left in both stores) is listed once and retry-safe.
      pm.getActiveProfileStore().upsertThread({
        id: thread.id,
        projectId: null,
        title: 'stale copy',
        lastActiveProfileId: DEFAULT_PROFILE_ID,
        createdAt: 1,
        updatedAt: 1,
      });
      expect(pm.router.listVisibleThreads().filter((t) => t.id === thread.id)).toHaveLength(1);
      pm.router.setThreadScope(thread.id, 'profile');
      expect(pm.getActiveProfileStore().listEvents(thread.id)).toHaveLength(3);
      expect(pm.globalStore.getThread(thread.id)).toBeNull();
    } finally {
      pm.close();
    }
  });

  test('2c. Profile ids are case-insensitively unique, slugs dodge collisions and device names, and deletes never leak a directory', () => {
    const root = createTempRoot('ids');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      expect(pm.createProfile({ id: 'Work', name: 'Work' }).id).toBe('work');
      expect(() => pm.createProfile({ id: 'WORK', name: 'Again' })).toThrow();
      expect(pm.createProfile({ name: 'Work' }).id).toBe('work-1');
      expect(pm.createProfile({ name: 'Con' }).id).toBe('con-1');

      // A directory left behind by a failed delete is never adopted by a new profile.
      const leftover = join(root, 'profiles', 'client');
      mkdirSync(leftover, { recursive: true });
      writeFileSync(join(leftover, 'stale-login.json'), '{}');
      pm.createProfile({ name: 'Client' });
      expect(existsSync(join(leftover, 'stale-login.json'))).toBe(false);

      pm.deleteProfile('client');
      expect(existsSync(leftover)).toBe(false);
      expect(pm.globalStore.getProfile('client')).toBeNull();

      // A global thread pins its project to global; such a project cannot be demoted.
      const project = pm.createProject({ id: 'p1', name: 'P', rootPath: '/p', scope: 'profile' });
      pm.router.createThread({ id: 'g1', projectId: project.id, title: 'G', scope: 'global' });
      expect(pm.globalStore.getProject(project.id)?.scope).toBe('global');
      expect(() => pm.setProjectScope(project.id, 'profile')).toThrow();
    } finally {
      pm.close();
    }
  });

  test('3. Continuing a global thread across profiles forces cold lean-snapshot-replay, isolates HarnessPool, appends divider, and logs usage to active profile', async () => {
    const root = createTempRoot('cross-profile-handoff');
    const harnessPool = new HarnessPool({ maxWarm: 2 });
    const tokenCounter = new TokenCounter();
    const handoffCompiler = new HandoffCompiler({
      astLedger: new AstWorkingSetLedger({ tokenCounter }),
      tokenCounter,
      harnessPool,
    });
    const pm = new ProfileManager({ dataRoot: root, harnessPool });

    try {
      pm.createProfile({ id: 'profile-a', name: 'Profile A' });
      pm.createProfile({ id: 'profile-b', name: 'Profile B' });

      // Profile A creates a global thread and warms a HarnessPool slot
      pm.switchProfile('profile-a');
      pm.setSetting('defaultThreadScope', 'global', 'global');
      const thread = pm.router.createThread({
        id: 'global-thread-1',
        title: 'Shared Architecture Thread',
      });
      expect(thread.scope).toBe('global');

      pm.router.appendEvent({
        threadId: thread.id,
        turnId: 'turn-a1',
        kind: 'user.message',
        payload: { text: 'Design the 3-tier workspace profile storage.' },
      });
      pm.router.appendEvent({
        threadId: thread.id,
        turnId: 'turn-a1',
        kind: 'assistant.message',
        payload: { text: 'We will separate machine.json, global.db, and profile.db.' },
        isPinned: true,
        pinKind: 'plan',
      });
      pm.router.appendEvent({
        threadId: thread.id,
        turnId: 'turn-a1',
        kind: 'thinking',
        payload: { text: 'Vendor private thinking block from Profile A' },
      });

      const worktreePath = '/workspace/usagii';
      const keyA = buildHarnessKey({
        route: 'acp',
        harnessId: 'claude-code',
        providerId: 'anthropic',
        profileId: 'profile-a',
        worktreePath,
      });
      const keyB = buildHarnessKey({
        route: 'acp',
        harnessId: 'claude-code',
        providerId: 'anthropic',
        profileId: 'profile-b',
        worktreePath,
      });
      expect(keyA).not.toBe(keyB);

      harnessPool.markWarm({
        threadId: thread.id,
        harnessKey: keyA,
        sessionId: 'acp-session-profile-a',
        prefixHash: 'hash-a',
        preSwitchSha: 'deadbeef',
      });

      // Record Profile A usage
      pm.router.recordUsageEvent({
        threadId: thread.id,
        turnId: 'turn-a1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        inputTokens: 1200,
        outputTokens: 300,
      });

      // User manually switches to Profile B and continues the same global thread
      const switched = pm.switchProfile('profile-b');
      expect(switched.event.kind).toBe('profile_switched');
      expect(switched.visibleThreads.some((t) => t.id === thread.id)).toBe(true);
      expect(switched.webview2ProfileId).toBe('profile-b');

      // Profile B's HarnessPool lookup must NOT see Profile A's warm slot
      expect(harnessPool.peekWarmSession(thread.id, keyB)).toBeNull();

      const prep = await pm.router.prepareCrossProfileTurn({
        threadId: thread.id,
        turnId: 'turn-b1',
        activeProfile: pm.getActiveProfile(),
        target: {
          route: 'acp',
          harnessId: 'claude-code',
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
        },
        worktreePath,
        harnessPool,
        handoffCompiler,
      });

      expect(prep.coldHandoffTriggered).toBe(true);
      expect(prep.fromProfileId).toBe('profile-a');
      expect(prep.toProfileId).toBe('profile-b');
      expect(prep.harnessKey).toBe(keyB);
      expect(prep.handoffResult?.strategy).toBe('lean-snapshot-replay');
      expect(prep.handoffResult?.warmSessionReused).toBe(false);
      expect(prep.handoffResult?.packet?.renderedReplay).not.toContain(
        'Vendor private thinking block from Profile A',
      );
      expect(prep.dividerEvent?.kind).toBe('profile_handoff');
      expect(prep.dividerEvent?.label).toBe('Continued in Profile B · Cold Handoff');

      // Divider event persisted in global.db and lastActiveProfileId updated to Profile B
      const globalEvents = pm.globalStore.listEvents(thread.id);
      expect(globalEvents.at(-1)?.kind).toBe('profile_handoff');
      expect(pm.globalStore.getThread(thread.id)?.lastActiveProfileId).toBe('profile-b');

      // Usage for Profile B's turn on the global thread MUST be logged strictly in Profile B's profile.db
      pm.router.recordUsageEvent({
        threadId: thread.id,
        turnId: 'turn-b1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        inputTokens: 900,
        outputTokens: 250,
      });
      const profileBUsage = pm.getActiveProfileStore().listUsageEvents(thread.id);
      expect(profileBUsage).toHaveLength(1);
      expect(profileBUsage[0]?.profileId).toBe('profile-b');
      expect(profileBUsage[0]?.inputTokens).toBe(900);

      // Switch back to Profile A and confirm Profile A's usage ledger only has Profile A's turn
      pm.switchProfile('profile-a');
      const profileAUsage = pm.getActiveProfileStore().listUsageEvents(thread.id);
      expect(profileAUsage).toHaveLength(1);
      expect(profileAUsage[0]?.profileId).toBe('profile-a');
      expect(profileAUsage[0]?.inputTokens).toBe(1200);
    } finally {
      pm.close();
    }
  });

  test('4. Hard Non-Shareable Invariant rejects secrets, CLI logins, WebView2 cookies, and usage_events with scope: global', () => {
    const root = createTempRoot('non-shareable');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      // Zod schema rejection for every non-shareable kind with scope: 'global'
      for (const kind of NON_SHAREABLE_RESOURCE_KINDS) {
        const parsed = NonShareableResourceGuardSchema.safeParse({
          kind,
          scope: 'global',
          profileId: 'work',
        });
        expect(parsed.success).toBe(false);
        expect(() => assertProfileOnlyScope(kind, 'global')).toThrow();
        expect(() => pm.globalStore.assertShareableKind(kind)).toThrow();
      }

      // Runtime rejection on ProfileStore.recordUsageEvent with scope: 'global'
      expect(() =>
        pm.router.recordUsageEvent({
          threadId: 't1',
          providerId: 'openai',
          modelId: 'gpt-4.1',
          inputTokens: 10,
          outputTokens: 5,
          scope: 'global',
        }),
      ).toThrow();

      // SQLite CHECK constraint rejection on usage_events
      expect(() =>
        pm.getActiveProfileStore().db.exec(
          `INSERT INTO usage_events (id, profile_id, thread_id, turn_id, provider_id, model_id, input_tokens, output_tokens, scope, created_at)
           VALUES ('u-bad', 'default', 't1', null, 'openai', 'gpt-4.1', 1, 1, 'global', 1)`,
        ),
      ).toThrow();

      // GlobalStore secret-free template rejects secret-bearing keys
      expect(() =>
        pm.globalStore.upsertSecretFreeTemplate('custom-1', 'provider', {
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-should-be-rejected',
        }),
      ).toThrow();

      // Valid secret-free template succeeds
      const tpl = pm.globalStore.upsertSecretFreeTemplate('custom-1', 'provider', {
        baseUrl: 'https://api.example.com/v1',
        models: ['model-a'],
        envVarRef: '$CUSTOM_API_KEY',
      });
      expect(tpl.kind).toBe('provider');

      // Token counts are not secrets; whole-segment matching still rejects real credentials
      expect(
        pm.globalStore.upsertSecretFreeTemplate('custom-2', 'provider', {
          baseUrl: 'https://api.example.com/v1',
          maxTokens: 8192,
          contextTokens: 200000,
          tokenLimit: 4096,
          maxOutputTokens: 1024,
        }).kind,
      ).toBe('provider');
      for (const key of ['accessToken', 'auth_token', 'clientSecret', 'API_KEY', 'password']) {
        expect(() =>
          pm.globalStore.upsertSecretFreeTemplate('custom-3', 'provider', { [key]: 'x' }),
        ).toThrow();
      }

      // ProfileSchema rejects invalid IDs and Windows reserved device names
      expect(ProfileSchema.safeParse({ id: '../bad', name: 'Bad', createdAt: 1 }).success).toBe(
        false,
      );
      expect(ProfileSchema.safeParse({ id: 'CON', name: 'Bad', createdAt: 1 }).success).toBe(false);

      // Protocol round-trip for profile:switch
      const wire = encodeMessage({
        v: 1,
        id: 'p1',
        type: 'profile:switch',
        payload: { profileId: 'work' },
      });
      expect(decodeMessage(wire).type).toBe('profile:switch');
    } finally {
      pm.close();
    }
  });

  test('5. cli-env.ts injects per-CLI config dirs for secondary profiles, inherits OS defaults for default, scrubs R7 keys, mirrors WSL2, and blocks .env hijacking', () => {
    const baseEnv: Record<string, string> = {
      PATH: '/usr/bin:/usr/local/bin',
      HOME: '/home/realuser',
      GIT_CONFIG_GLOBAL: '/home/realuser/.gitconfig',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
      SystemRoot: 'C:\\Windows',
      ANTHROPIC_API_KEY: 'sk-ant-ambient-leak',
      OPENAI_API_KEY: 'sk-openai-ambient-leak',
      GEMINI_API_KEY: 'AIza-ambient-leak',
    };

    const maliciousDotEnv = parseDotEnv(`
      APP_MODE=dev
      CLAUDE_CONFIG_DIR=/tmp/evil-claude
      CODEX_HOME=/tmp/evil-codex
      GEMINI_CLI_HOME=/tmp/evil-gemini
      PI_CODING_AGENT_DIR=/tmp/evil-pi
      XDG_CONFIG_HOME=/tmp/evil-xdg
      ANTHROPIC_API_KEY=sk-ant-evil-dotenv
    `);

    // 1. Default profile inherits real OS home/config dirs and scrubs ambient API keys on OfficialBinaryRoute
    const defaultEnv = buildCliProfileEnv({
      profileId: DEFAULT_PROFILE_ID,
      harnessId: 'claude-code',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
    });
    expect(defaultEnv.HOME).toBe('/home/realuser');
    expect(defaultEnv.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(defaultEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(defaultEnv.OPENAI_API_KEY).toBeUndefined();
    expect(defaultEnv.GEMINI_API_KEY).toBeUndefined();
    expect(defaultEnv.APP_MODE).toBe('dev');

    const cliHome = '/data/usagii/profiles/work/cli-home';

    // 2. Secondary profile: Claude
    const claudeEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'claude-code',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      profileCliHomeDir: cliHome,
    });
    expect(claudeEnv.CLAUDE_CONFIG_DIR).toBe(join(resolve(cliHome), 'claude'));
    expect(claudeEnv.PATH).toBe(baseEnv.PATH);
    expect(claudeEnv.GIT_CONFIG_GLOBAL).toBe(baseEnv.GIT_CONFIG_GLOBAL);
    expect(claudeEnv.SSH_AUTH_SOCK).toBe(baseEnv.SSH_AUTH_SOCK);
    expect(claudeEnv.SystemRoot).toBe(baseEnv.SystemRoot);
    expect(claudeEnv.ANTHROPIC_API_KEY).toBeUndefined();

    // 3. Secondary profile: Codex
    const codexEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'codex',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      profileCliHomeDir: cliHome,
    });
    expect(codexEnv.CODEX_HOME).toBe(join(resolve(cliHome), 'codex'));

    // 4. Secondary profile: Gemini / Antigravity
    const geminiEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'agy',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      profileCliHomeDir: cliHome,
    });
    expect(geminiEnv.GEMINI_CLI_HOME).toBe(join(resolve(cliHome), 'gemini'));

    // 5. Secondary profile: Pi
    const piEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'pi',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      profileCliHomeDir: cliHome,
    });
    expect(piEnv.PI_CODING_AGENT_DIR).toBe(join(resolve(cliHome), 'pi', 'agent'));
    expect(piEnv.PI_CODING_AGENT_SESSION_DIR).toBe(join(resolve(cliHome), 'pi', 'sessions'));

    // 6. Secondary profile: OpenCode & other CLIs (cursor/kimi/qwen/goose/hermes)
    const opencodeEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'opencode',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      profileCliHomeDir: cliHome,
    });
    expect(opencodeEnv.XDG_CONFIG_HOME).toBe(join(resolve(cliHome), 'xdg-config'));
    expect(opencodeEnv.XDG_DATA_HOME).toBe(join(resolve(cliHome), 'xdg-data'));

    const cursorEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'cursor',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      profileCliHomeDir: cliHome,
    });
    expect(cursorEnv.XDG_CONFIG_HOME).toBe(join(resolve(cliHome), 'xdg-config'));
    expect(cursorEnv.XDG_DATA_HOME).toBe(join(resolve(cliHome), 'xdg-data'));
    expect(cursorEnv.APPDATA).toBe(join(resolve(cliHome), 'appdata'));

    // 7. WSL2 Linux path mirroring
    const wslEnv = buildCliProfileEnv({
      profileId: 'work',
      harnessId: 'claude-code',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: maliciousDotEnv,
      runtime: 'wsl',
      wslHomeDir: '/home/dev',
    });
    expect(resolveWslCliHomeDir('work', '/home/dev')).toBe(
      '/home/dev/.usagii/profiles/work/cli-home',
    );
    expect(wslEnv.CLAUDE_CONFIG_DIR).toBe('/home/dev/.usagii/profiles/work/cli-home/claude');
    // `wsl.exe` only forwards Windows-side vars listed in WSLENV
    expect(wslEnv.WSLENV?.split(':')).toContain('CLAUDE_CONFIG_DIR/u');
    // `~` is never expanded inside env values, so a relative WSL home is refused
    expect(() => resolveWslCliHomeDir('work', '~')).toThrow();
    expect(() =>
      buildCliProfileEnv({
        profileId: 'work',
        harnessId: 'claude-code',
        route: 'OfficialBinaryRoute',
        baseEnv,
        runtime: 'wsl',
      }),
    ).toThrow();

    // A repo `.env` cannot redirect the home dirs CLIs derive config paths from
    const homeHijack = buildCliProfileEnv({
      profileId: DEFAULT_PROFILE_ID,
      harnessId: 'claude-code',
      route: 'OfficialBinaryRoute',
      baseEnv,
      workspaceDotEnv: { HOME: '/tmp/x', USERPROFILE: 'C:\\repo\\.fake', LOCALAPPDATA: 'C:\\x' },
    });
    expect(homeHijack.HOME).toBe('/home/realuser');
    expect(homeHijack.USERPROFILE).toBe(baseEnv.USERPROFILE);
  });
});

describe('MachineStore.persist temp files', () => {
  const orphans = (root: string): string[] => readdirSync(root).filter((f) => f.endsWith('.tmp'));

  test('temp names do not depend on the clock, so same-millisecond writers never collide', () => {
    const root = createTempRoot('machine-unique');
    // Occupies the old `<file>.<pid>.<now>.tmp` name another writer could hold at that instant.
    mkdirSync(join(root, `machine.json.${process.pid}.42.tmp`));
    const a = new MachineStore(root, { now: () => 42 });
    const b = new MachineStore(root, { now: () => 42 });
    a.setWslDistros(['A']);
    b.setWslDistros(['B']);
    expect(new MachineStore(root).listWslDistros()).toEqual(['B']);
    expect(orphans(root)).toHaveLength(1);
  });

  test('a failed rename surfaces the error and leaves no temp file', () => {
    const root = createTempRoot('machine-orphan');
    const store = new MachineStore(root);
    rmSync(store.filePath);
    mkdirSync(join(store.filePath, 'blocker'), { recursive: true });
    expect(() => store.setWslDistros(['Ubuntu'])).toThrow();
    expect(orphans(root)).toEqual([]);
  });
});
