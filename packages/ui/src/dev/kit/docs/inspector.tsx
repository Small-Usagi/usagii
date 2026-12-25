import type { JSX } from '@solidjs/web';
import type {
  GitCommitEntry,
  GitDiffFile,
  PendingApprovalItem,
  ProjectRecord,
  SubagentProfile,
  SubagentRunState,
} from '@usagii/shared';
import { createSignal, onCleanup } from 'solid-js';
import {
  type BackgroundCommand,
  BackgroundCommandsCard,
} from '../../../features/inspector/BackgroundCommandsCard';
import { InspectorContent } from '../../../features/inspector/InspectorContent';
import { ProjectDetailsCard } from '../../../features/inspector/ProjectDetailsCard';
import { SubagentsListCard } from '../../../features/inspector/SubagentsListCard';
import { type ChatSession, createChatSession } from '../../../lib/chat-session';
import type { ComposerStoragePort } from '../../../lib/composer-preferences';
import { createEngineIpc } from '../../../lib/engine-ipc';
import { createSyncedSignal } from '../../../lib/sync-signal';
import type { WorkspaceSession } from '../../../lib/workspace-session';
import { SegmentedControl, toast } from '../../../primitives';
import {
  createKitRunSimulation,
  type KitRunProgress,
  kitFinishedSteps,
} from '../subagent-simulation';
import type { ComponentDocEntry } from '../types';

/**
 * A chat session with no engine. Its pending approvals come from the kit's own state, so a subagent can wait on a
 * permission; answering one only shows a toast.
 */
export function kitChatSession(
  approvals: () => readonly PendingApprovalItem[] = () => [],
): ChatSession {
  let saved: string | null = null;
  const composerStorage: ComposerStoragePort = {
    load: () => saved,
    save: (preferences) => {
      saved = JSON.stringify(preferences);
    },
  };
  const base = createChatSession(
    createEngineIpc(async () => {
      throw new Error('The component kit has no engine.');
    }),
    { composerStorage },
  );
  return {
    ...base,
    activeThreadId: () => 'kit-thread',
    pendingApprovals: approvals,
    respondToApproval: async (_requestId, decision) => {
      toast.info(decision === 'allow_once' ? 'Allowed once' : 'Declined');
    },
  };
}

const KIT_ROOT = 'C:/Users/you/projects/usagii';
const KIT_WORKTREE = 'C:/Users/you/projects/usagii-wt/composer-redesign';

const KIT_PROJECT: ProjectRecord = {
  projectId: 'kit-usagii',
  name: 'usagii',
  rootPath: KIT_ROOT,
  envKind: 'windows',
  distro: null,
  defaultBranch: 'dev',
  createdAt: 0,
  updatedAt: 0,
};

const hunk = (
  hunkId: string,
  start: number,
  lines: readonly { kind: 'context' | 'add' | 'del'; text: string }[],
): GitDiffFile['hunks'][number] => {
  let oldLine = start;
  let newLine = start;
  const numbered = lines.map((line) => {
    const row = {
      kind: line.kind,
      oldLine: line.kind === 'add' ? null : oldLine,
      newLine: line.kind === 'del' ? null : newLine,
      text: line.text,
    };
    if (line.kind !== 'add') oldLine += 1;
    if (line.kind !== 'del') newLine += 1;
    return row;
  });
  const oldLines = lines.filter((line) => line.kind !== 'add').length;
  const newLines = lines.filter((line) => line.kind !== 'del').length;
  return {
    hunkId,
    header: `@@ -${start},${oldLines} +${start},${newLines} @@`,
    oldStart: start,
    oldLines,
    newStart: start,
    newLines,
    patch: '',
    lines: numbered,
  } as GitDiffFile['hunks'][number];
};

/** The changed files, as the status list gives them: counts only, hunks load when a file opens. */
const KIT_DIFF_FILES: readonly GitDiffFile[] = [
  {
    oldPath: 'packages/ui/src/components/chat/Composer.tsx',
    newPath: 'packages/ui/src/components/chat/Composer.tsx',
    status: 'modified',
    isBinary: false,
    addedCount: 3,
    removedCount: 1,
    hunks: [],
  },
  {
    oldPath: 'packages/ui/src/components/chat/composer/ComposerPlanDock.tsx',
    newPath: 'packages/ui/src/components/chat/composer/ComposerPlanDock.tsx',
    status: 'added',
    isBinary: false,
    addedCount: 2,
    removedCount: 0,
    hunks: [],
  },
];

/** What loadFileDiff returns for each file above. */
const KIT_DIFF_DETAILS: Readonly<Record<string, GitDiffFile>> = {
  'packages/ui/src/components/chat/Composer.tsx': {
    ...(KIT_DIFF_FILES[0] as GitDiffFile),
    hunks: [
      hunk('kit-h1', 42, [
        { kind: 'context', text: '  return (' },
        { kind: 'del', text: '    <div class="ura-composer">' },
        { kind: 'add', text: '    <div class="ura-composer" data-plan={hasPlan()}>' },
        { kind: 'add', text: '      <ComposerPlanDock entries={planEntries()} />' },
        { kind: 'add', text: '      <ComposerInlineEditor draft={draft()} />' },
      ]),
    ],
  },
  'packages/ui/src/components/chat/composer/ComposerPlanDock.tsx': {
    ...(KIT_DIFF_FILES[1] as GitDiffFile),
    hunks: [
      hunk('kit-h2', 1, [
        { kind: 'add', text: "import type { JSX } from '@solidjs/web';" },
        {
          kind: 'add',
          text: 'export function ComposerPlanDock(props: PlanDockProps): JSX.Element {',
        },
      ]),
    ],
  },
};

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const KIT_COMMITS_DEV: readonly GitCommitEntry[] = [
  {
    oid: 'a1c4e9f0000000000000000000000000000000d1',
    shortOid: 'a1c4e9f',
    author: 'you',
    dateIso: minutesAgo(25),
    subject: 'Merge pull request #80 from feat/sessions-docs-wiring',
    parents: [
      'b2d5f0a0000000000000000000000000000000d2',
      'c3e6a1b0000000000000000000000000000000f1',
    ],
    refs: ['dev', 'origin/dev'],
  },
  {
    oid: 'c3e6a1b0000000000000000000000000000000f1',
    shortOid: 'c3e6a1b',
    author: 'you',
    dateIso: minutesAgo(40),
    subject: 'feat(ui): attachments inline in the composer',
    parents: ['b2d5f0a0000000000000000000000000000000d2'],
  },
  {
    oid: 'b2d5f0a0000000000000000000000000000000d2',
    shortOid: 'b2d5f0a',
    author: 'you',
    dateIso: minutesAgo(180),
    subject: 'Merge pull request #79 from fix/menu-keyboard',
    parents: ['d4f7b2c0000000000000000000000000000000d3'],
  },
  {
    oid: 'd4f7b2c0000000000000000000000000000000d3',
    shortOid: 'd4f7b2c',
    author: 'you',
    dateIso: minutesAgo(600),
    subject: 'chore: bump version to 0.1.0',
    parents: [],
  },
];

const KIT_COMMITS_FEATURE: readonly GitCommitEntry[] = [
  {
    oid: 'e5a8c3d0000000000000000000000000000000e1',
    shortOid: 'e5a8c3d',
    author: 'you',
    dateIso: minutesAgo(8),
    subject: 'feat(ui): plan dock above the composer',
    parents: ['f6b9d4e0000000000000000000000000000000e2'],
    refs: ['HEAD', 'feat/composer-redesign'],
  },
  {
    oid: 'f6b9d4e0000000000000000000000000000000e2',
    shortOid: 'f6b9d4e',
    author: 'you',
    dateIso: minutesAgo(15),
    subject: 'feat(ui): model picker grouped by harness',
    parents: [KIT_COMMITS_DEV[0]?.oid ?? ''],
  },
  ...KIT_COMMITS_DEV,
];

type KitGitState = 'feature' | 'ready' | 'clean';

/**
 * Only the parts of a workspace session the Inspector reads. The branch picker switches between the
 * main checkout on dev and a worktree on a feature branch; opening a file fills in its hunks.
 */
function createKitInspectorWorkspace(state: () => KitGitState): WorkspaceSession {
  const [details, setDetails] = createSyncedSignal<Readonly<Record<string, GitDiffFile>>>({});
  const onFeature = () => state() !== 'clean';
  const session = {
    activeProjectId: () => KIT_PROJECT.projectId,
    projects: () => [KIT_PROJECT],
    activeWorktreePath: () => (onFeature() ? KIT_WORKTREE : KIT_ROOT),
    gitStatus: () => ({
      repoPath: onFeature() ? KIT_WORKTREE : KIT_ROOT,
      envKind: 'windows' as const,
      branch: onFeature() ? 'feat/composer-redesign' : 'dev',
      headOid: onFeature() ? KIT_COMMITS_FEATURE[0]?.oid : KIT_COMMITS_DEV[0]?.oid,
      indexVersion: '0'.repeat(64),
      entries:
        state() === 'feature'
          ? [
              {
                path: 'packages/ui/src/features/chat/Composer.tsx',
                indexStatus: ' ',
                worktreeStatus: 'M',
              },
              {
                path: 'packages/ui/src/features/chat/ComposerPlanDock.tsx',
                indexStatus: '?',
                worktreeStatus: '?',
              },
            ]
          : [],
      aheadBehind:
        state() === 'feature'
          ? { ahead: 2, behind: 0, upstream: 'origin/feat/composer-redesign' }
          : state() === 'ready'
            ? { ahead: 0, behind: 0, upstream: null }
            : { ahead: 0, behind: 0, upstream: 'origin/dev' },
      worktrees: [
        { path: KIT_ROOT, branch: 'dev', headOid: KIT_COMMITS_DEV[0]?.oid ?? '', isMain: true },
        {
          path: KIT_WORKTREE,
          branch: 'feat/composer-redesign',
          headOid: KIT_COMMITS_FEATURE[0]?.oid ?? '',
          isMain: false,
        },
      ],
    }),
    diffFiles: () => (state() === 'feature' ? KIT_DIFF_FILES : []),
    diffFileDetails: details,
    commits: () => (onFeature() ? KIT_COMMITS_FEATURE : KIT_COMMITS_DEV),
    loadLog: async () => {},
    loadFileDiff: async (filePath: string) => {
      const file = KIT_DIFF_DETAILS[filePath] ?? null;
      if (file) setDetails((prev) => ({ ...prev, [filePath]: file }));
      return file;
    },
    applyHunk: async (mode: string) => {
      toast.info(`${mode.replace('_', ' ')} clicked`);
    },
    selectWorktree: async (path: string) => {
      toast.info(`Switched to ${path === KIT_ROOT ? 'dev' : 'feat/composer-redesign'}`);
    },
    // The Git actions menu calls this; the kit only shows that it was picked and never reaches the engine.
    syncGit: async (action: string): Promise<boolean> => {
      toast.info(`${action.replace('_', ' ')} picked (kit only)`);
      return true;
    },
  };
  return session as unknown as WorkspaceSession;
}

export const KIT_PROFILES: readonly SubagentProfile[] = [
  {
    id: 'explore',
    name: 'Explore',
    role: 'Read-only codebase exploration',
    roleKind: 'explore',
    modelTier: 'lightweight',
    harnessId: 'gemini-cli',
    providerId: 'google',
    modelId: 'google/gemini-2.5-flash',
    reasoningEffort: 'low',
    workspaceMode: 'read_only',
    toolPolicies: { read_file: 'allow', grep_search: 'allow' },
    maxTurns: 8,
  },
  {
    id: 'implement',
    name: 'Implement',
    role: 'Makes the change in a worktree',
    roleKind: 'implement',
    modelTier: 'standard',
    harnessId: 'claude-code',
    providerId: 'anthropic',
    modelId: 'anthropic/claude-sonnet-4-5',
    reasoningEffort: 'medium',
    workspaceMode: 'worktree',
    toolPolicies: { read_file: 'allow', edit_file: 'ask' },
    maxTurns: 20,
  },
  {
    id: 'review',
    name: 'Review',
    role: 'Reviews a diff for bugs',
    roleKind: 'review',
    modelTier: 'standard',
    harnessId: 'claude-code',
    providerId: 'anthropic',
    modelId: 'anthropic/claude-sonnet',
    reasoningEffort: 'medium',
    workspaceMode: 'read_only',
    toolPolicies: { read_file: 'allow' },
    maxTurns: 12,
  },
] as unknown as readonly SubagentProfile[];

export type KitSubagentState = 'busy' | 'done' | 'none';

const KIT_IMPLEMENT_RUN = 'run-kit-inspector-3';

/** While runs are busy, the Implement run waits on permission to edit a file. */
export function kitApprovals(state: KitSubagentState): readonly PendingApprovalItem[] {
  if (state !== 'busy') return [];
  return [
    {
      requestId: `apr-sub-${KIT_IMPLEMENT_RUN}-1`,
      turnId: 'turn-kit-1',
      toolCallId: `subagent:${KIT_IMPLEMENT_RUN}:1`,
      toolKey: 'edit_file',
      title: 'edit durable-chat.ts',
      toolKind: 'edit',
    },
  ] as unknown as readonly PendingApprovalItem[];
}

/** How long each Explore step takes in the kit, in seconds, so the bar's segments differ. */
const KIT_EXPLORE_STEP_SEC = [2.4, 4.6, 1.8] as const;

/**
 * The sample runs. `baseMs` is when the page opened, so times stay put between updates; `explore`
 * is the live Explore run while runs are busy, which keeps stepping through its plan.
 */
export function kitRuns(
  state: KitSubagentState,
  baseMs: number,
  explore?: KitRunProgress,
): readonly SubagentRunState[] {
  if (state === 'none') return [];
  const startedAt = baseMs - 40_000;
  const busy = state === 'busy';
  const exploreProgress: KitRunProgress =
    busy && explore
      ? explore
      : {
          status: 'completed',
          currentStep: 3,
          startedAt,
          finishedAt: startedAt + 22_000,
          steps: kitFinishedSteps(KIT_EXPLORE_STEP_SEC, startedAt + 22_000),
        };
  const exploreLabels = ['Scan the composer files', 'Read the plan state', 'Return the call map'];
  const implementSteps = kitFinishedSteps([3.1, 6.4], baseMs - 4_000);
  const reviewSteps = kitFinishedSteps([9, 21], startedAt - 90_000);
  return [
    {
      runId: 'run-kit-inspector-1',
      profileId: 'explore',
      profileName: 'Explore',
      roleKind: 'explore',
      executionMode: 'in_process',
      status: exploreProgress.status,
      currentStep: exploreProgress.currentStep,
      totalSteps: 3,
      startedAt: exploreProgress.startedAt,
      finishedAt: exploreProgress.finishedAt,
      returnEnvelope:
        exploreProgress.status === 'completed'
          ? 'Found the plan entries in chat-session.ts.'
          : undefined,
      steps: exploreProgress.steps.map((step, i) => ({
        index: i + 1,
        label: exploreLabels[i] ?? '',
        ...step,
        ...(i === 0 && step.status === 'completed' ? { summary: 'Found 6 files' } : {}),
      })),
    },
    ...(busy
      ? [
          {
            runId: KIT_IMPLEMENT_RUN,
            profileId: 'implement',
            profileName: 'Implement',
            roleKind: 'implement',
            executionMode: 'in_process',
            status: 'running',
            currentStep: 3,
            totalSteps: 5,
            startedAt: implementSteps[0]?.startedAt ?? baseMs,
            activeToolActivity: 'edit durable-chat.ts',
            steps: [
              { index: 1, label: 'Claimed 3 files in worktree', ...implementSteps[0] },
              { index: 2, label: 'Drafted delta hydration', ...implementSteps[1] },
              {
                index: 3,
                label: 'Edit durable-chat.ts',
                status: 'running',
                startedAt: baseMs - 4_000,
              },
              { index: 4, label: 'Run the chat tests', status: 'pending' },
              { index: 5, label: 'Hand back the diff', status: 'pending' },
            ],
          },
        ]
      : []),
    {
      runId: 'run-kit-inspector-2',
      profileId: 'review',
      profileName: 'Review',
      roleKind: 'review',
      executionMode: 'in_process',
      status: 'completed',
      currentStep: 2,
      totalSteps: 2,
      startedAt: startedAt - 120_000,
      finishedAt: startedAt - 90_000,
      returnEnvelope: 'No blocking issues in the diff.',
      steps: [
        { index: 1, label: 'Read the diff', ...reviewSteps[0] },
        { index: 2, label: 'Report findings', ...reviewSteps[1] },
      ],
    },
  ] as unknown as readonly SubagentRunState[];
}

/**
 * The side box as the app lays it out: a 320px column with the pane's own top and edge insets on the app's
 * canvas, beside a stand-in chat, so the cards read at the size they have in a real window.
 */
function KitAppFrame(props: { readonly children: JSX.Element }): JSX.Element {
  return (
    <div class="ura-kit-frame-h-560 flex w-full min-w-0 overflow-hidden rounded-panel border border-solid border-border-subtle bg-bg-canvas">
      <div aria-hidden="true" class="flex-1 min-w-0 flex flex-col justify-end gap-3 p-4">
        <div class="self-end ura-kit-stub-short h-10 rounded-panel bg-bg-elevated" />
        <div class="flex flex-col gap-2">
          <div class="w-full h-2.5 rounded-control bg-bg-subtle" />
          <div class="ura-kit-stub-long h-2.5 rounded-control bg-bg-subtle" />
          <div class="ura-kit-stub-short h-2.5 rounded-control bg-bg-subtle" />
        </div>
        <div class="w-full h-composer-min rounded-panel border border-solid border-border-subtle bg-bg-elevated" />
      </div>
      <div class="ura-inspector-pane w-inspector min-w-inspector shrink-0 pr-3 pb-3 flex flex-col min-h-0 h-full overflow-hidden">
        <div class="h-fit max-h-full w-full min-w-0 flex flex-col overflow-y-auto overflow-x-hidden scrollbar-ura">
          {props.children}
        </div>
      </div>
    </div>
  );
}

const subagentCallbacks = {
  onOpenSubagentSideChat: (runId: string) => toast.info(`Opened ${runId} in the side chat`),
  onAbortSubagent: () => toast.warning('Stop clicked'),
  onRetrySubagent: () => toast.info('Retry clicked'),
};

const gitControl = (
  value: () => KitGitState,
  onChange: (next: KitGitState) => void,
): JSX.Element => (
  <SegmentedControl
    ariaLabel="Git state"
    compact
    value={value()}
    onChange={onChange}
    options={[
      { value: 'feature', label: 'Changes to commit' },
      { value: 'ready', label: 'Branch not pushed' },
      { value: 'clean', label: 'On dev, up to date' },
    ]}
  />
);

const subagentControl = (
  value: () => KitSubagentState,
  onChange: (next: KitSubagentState) => void,
): JSX.Element => (
  <SegmentedControl
    ariaLabel="Subagents"
    compact
    value={value()}
    onChange={onChange}
    options={[
      { value: 'busy', label: 'Running, one needs you' },
      { value: 'done', label: 'All finished' },
      { value: 'none', label: 'None yet' },
    ]}
  />
);

type KitBackgroundState = 'busy' | 'done' | 'none';

const KIT_DEV_SERVER_LINES = [
  '$ vite --host',
  '  VITE v7.1.3  ready in 412 ms',
  '  ➜  Local:   http://localhost:5173/',
  '  ➜  Network: use --host to expose',
];
const KIT_DEV_SERVER_LIVE = [
  '12:04:11 [vite] hmr update /src/components/chat/Composer.tsx',
  '12:04:19 [vite] page reload src/styles/composer-dock.css',
  '12:04:26 [vite] hmr update /src/features/inspector/InspectorContent.tsx',
  '12:04:40 [vite] hmr update /src/lib/chat-session.ts',
];
const KIT_TEST_LINES = [
  'bun test v1.5.0',
  'test/composer-queue.test.tsx:',
  '✓ queued follow-ups keep their order [41.20ms]',
  '✓ steer sends the queued message now [18.07ms]',
  '',
  'Waiting for file changes…',
];
const KIT_BUILD_LINES = [
  '   Compiling usagii-engine v0.1.0 (/home/dev/usagii/src-tauri)',
  'error[E0425]: cannot find value `window_label` in this scope',
  '   --> src/detach.rs:88:23',
  '    |',
  '88  |         emit_to(&app, window_label, payload)?;',
  '    |                       ^^^^^^^^^^^^ not found in this scope',
  '',
  'error: could not compile `usagii-engine` (bin "usagii") due to 1 previous error',
];

/**
 * The kit's background shell commands: a dev server that keeps printing, a test watcher, a build
 * that failed and, once finished, a stopped container. Stop marks one stopped, as the engine would.
 */
function createKitBackgroundCommands(state: () => KitBackgroundState) {
  const baseMs = Date.now();
  const [ticks, setTicks] = createSignal(0);
  const [stopped, setStopped] = createSignal<ReadonlyMap<string, number>>(new Map());
  const timer = setInterval(() => setTicks((n) => n + 1), 2500);
  onCleanup(() => clearInterval(timer));
  const commands = (): readonly BackgroundCommand[] => {
    const current = state();
    if (current === 'none') return [];
    const live = KIT_DEV_SERVER_LIVE.slice(0, Math.min(KIT_DEV_SERVER_LIVE.length, ticks()));
    const finishedAll = current === 'done';
    const stop = (cmd: BackgroundCommand): BackgroundCommand => {
      const stoppedAt = stopped().get(cmd.id);
      return stoppedAt !== undefined && cmd.status === 'running'
        ? { ...cmd, status: 'stopped', finishedAt: stoppedAt }
        : cmd;
    };
    const list: BackgroundCommand[] = [
      {
        id: 'dev-server',
        command: 'bun run dev --filter @usagii/ui',
        cwd: '~/usagii/packages/ui',
        status: finishedAll ? 'stopped' : 'running',
        startedAt: baseMs - 3 * 60_000 - 12_000,
        ...(finishedAll ? { finishedAt: baseMs - 20_000 } : {}),
        output: [...KIT_DEV_SERVER_LINES, ...live],
      },
      {
        id: 'test-watch',
        command: 'bun test --watch test/composer-queue.test.tsx',
        cwd: '~/usagii/packages/ui',
        status: finishedAll ? 'done' : 'running',
        startedAt: baseMs - 48_000,
        ...(finishedAll ? { finishedAt: baseMs - 6_000, exitCode: 0 } : {}),
        output: KIT_TEST_LINES,
      },
      {
        id: 'tauri-build',
        command: 'cargo build --release --manifest-path src-tauri/Cargo.toml',
        cwd: '~/usagii',
        status: 'failed',
        startedAt: baseMs - 2 * 60_000,
        finishedAt: baseMs - 84_000,
        exitCode: 101,
        output: KIT_BUILD_LINES,
      },
    ];
    return list.map(stop);
  };
  return {
    commands,
    onStop: (cmd: BackgroundCommand) => {
      setStopped((prev) => (prev.has(cmd.id) ? prev : new Map([...prev, [cmd.id, Date.now()]])));
      toast.warning(`Stopped ${cmd.command}`);
    },
    onOpenInTerminal: (cmd: BackgroundCommand) =>
      toast.info(`Opened ${cmd.command} in the terminal`),
  };
}

const backgroundControl = (
  value: () => KitBackgroundState,
  onChange: (next: KitBackgroundState) => void,
): JSX.Element => (
  <SegmentedControl
    ariaLabel="Background commands"
    compact
    value={value()}
    onChange={onChange}
    options={[
      { value: 'busy', label: 'Two running, one failed' },
      { value: 'done', label: 'All finished' },
      { value: 'none', label: 'None' },
    ]}
  />
);

export const inspectorDocs: readonly ComponentDocEntry[] = [
  {
    id: 'inspector-content',
    name: 'InspectorContent',
    section: 'workspace',
    status: 'canonical',
    summary:
      'The side box on the right of a chat: the Project card (Git actions menu, branch, sync, uncommitted changes and recent commits), the Subagents card, and the Background commands card while shell commands run in the background. The docked column and the titlebar popover both render it.',
    guidelines: {
      doUse: [
        'Render it in the Inspector column or its titlebar popover, at the Inspector width.',
        'Pass the workspace session of the active project, so the Project card shows its branch and changes.',
        'Pass subagentRuns and subagentProfiles from the chat session, so each run gets its own card.',
      ],
      avoid: [
        'Adding a third card here for a one-off view; a plan or checklist belongs in the composer plan dock.',
        'Wrapping it in another card or border; each card already draws its own.',
        'Rendering it without a workspace session in the app; the Project card then shows no branch.',
      ],
    },
    importStatement: "import { InspectorContent } from '@/features/inspector/InspectorContent';",
    sourcePath: 'packages/ui/src/features/inspector/InspectorContent.tsx',
    keywords: ['inspector', 'side box', 'side panel', 'right panel', 'git', 'subagents', 'context'],
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description: 'The chat session: active thread and pending approvals.',
      },
      {
        name: 'workspaceSession',
        type: 'WorkspaceSession',
        description: 'The active project: branch, worktrees, changed files and commits.',
      },
      {
        name: 'onOpenGit',
        type: '() => void',
        description: 'Opens the Git pane: from the uncommitted row and the Git actions menu.',
      },
      { name: 'onOpenHistory', type: '() => void', description: 'Opens the full commit history.' },
      {
        name: 'subagentRuns',
        type: 'readonly SubagentRunState[]',
        description: 'The thread’s subagent runs, one card each.',
      },
      {
        name: 'subagentProfiles',
        type: 'readonly SubagentProfile[]',
        description: 'Profiles, for each run’s role icon and model.',
      },
      {
        name: 'activeSubagentSideChatId',
        type: 'string | null',
        description: 'The run open in the side chat, which its card marks.',
      },
      {
        name: 'onOpenSubagentSideChat',
        type: '(runId: string) => void',
        description: 'Opens a run in the side chat.',
      },
      {
        name: 'onAbortSubagent',
        type: '(run: SubagentRunState) => void',
        description: 'Stops a running run.',
      },
      {
        name: 'onRetrySubagent',
        type: '(run: SubagentRunState) => void',
        description: 'Retries a failed run.',
      },
      {
        name: 'backgroundCommands',
        type: 'readonly BackgroundCommand[]',
        description:
          'Shell commands the session left running. The card shows only while there are some.',
      },
      {
        name: 'onStopBackgroundCommand',
        type: '(command: BackgroundCommand) => void',
        description: 'Stops a running command.',
      },
      {
        name: 'onOpenBackgroundCommand',
        type: '(command: BackgroundCommand) => void',
        description: 'Opens a command’s full output in the bottom terminal.',
      },
    ],
    playground: () => {
      const [git, setGit] = createSignal<KitGitState>('feature');
      const [agents, setAgents] = createSignal<KitSubagentState>('busy');
      const session = kitChatSession(() => kitApprovals(agents()));
      const baseMs = Date.now();
      const explore = createKitRunSimulation(KIT_EXPLORE_STEP_SEC);
      const workspace = createKitInspectorWorkspace(git);
      const [shells, setShells] = createSignal<KitBackgroundState>('busy');
      const background = createKitBackgroundCommands(shells);
      return (
        <div class="flex flex-col gap-3">
          <KitAppFrame>
            <InspectorContent
              session={session}
              workspaceSession={workspace}
              onOpenGit={() => toast.info('Git pane opened')}
              onOpenHistory={() => toast.info('History clicked')}
              subagentRuns={kitRuns(agents(), baseMs, explore())}
              subagentProfiles={KIT_PROFILES}
              {...subagentCallbacks}
              backgroundCommands={background.commands()}
              onStopBackgroundCommand={background.onStop}
              onOpenBackgroundCommand={background.onOpenInTerminal}
            />
          </KitAppFrame>
          {gitControl(git, setGit)}
          {subagentControl(agents, setAgents)}
          {backgroundControl(shells, setShells)}
        </div>
      );
    },
  },
  {
    id: 'project-details-card',
    name: 'ProjectDetailsCard',
    section: 'workspace',
    status: 'canonical',
    summary:
      'The Project card at the top of the side box: a Git tree button and a Git actions menu in its header, a status strip with the branch picker and where the branch stands against its upstream, and a timeline whose top row opens the uncommitted changes in the Git pane, then the latest commits with their id and age on the right.',
    guidelines: {
      doUse: [
        'Use it as the first card of the side box, through InspectorContent.',
        'Let the branch picker switch worktrees; the branch shows once, in the status strip.',
        'Put git actions in the header menu: Commit changes while files are changed, Create PR on a clean branch, then push, pull, fetch, stash and the Git pane.',
        'Keep the timeline to the latest few commits; View history opens the full list.',
        'Let the Git tree button pick how the timeline shows: Detailed (two lines, with branch tag and short id), Compact (subject and age only) or Hide. The choice is kept on this device.',
      ],
      avoid: [
        'Showing it with no active project; it falls back to a plain Project heading and no branch.',
        'Listing the changed files or their diff counts in the card; the Git pane shows them.',
        'Showing a checks result that isn’t wired to real CI; leave it out until it is.',
        'Placing it outside the side box, where its fixed width and card style don’t fit.',
      ],
    },
    importStatement:
      "import { ProjectDetailsCard } from '@/features/inspector/ProjectDetailsCard';",
    sourcePath: 'packages/ui/src/features/inspector/ProjectDetailsCard.tsx',
    keywords: [
      'project',
      'git',
      'branch',
      'worktree',
      'changes',
      'diff',
      'commit graph',
      'inspector',
    ],
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Used for the active thread and to quote a hunk into the draft.',
      },
      {
        name: 'workspaceSession',
        type: 'WorkspaceSession',
        description: 'Branch, worktrees, changed files, hunks and commits of the active project.',
      },
      {
        name: 'onOpenGit',
        type: '() => void',
        description: 'Opens the Git pane, from the uncommitted row and the Git actions menu.',
      },
      { name: 'onOpenHistory', type: '() => void', description: 'Opens the full commit history.' },
    ],
    playground: () => {
      const [git, setGit] = createSignal<KitGitState>('feature');
      const session = kitChatSession();
      const workspace = createKitInspectorWorkspace(git);
      return (
        <div class="flex flex-col gap-3">
          <KitAppFrame>
            <div class="ura-ctx-cards">
              <ProjectDetailsCard
                session={session}
                workspaceSession={workspace}
                onOpenGit={() => toast.info('Git pane opened')}
                onOpenHistory={() => toast.info('History clicked')}
              />
            </div>
          </KitAppFrame>
          {gitControl(git, setGit)}
        </div>
      );
    },
  },
  {
    id: 'subagents-list-card',
    name: 'SubagentsListCard',
    section: 'workspace',
    status: 'canonical',
    summary:
      'The Subagents card in the side box: a collapsible list with one SubagentInspectorCard per run, and a count of how many are still running in its header.',
    guidelines: {
      doUse: [
        'Use it as the second card of the side box, through InspectorContent.',
        'Pass runs and profiles together, so each card shows its role and model.',
        'Let it stay collapsed and idle when the thread has no subagents.',
      ],
      avoid: [
        'Filtering out finished runs; the list keeps them so their results stay one click away.',
        'Passing parallel-run candidates as subagentRuns; they go in subagents, as plain rows.',
        'Adding run controls outside the run cards; stop and retry live on each card.',
      ],
    },
    importStatement: "import { SubagentsListCard } from '@/features/inspector/SubagentsListCard';",
    sourcePath: 'packages/ui/src/features/inspector/SubagentsListCard.tsx',
    keywords: ['subagents', 'agents', 'runs', 'inspector', 'side box'],
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Used to match and answer a run’s pending approval.',
      },
      {
        name: 'subagentRuns',
        type: 'readonly SubagentRunState[]',
        description: 'The runs to list, one card each.',
      },
      {
        name: 'subagentProfiles',
        type: 'readonly SubagentProfile[]',
        description: 'Profiles, for each run’s role icon and model.',
      },
      {
        name: 'subagents',
        type: 'readonly InspectorSubagentItem[]',
        description:
          'Parallel-run candidates, shown as plain rows under the runs with a Focus button.',
      },
      {
        name: 'onFocusSubagent',
        type: '(id: string) => void',
        description: 'Focus button on a parallel-run candidate row.',
      },
      {
        name: 'activeSubagentSideChatId',
        type: 'string | null',
        description: 'The run open in the side chat, which its card marks.',
      },
      {
        name: 'onOpenSubagentSideChat',
        type: '(runId: string) => void',
        description: 'Opens a run in the side chat.',
      },
      {
        name: 'onAbortSubagent',
        type: '(run: SubagentRunState) => void',
        description: 'Stops a running run.',
      },
      {
        name: 'onRetrySubagent',
        type: '(run: SubagentRunState) => void',
        description: 'Retries a failed run.',
      },
    ],
    playground: () => {
      const [agents, setAgents] = createSignal<KitSubagentState>('busy');
      const session = kitChatSession(() => kitApprovals(agents()));
      const baseMs = Date.now();
      const explore = createKitRunSimulation(KIT_EXPLORE_STEP_SEC);
      return (
        <div class="flex flex-col gap-3">
          <KitAppFrame>
            <div class="ura-ctx-cards">
              <SubagentsListCard
                session={session}
                subagentRuns={kitRuns(agents(), baseMs, explore())}
                subagentProfiles={KIT_PROFILES}
                {...subagentCallbacks}
              />
            </div>
          </KitAppFrame>
          {subagentControl(agents, setAgents)}
        </div>
      );
    },
  },
  {
    id: 'background-commands-card',
    name: 'BackgroundCommandsCard',
    section: 'workspace',
    status: 'canonical',
    summary:
      'The Background commands card in the side box, below Subagents: one row per shell command the session left running, with the command, its status and elapsed time. A row opens onto the last lines of its output, a terminal button opens the whole output in the bottom terminal, and Stop ends a command that is still running.',
    guidelines: {
      doUse: [
        'Use it for shell commands left running, such as a dev server, a test watcher or a long build. Subagents keep their own card.',
        'Keep each row to the command, its status, elapsed time and icon buttons; the full output belongs in the terminal.',
        'Open a failed command onto its output, since the error is what the reader comes for.',
      ],
      avoid: [
        'Showing it with nothing to list; it hides itself while there are no commands.',
        'Putting it on the composer’s top edge beside the queue and checklist, where it would compete with them for room.',
        'Listing commands that already finished in the foreground; those show in the chat as tool steps.',
      ],
    },
    importStatement:
      "import { BackgroundCommandsCard } from '@/features/inspector/BackgroundCommandsCard';",
    sourcePath: 'packages/ui/src/features/inspector/BackgroundCommandsCard.tsx',
    keywords: [
      'background',
      'shell',
      'command',
      'process',
      'dev server',
      'terminal',
      'running',
      'inspector',
    ],
    props: [
      {
        name: 'commands',
        type: 'readonly BackgroundCommand[]',
        description:
          'The session’s background commands: command, folder, status, start and end time, exit code and output lines.',
      },
      {
        name: 'onStop',
        type: '(command: BackgroundCommand) => void',
        description: 'Stops a running command. Without it, rows show no Stop button.',
      },
      {
        name: 'onOpenInTerminal',
        type: '(command: BackgroundCommand) => void',
        description: 'Opens the command’s full output in the bottom terminal.',
      },
      {
        name: 'tailLines',
        type: 'number',
        description: 'How many of the last output lines a row shows. Default 8.',
      },
    ],
    playground: () => {
      const [shells, setShells] = createSignal<KitBackgroundState>('busy');
      const background = createKitBackgroundCommands(shells);
      return (
        <div class="flex flex-col gap-3">
          <KitAppFrame>
            <div class="ura-ctx-cards">
              <BackgroundCommandsCard
                commands={background.commands()}
                onStop={background.onStop}
                onOpenInTerminal={background.onOpenInTerminal}
              />
            </div>
          </KitAppFrame>
          {backgroundControl(shells, setShells)}
          {shells() === 'none' ? (
            <p class="text-caption text-fg-muted">
              With no background commands, the card hides itself.
            </p>
          ) : null}
        </div>
      );
    },
  },
];
