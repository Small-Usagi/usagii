import type { JSX } from '@solidjs/web';
import type {
  GitCommitEntry,
  GitDiffFile,
  GitDiffHunk,
  GitDiffLine,
  GitStatusEntry,
  ProjectRecord,
} from '@usagii/shared';
import { createSignal, onCleanup, Show } from 'solid-js';
import { DiffWalkthroughPane } from '../../../features/diff/DiffWalkthroughPane';
import type { WorkspaceSessionIpc } from '../../../lib/engine-ipc';
import { createNoopWorkspaceIpc } from '../../../lib/noop-ipc';
import { createWorkspaceSession, type WorkspaceSession } from '../../../lib/workspace-session';
import { GitWorkspace } from '../../../pages/GitWorkspace';
import { Button } from '../../../primitives';
import { type ComponentDocEntry, type KitFrameHeight, kitFrameHeightClass } from '../types';

/* A small in-memory repository: four changed files whose hunks can be staged, reverted and
   committed, so the Changes pane and the Diff Walkthrough behave as they do on a real worktree. */

const KIT_REPO = 'C:/kit/usagii';

type LineSpec = readonly ['context' | 'add' | 'del', string];

interface KitHunk {
  readonly hunk: GitDiffHunk;
  staged: boolean;
}

interface KitFile {
  readonly path: string;
  readonly status: GitDiffFile['status'];
  readonly isBinary: boolean;
  hunks: KitHunk[];
}

function makeHunk(
  path: string,
  hunkId: string,
  oldStart: number,
  newStart: number,
  specs: readonly LineSpec[],
): GitDiffHunk {
  let oldLine = oldStart;
  let newLine = newStart;
  const lines: GitDiffLine[] = specs.map(([kind, text]) => {
    const line: GitDiffLine = {
      kind,
      oldLine: kind === 'add' ? null : oldLine,
      newLine: kind === 'del' ? null : newLine,
      text,
    };
    if (kind !== 'add') oldLine += 1;
    if (kind !== 'del') newLine += 1;
    return line;
  });
  const oldLines = specs.filter(([kind]) => kind !== 'add').length;
  const newLines = specs.filter(([kind]) => kind !== 'del').length;
  const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`;
  const sign = { context: ' ', add: '+', del: '-' } as const;
  const isNew = oldStart === 0;
  const patch = [
    `diff --git a/${path} b/${path}`,
    ...(isNew ? ['new file mode 100644', '--- /dev/null'] : [`--- a/${path}`]),
    `+++ b/${path}`,
    header,
    ...specs.map(([kind, text]) => `${sign[kind]}${text}`),
    '',
  ].join('\n');
  return { hunkId, header, oldStart, oldLines, newStart, newLines, patch, lines };
}

const CARD = 'packages/ui/src/features/inspector/ProjectDetailsCard.tsx';
const VIEW = 'packages/ui/src/features/inspector/git-tree-view.ts';
const DOCS = 'docs/PRIMITIVES.md';
const LOGO = 'packages/ui/src/assets/logo.png';

function kitFiles(): KitFile[] {
  return [
    {
      path: CARD,
      status: 'modified',
      isBinary: false,
      hunks: [
        {
          staged: false,
          hunk: makeHunk(CARD, 'card-1', 54, 54, [
            ['context', '  const [gitMenuOpen, setGitMenuOpen] = createSignal(false);'],
            ['add', '  const [treeMenuOpen, setTreeMenuOpen] = createSignal(false);'],
            ['add', '  const [treeView, setTreeView] = createGitTreeView();'],
            ['context', '  let gitMenuAnchorRef: HTMLDivElement | undefined;'],
          ]),
        },
        {
          staged: false,
          hunk: makeHunk(CARD, 'card-2', 262, 264, [
            ['context', '            <IconButton'],
            ['del', '              onClick={() => setTreeMenuOpen((prev) => !prev)}'],
            ['add', '              onClick={() => {'],
            ['add', '                setGitMenuOpen(false);'],
            ['add', '                setTreeMenuOpen((prev) => !prev);'],
            ['add', '              }}'],
            [
              'context',
              '              icon={<ListSetting class="stroke-icon" aria-hidden="true" />}',
            ],
          ]),
        },
      ],
    },
    {
      path: VIEW,
      status: 'added',
      isBinary: false,
      hunks: [
        {
          staged: true,
          hunk: makeHunk(VIEW, 'view-1', 0, 1, [
            ['add', "export type GitTreeView = 'detailed' | 'compact' | 'hidden';"],
            ['add', ''],
            ['add', "export const GIT_TREE_VIEW_STORAGE_KEY = 'usagii.inspectorGitTree';"],
            ['add', ''],
            ['add', 'export function readGitTreeView(): GitTreeView {'],
            ['add', '  const stored = window.localStorage.getItem(GIT_TREE_VIEW_STORAGE_KEY);'],
            ['add', "  return stored === 'compact' || stored === 'hidden' ? stored : 'detailed';"],
            ['add', '}'],
          ]),
        },
      ],
    },
    {
      path: DOCS,
      status: 'modified',
      isBinary: false,
      hunks: [
        {
          staged: false,
          hunk: makeHunk(DOCS, 'docs-1', 163, 163, [
            ['del', '| **`<CommitGraph />`** | two-line `48px` commit rows. |'],
            [
              'add',
              '| **`<CommitGraph />`** | two-line `48px` commit rows; `oneLineRows` makes them `32px`. |',
            ],
          ]),
        },
      ],
    },
    { path: LOGO, status: 'modified', isBinary: true, hunks: [] },
  ];
}

function createKitGitIpc(): WorkspaceSessionIpc {
  let files = kitFiles();
  /* The binary file has no hunks, so it carries its own staged flag. */
  let logoStaged = false;
  let version = 1;
  let commitCount = 0;
  const log: GitCommitEntry[] = [
    {
      oid: 'c0ffee1234567890c0ffee1234567890c0ffee12',
      shortOid: 'c0ffee1',
      author: 'Usagi',
      dateIso: '2026-12-15T08:40:00Z',
      subject: 'feat(ui): Git tree view menu on the Inspector git card',
      refs: ['HEAD', 'feat/kit-docs-git-tree-view'],
    },
  ];
  const project: ProjectRecord = {
    projectId: 'kit-project',
    name: 'usagii',
    rootPath: KIT_REPO,
    envKind: 'windows',
    distro: null,
    defaultBranch: 'dev',
    createdAt: 1,
    updatedAt: 1,
  };
  const indexVersion = (): string => version.toString(16).padStart(64, '0');
  const changed = () => {
    version += 1;
    files = files.filter((f) => f.hunks.length > 0 || (f.isBinary && f.path === LOGO));
  };
  const hasSide = (file: KitFile, staged: boolean): boolean =>
    file.isBinary
      ? file.path === LOGO && logoStaged === staged
      : file.hunks.some((h) => h.staged === staged);
  const diffFile = (file: KitFile, staged: boolean, withHunks: boolean): GitDiffFile => {
    const hunks = file.hunks.filter((h) => h.staged === staged).map((h) => h.hunk);
    const count = (kind: 'add' | 'del') =>
      hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === kind).length, 0);
    return {
      oldPath: file.path,
      newPath: file.path,
      status: file.status,
      isBinary: file.isBinary,
      addedCount: count('add'),
      removedCount: count('del'),
      hunks: withHunks ? hunks : [],
    };
  };
  const statusOf = (file: KitFile): GitStatusEntry => {
    const letter = file.status === 'added' ? 'A' : 'M';
    const staged = hasSide(file, true);
    const unstaged = hasSide(file, false);
    if (file.status === 'added' && !staged) {
      return { path: file.path, indexStatus: '?', worktreeStatus: '?' };
    }
    return {
      path: file.path,
      indexStatus: staged ? letter : '.',
      worktreeStatus: unstaged ? 'M' : '.',
    };
  };

  return {
    ...createNoopWorkspaceIpc(),
    async importProject() {
      return { projects: [project], activeProjectId: project.projectId };
    },
    async listProjects() {
      return { projects: [project], activeProjectId: project.projectId };
    },
    async getGitStatus(repoPath) {
      return {
        repoPath,
        envKind: 'windows',
        branch: 'feat/kit-docs-git-tree-view',
        headOid: log[0]?.oid ?? null,
        indexVersion: indexVersion(),
        entries: files.map(statusOf),
        worktrees: [
          {
            path: repoPath,
            branch: 'feat/kit-docs-git-tree-view',
            headOid: log[0]?.oid ?? null,
            isMain: true,
          },
        ],
        aheadBehind: {
          ahead: commitCount + 1,
          behind: 0,
          upstream: 'origin/feat/kit-docs-git-tree-view',
        },
      };
    },
    async getGitDiff(input) {
      const detail = !input.summaryOnly && input.filePath !== undefined;
      return {
        repoPath: input.repoPath,
        staged: input.staged,
        indexVersion: indexVersion(),
        files: files
          .filter((f) => hasSide(f, input.staged))
          .filter((f) => input.filePath === undefined || f.path === input.filePath)
          .map((f) => diffFile(f, input.staged, detail || input.filePath === undefined)),
      };
    },
    async applyGitHunk(input) {
      const target = files.find((f) => f.path === input.filePath);
      const toStaged = (hunks: KitHunk[], staged: boolean) => {
        for (const h of hunks) h.staged = staged;
      };
      switch (input.mode) {
        case 'stage_all':
        case 'unstage_all':
          for (const f of files) toStaged(f.hunks, input.mode === 'stage_all');
          logoStaged = input.mode === 'stage_all';
          break;
        case 'stage_file':
        case 'unstage_file':
          if (target) toStaged(target.hunks, input.mode === 'stage_file');
          if (target?.path === LOGO) logoStaged = input.mode === 'stage_file';
          break;
        case 'stage_hunk':
        case 'unstage_hunk':
          if (target) {
            toStaged(
              target.hunks.filter((h) => h.hunk.patch === input.hunkPatch),
              input.mode === 'stage_hunk',
            );
          }
          break;
        case 'revert_hunk':
          if (target) target.hunks = target.hunks.filter((h) => h.hunk.patch !== input.hunkPatch);
          break;
        case 'revert_file':
          if (target) target.hunks = target.hunks.filter((h) => h.staged);
          if (target?.path === LOGO && !logoStaged) files = files.filter((f) => f !== target);
          break;
      }
      changed();
      return { applied: true, stale: false, indexVersion: indexVersion(), oid: null };
    },
    async commitGit(input) {
      commitCount += 1;
      for (const f of files) f.hunks = f.hunks.filter((h) => !h.staged);
      if (logoStaged) files = files.filter((f) => f.path !== LOGO);
      logoStaged = false;
      changed();
      const oid = `${commitCount.toString(16).padStart(7, '0')}${'a'.repeat(33)}`;
      log.unshift({
        oid,
        shortOid: oid.slice(0, 7),
        author: 'Usagi',
        dateIso: new Date().toISOString(),
        subject: input.message.split('\n')[0] ?? input.message,
        refs: ['HEAD', 'feat/kit-docs-git-tree-view'],
      });
      for (const older of log.slice(1)) delete (older as { refs?: unknown }).refs;
      return { applied: true, stale: false, indexVersion: indexVersion(), oid };
    },
    async getGitLog(input) {
      return { repoPath: input.repoPath, commits: [...log] };
    },
    async getGitBlame(input) {
      return { repoPath: input.repoPath, filePath: input.filePath, lines: [] };
    },
  };
}

/** A workspace session on the kit repository, opened once the demo mounts and closed with it. */
function useKitGitSession(): WorkspaceSession {
  const session = createWorkspaceSession(createKitGitIpc());
  queueMicrotask(() => {
    void session.importProject(KIT_REPO);
  });
  onCleanup(() => session.dispose());
  return session;
}

/** A bordered box of fixed height, since both panes fill their parent the way they do in a dock. */
const frame = (body: JSX.Element, height: KitFrameHeight = 560): JSX.Element => (
  <div
    class={`${kitFrameHeightClass(height)} flex rounded-panel border border-solid border-border-subtle bg-bg-canvas overflow-hidden`}
  >
    {body}
  </div>
);

function ChangesPaneDemo(props: { readonly height?: KitFrameHeight }): JSX.Element {
  const session = useKitGitSession();
  const [note, setNote] = createSignal('');
  return (
    <div class="flex flex-col gap-2">
      {frame(
        <div class="flex-1 min-w-0 flex flex-col">
          <GitWorkspace
            section="changes"
            session={session}
            confirmRevertFile={async () => true}
            onAskDiffReference={(ref) => setNote(`Adds ${ref} to the composer`)}
            onOpenFilePreview={(relPath) => setNote(`Opens ${relPath} in the preview pane`)}
            onOpenHistory={() => setNote('Opens the History tab')}
          />
        </div>,
        props.height,
      )}
      <Show when={note()}>
        <span class="text-caption text-fg-muted">{note()}</span>
      </Show>
    </div>
  );
}

function WalkthroughDemo(): JSX.Element {
  const session = useKitGitSession();
  const [note, setNote] = createSignal('');
  const files = (): readonly GitDiffFile[] => {
    const details = session.diffFileDetails();
    return session
      .diffFiles()
      .map((f) => (Object.hasOwn(details, f.newPath) ? (details[f.newPath] ?? f) : f));
  };
  return (
    <div class="flex flex-col gap-2">
      {frame(
        <div class="flex-1 min-w-0 flex flex-col">
          <DiffWalkthroughPane
            title="Turn 4 Changes"
            checkpointTurnId="turn-4"
            files={files()}
            loadedFiles={session.diffFileDetails()}
            failedFiles={session.failedDiffFiles?.()}
            onVisibleFile={(file) => {
              if (!Object.hasOwn(session.diffFileDetails(), file.newPath)) {
                void session.loadFileDiff(file.newPath, file.oldPath);
              }
            }}
            onRevertHunk={async (filePath, patch) => {
              await session.applyHunk('revert_hunk', filePath, patch);
              setNote(`Reverted a hunk in ${filePath}`);
            }}
            onAskFix={(ref) => setNote(`Adds ${ref} to the composer`)}
            onRevertSymbol={({ symbolName }) => {
              setNote(`Reverts ${symbolName} to its pre-turn state`);
            }}
            onSendReviewComments={(comments) =>
              setNote(
                `Sends ${comments.length} review comment${comments.length === 1 ? '' : 's'} to the agent`,
              )
            }
          />
        </div>,
      )}
      <Show when={note()}>
        <div class="flex items-center gap-2">
          <span class="text-caption text-fg-muted">{note()}</span>
          <Button size="xs" variant="ghost" onClick={() => setNote('')}>
            Clear
          </Button>
        </div>
      </Show>
    </div>
  );
}

export const gitChangesDocs: readonly ComponentDocEntry[] = [
  {
    id: 'git-changes-pane',
    name: 'GitWorkspace (Changes)',
    section: 'layout',
    status: 'canonical',
    summary:
      "The Git changes pane: the worktree's unstaged and staged files, each opening to its hunks, with stage, revert, ask-to-fix and preview actions, a commit box with commit, commit and push, and commit and sync, and the branch and sync menus in its header. The sample repository has a modified file with two hunks, a new staged file, a docs change and a binary picture; staging, reverting and committing all work.",
    importStatement: "import { GitWorkspace } from '../pages/GitWorkspace';",
    sourcePath: 'packages/ui/src/pages/GitWorkspace.tsx',
    props: [
      {
        name: 'session',
        type: 'WorkspaceSession',
        description:
          'Supplies git status, the diff of each file (loaded when it opens), hunk staging, commits, branches and sync.',
      },
      {
        name: 'section',
        type: "'changes' | 'history'",
        defaultValue: "'changes'",
        description: 'Changes is this pane; history shows the commit graph of the same worktree.',
      },
      {
        name: 'confirmRevertFile',
        type: '(path: string) => Promise<boolean>',
        description: 'Asked before a whole file is reverted. Without it the revert runs at once.',
      },
      {
        name: 'onAskDiffReference',
        type: '(reference: string, commentId?: string) => void',
        description: 'Ask to fix and line comments hand a diff reference to the composer.',
      },
      {
        name: 'onOpenFilePreview / onOpenHistory / onOpenChanges',
        type: 'handlers',
        description: 'Open the file preview pane, the History tab, or this pane from History.',
      },
    ],
    guidelines: {
      doUse: [
        'Give it a parent with a fixed height: the file list scrolls inside and the commit box stays at the bottom.',
        'Pass confirmRevertFile, so a whole-file revert asks first: it cannot be undone.',
      ],
      avoid: [
        'Do not load every file diff up front: the pane asks for summaries first and loads hunks as files open.',
      ],
    },
    playground: () => <ChangesPaneDemo />,
    keywords: ['git', 'changes', 'stage', 'unstage', 'commit', 'diff', 'hunk', 'revert', 'sync'],
  },
  {
    id: 'diff-walkthrough-pane',
    name: 'DiffWalkthroughPane',
    section: 'layout',
    status: 'canonical',
    summary:
      'The Diff Walkthrough: every changed file in one scrolling column as a card that folds from its header (all open at first), rendered unified or split. Each hunk has its own bar (the full @@ header with quiet Revert and Ask & Fix) right above its lines, code uses the app code colors so it follows light and dark, changed words are marked inside changed lines, and a + in the gutter opens a review note that sits under its line. Notes can be sent to the agent together as review comments. Files load their hunks as they scroll into view. The sample shows the unstaged changes of the same repository as the Changes pane.',
    importStatement: "import { DiffWalkthroughPane } from '../features/diff/DiffWalkthroughPane';",
    sourcePath: 'packages/ui/src/features/diff/DiffWalkthroughPane.tsx',
    props: [
      {
        name: 'files',
        type: 'readonly GitDiffFile[]',
        description: 'The files to walk through, in order.',
      },
      {
        name: 'title',
        type: 'string',
        description:
          'Header title, such as the turn the changes came from. Defaults to Diff Walkthrough.',
      },
      {
        name: 'loadedFiles / failedFiles',
        type: 'Record<string, GitDiffFile> / Record<string, boolean>',
        description: 'Hunks loaded so far by path, and files whose diff failed to load.',
      },
      {
        name: 'onVisibleFile',
        type: '(file: GitDiffFile) => void',
        description: 'Called as a file scrolls into view, so the caller can load its hunks.',
      },
      {
        name: 'onRevertHunk',
        type: '(filePath: string, patch: string) => void | Promise<void>',
        description: 'Reverts one hunk in the worktree.',
      },
      {
        name: 'onAskFix',
        type: '(reference: string) => void',
        description: 'Hands a diff reference for the hunk to the composer.',
      },
      {
        name: 'onSendReviewComments',
        type: '(comments: readonly DiffLineComment[]) => void',
        description: 'Sends the line comments written on the diff to the agent in one batch.',
      },
      {
        name: 'activeThreadId / checkpointTurnId / onRevertSymbol',
        type: 'string | null / handler',
        description:
          "With a thread checkpoint, a symbol can be reverted to the agent's checkpoint.",
      },
    ],
    guidelines: {
      doUse: [
        'Load hunks from onVisibleFile, as the shell does, so a large change set opens quickly.',
        'Collect line comments and send them together, so the agent gets one review instead of many turns.',
      ],
      avoid: ['Do not use it for staging: staging lives in the Changes pane.'],
    },
    playground: () => <WalkthroughDemo />,
    examples: [
      {
        title: 'No changes',
        description: 'A clean worktree shows the empty state.',
        render: () => frame(<DiffWalkthroughPane files={[]} />, 240),
      },
    ],
    keywords: ['diff', 'walkthrough', 'review', 'comments', 'hunk', 'revert', 'split', 'unified'],
  },
];
