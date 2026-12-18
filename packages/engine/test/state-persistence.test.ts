import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_PROFILE_ID,
  decodeMessage,
  encodeMessage,
  MAX_RIGHT_PANES,
  STATE_SCHEMA_VERSION,
  type WorkspaceLayoutSnapshot,
} from '@usagii/shared';
import { ProfileManager } from '../src/profiles/profile-manager';
import { StateService } from '../src/state/state-service';

const tempDirs: string[] = [];

function createTempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `usagii-state-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Canonical SQLite Session & Workspace State Persistence', () => {
  test('1. Round-trip persistence of last_active_profile_id, ui_state, workspace_layouts, per-thread model/effort/mode, and thread_drafts', () => {
    const root = createTempRoot('roundtrip');
    const pm1 = new ProfileManager({ dataRoot: root });
    try {
      pm1.createProfile({ id: 'work', name: 'Work', color: 'sky' });
      pm1.switchProfile('work');

      const project = pm1.createProject({
        id: 'ws-alpha',
        name: 'Alpha Repo',
        rootPath: '/workspace/alpha',
        scope: 'profile',
      });
      const thread = pm1.router.createThread({
        id: 'thread-alpha-1',
        projectId: project.id,
        title: 'Refactor auth',
        scope: 'profile',
      });

      const state1 = new StateService(pm1);
      state1.setThreadModelConfig(thread.id, {
        harnessId: 'claude-code',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        reasoningEffort: 'high',
        approvalMode: 'on-request',
      });

      state1.setUiState({
        activeWorkspaceId: project.id,
        activeThreadId: thread.id,
        sidebarOpen: true,
        sidebarWidth: 312,
        sidebarActiveDrawer: 'explorer',
        sidebarFilter: 'needs_review',
        expandedProjectIds: [project.id],
      });

      const layout: WorkspaceLayoutSnapshot = {
        schemaVersion: STATE_SCHEMA_VERSION,
        workspaceId: project.id,
        activePaneId: 'right-1',
        columnWeights: [0.6, 0.4],
        panes: [
          {
            id: 'primary',
            role: 'primary',
            tabs: [
              {
                id: 'tab-chat-1',
                kind: 'chat',
                title: 'Refactor auth',
                meta: { threadId: thread.id },
              },
            ],
            activeTabId: 'tab-chat-1',
          },
          {
            id: 'right-1',
            role: 'right',
            tabs: [
              {
                id: 'tab-browser-1',
                kind: 'browser',
                title: 'Docs',
                meta: { url: 'https://docs.example.com' },
              },
            ],
            activeTabId: 'tab-browser-1',
          },
        ],
        bottomDrawer: {
          open: false,
          savedTerminalHeight: 280,
          tabs: [
            { id: 'term-1', title: 'PowerShell', cwd: '/workspace/alpha', shellProfileId: 'pwsh' },
          ],
          activeTabId: 'term-1',
        },
      };
      state1.setWorkspaceLayout(layout);

      state1.setThreadDraft({
        threadId: thread.id,
        text: 'Please review the token refresh edge case',
        attachments: [
          {
            id: 'att-1',
            prefix: '!',
            kind: 'file',
            ref: '!file:src/auth.ts',
            label: 'src/auth.ts',
          },
        ],
      });
    } finally {
      pm1.close();
    }

    // Cold reopen: must boot directly into `work` and restore everything identically.
    const pm2 = new ProfileManager({ dataRoot: root });
    try {
      expect(pm2.getActiveProfileId()).toBe('work');

      // Simulate saved model disabled in ProviderRegistry -> non-destructive fallbackWarning without mutating DB
      const state2 = new StateService(pm2, {
        isModelEnabled: (_providerId, modelId) => modelId !== 'claude-sonnet-4-5',
      });
      const snap = state2.getBootstrapSnapshot();

      expect(snap.activeProfile.id).toBe('work');
      expect(snap.activeWorkspaceId).toBe('ws-alpha');
      expect(snap.activeThreadId).toBe('thread-alpha-1');
      expect(snap.needsLegacyMigration).toBe(false);
      expect(snap.uiState.sidebarWidth).toBe(312);
      expect(snap.uiState.sidebarFilter).toBe('needs_review');
      expect(snap.uiState.expandedProjectIds).toEqual(['ws-alpha']);

      expect(snap.workspaceLayout.panes).toHaveLength(2);
      expect(snap.workspaceLayout.bottomDrawer.savedTerminalHeight).toBe(280);
      expect(snap.workspaceLayout.bottomDrawer.open).toBe(false);

      const restoredThread = snap.threads.find((t) => t.id === 'thread-alpha-1');
      expect(restoredThread?.modelConfig.modelId).toBe('claude-sonnet-4-5');
      expect(restoredThread?.modelConfig.reasoningEffort).toBe('high');
      expect(restoredThread?.modelConfig.approvalMode).toBe('on-request');
      expect(restoredThread?.modelConfig.fallbackWarning).toContain('claude-sonnet-4-5');

      const draft = snap.draftsByThreadId['thread-alpha-1'];
      expect(draft?.text).toBe('Please review the token refresh edge case');
      expect(draft?.attachments).toHaveLength(1);
      expect(draft?.attachments[0]?.ref).toBe('!file:src/auth.ts');

      // Wire protocol round-trip check
      const wire = encodeMessage({ v: 1, id: 'b1', type: 'app:bootstrap.result', payload: snap });
      expect(decodeMessage(wire).type).toBe('app:bootstrap.result');

      // Deleting `work` self-heals `last_active_profile_id` back to `default`
      pm2.deleteProfile('work');
      expect(pm2.globalStore.getLastActiveProfileId()).toBe(DEFAULT_PROFILE_ID);
    } finally {
      pm2.close();
    }
  });

  test('2. Self-healing hydration prunes deleted threadId tabs and missing files, enforces MAX_RIGHT_PANES=2, and guarantees Primary chat tab', () => {
    const root = createTempRoot('self-heal');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      const project = pm.createProject({
        id: 'ws-heal',
        name: 'Heal Repo',
        rootPath: '/workspace/heal',
        scope: 'profile',
      });
      const liveThread = pm.router.createThread({
        id: 'thread-live',
        projectId: project.id,
        title: 'Live Thread',
        scope: 'profile',
      });

      const state = new StateService(pm, {
        fileExists: (p) => p === '/workspace/heal/exists.ts',
      });
      state.setUiState({ activeWorkspaceId: project.id, activeThreadId: liveThread.id });

      // Inject an invalid raw layout with 3 right panes (exceeding MAX_RIGHT_PANES=2),
      // a deleted threadId tab in Primary, and a missing file tab in right-1.
      const badRawLayout = JSON.stringify({
        schemaVersion: STATE_SCHEMA_VERSION,
        workspaceId: project.id,
        activePaneId: 'right-3',
        columnWeights: [0.4, 0.2, 0.2, 0.2],
        panes: [
          {
            id: 'primary',
            role: 'primary',
            tabs: [
              {
                id: 'stale-chat',
                kind: 'chat',
                title: 'Deleted',
                meta: { threadId: 'deleted-id' },
              },
            ],
            activeTabId: 'stale-chat',
          },
          {
            id: 'right-1',
            role: 'right',
            tabs: [
              {
                id: 'missing-file',
                kind: 'file',
                title: 'gone.ts',
                meta: { filePath: '/workspace/heal/gone.ts' },
              },
              {
                id: 'good-file',
                kind: 'file',
                title: 'exists.ts',
                meta: { filePath: '/workspace/heal/exists.ts' },
              },
            ],
            activeTabId: 'missing-file',
          },
          {
            id: 'right-2',
            role: 'right',
            tabs: [{ id: 'git-1', kind: 'git', title: 'Git' }],
            activeTabId: 'git-1',
          },
          {
            id: 'right-3',
            role: 'right',
            tabs: [{ id: 'overflow-1', kind: 'browser', title: 'Overflow' }],
            activeTabId: 'overflow-1',
          },
        ],
        bottomDrawer: { open: false, savedTerminalHeight: 220, tabs: [], activeTabId: null },
      });
      pm.getActiveProfileStore().setWorkspaceLayoutRaw(
        project.id,
        STATE_SCHEMA_VERSION,
        badRawLayout,
      );

      const snap = state.getBootstrapSnapshot();
      const rightPanes = snap.workspaceLayout.panes.filter((p) => p.role === 'right');
      const primaryPane = snap.workspaceLayout.panes.find((p) => p.role === 'primary');

      expect(rightPanes.length).toBeLessThanOrEqual(MAX_RIGHT_PANES);
      expect(rightPanes.map((p) => p.id)).toEqual(['right-1', 'right-2']);
      expect(rightPanes[0]?.tabs.map((t) => t.id)).toEqual(['good-file']);
      expect(rightPanes[0]?.activeTabId).toBe('good-file');
      // Primary guaranteed to have at least 1 chat tab even though its only saved chat tab was deleted
      expect(primaryPane?.tabs.some((t) => t.kind === 'chat')).toBe(true);
      expect(primaryPane?.tabs.some((t) => t.id === 'stale-chat')).toBe(false);
      // activePaneId healed back to primary since right-3 was clamped away
      expect(snap.workspaceLayout.activePaneId).toBe('primary');

      // Corrupt non-JSON layout falls back cleanly without throwing
      pm.getActiveProfileStore().setWorkspaceLayoutRaw(
        project.id,
        STATE_SCHEMA_VERSION,
        '{corrupt json',
      );
      const healed = state.getBootstrapSnapshot();
      expect(healed.workspaceLayout.panes).toHaveLength(1);
      expect(healed.workspaceLayout.panes[0]?.tabs[0]?.kind).toBe('chat');
    } finally {
      pm.close();
    }
  });

  test('3. Switching profiles swaps workspace_layouts, ui_state, and thread_drafts with zero cross-profile leakage', () => {
    const root = createTempRoot('profile-isolation');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      pm.createProfile({ id: 'profile-a', name: 'Profile A' });
      pm.createProfile({ id: 'profile-b', name: 'Profile B' });

      const state = new StateService(pm);

      // Populate Profile A
      pm.switchProfile('profile-a');
      const projA = pm.createProject({
        id: 'proj-a',
        name: 'Repo A',
        rootPath: '/a',
        scope: 'profile',
      });
      const threadA = pm.router.createThread({
        id: 'thread-a',
        projectId: projA.id,
        title: 'Thread A',
        scope: 'profile',
      });
      state.setUiState({
        activeWorkspaceId: projA.id,
        activeThreadId: threadA.id,
        sidebarWidth: 340,
      });
      state.setThreadDraft({ threadId: threadA.id, text: 'Draft only in Profile A' });

      // Populate Profile B
      pm.switchProfile('profile-b');
      const projB = pm.createProject({
        id: 'proj-b',
        name: 'Repo B',
        rootPath: '/b',
        scope: 'profile',
      });
      const threadB = pm.router.createThread({
        id: 'thread-b',
        projectId: projB.id,
        title: 'Thread B',
        scope: 'profile',
      });
      state.setUiState({
        activeWorkspaceId: projB.id,
        activeThreadId: threadB.id,
        sidebarWidth: 240,
      });
      state.setThreadDraft({ threadId: threadB.id, text: 'Draft only in Profile B' });

      const snapB = state.getBootstrapSnapshot();
      expect(snapB.activeProfile.id).toBe('profile-b');
      expect(snapB.uiState.sidebarWidth).toBe(240);
      expect(snapB.activeThreadId).toBe('thread-b');
      expect(Object.keys(snapB.draftsByThreadId)).toEqual(['thread-b']);
      expect(snapB.draftsByThreadId['thread-a']).toBeUndefined();

      // Switch back to Profile A -> zero leakage from Profile B
      pm.switchProfile('profile-a');
      const snapA = state.getBootstrapSnapshot();
      expect(snapA.activeProfile.id).toBe('profile-a');
      expect(snapA.uiState.sidebarWidth).toBe(340);
      expect(snapA.activeThreadId).toBe('thread-a');
      expect(Object.keys(snapA.draftsByThreadId)).toEqual(['thread-a']);
      expect(snapA.draftsByThreadId['thread-b']).toBeUndefined();
    } finally {
      pm.close();
    }
  });
  test('4. One out-of-range stored row (long disabled model id, over-long title) is clipped instead of failing bootstrap', () => {
    const root = createTempRoot('oversize');
    const pm = new ProfileManager({ dataRoot: root });
    try {
      const thread = pm.router.createThread({
        id: 'thread-long',
        projectId: null,
        title: 'T'.repeat(400),
        scope: 'profile',
      });
      const longModel = `vendor/${'m'.repeat(190)}`;
      const state = new StateService(pm, { isModelEnabled: () => false });
      state.setThreadModelConfig(thread.id, {
        harnessId: 'openrouter',
        providerId: 'openrouter',
        modelId: longModel,
        reasoningEffort: null,
        approvalMode: null,
      });
      const snap = state.getBootstrapSnapshot();
      const restored = snap.threads.find((t) => t.id === 'thread-long');
      expect(restored?.title.length).toBeLessThanOrEqual(256);
      expect(restored?.modelConfig.modelId).toBe(longModel);
      expect(restored?.modelConfig.fallbackWarning?.length).toBeLessThanOrEqual(256);
    } finally {
      pm.close();
    }
  });
});
