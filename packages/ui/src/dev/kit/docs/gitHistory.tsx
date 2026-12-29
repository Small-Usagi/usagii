import type { JSX } from '@solidjs/web';
import type { GitCommitEntry } from '@usagii/shared';
import { createSignal, For, onCleanup } from 'solid-js';
import { GitHistoryPane } from '../../../features/git-history';
import type { PayloadOf } from '../../../lib/engine-ipc';
import { createNoopWorkspaceIpc } from '../../../lib/noop-ipc';
import { createWorkspaceSession } from '../../../lib/workspace-session';
import { BlameRow } from '../../../primitives/code/BlameRow';
import { StepScrubber } from '../../../primitives/controls/StepScrubber';
import { CommitRow } from '../../../primitives/display/CommitRow';
import { layoutCommitLanes } from '../../../primitives/display/commit-lanes';
import { type ComponentDocEntry, kitFrameHeightClass } from '../types';

const REPO = 'C:/kit/usagii';
const FILE = 'packages/ui/src/lib/greeting.ts';
const oid = (digit: string): string => digit.repeat(40);

const COMMITS: readonly GitCommitEntry[] = [
  ['5', 'Usagi', 'Merge pull request #12 from usagii/feat/greeting', ['4', '3'], ['dev']],
  ['4', 'Usagi', 'docs: explain the greeting', ['2'], []],
  ['3', 'Mochi', 'feat(ui): greet people by name', ['2'], ['feat/greeting']],
  ['2', 'Mochi', 'fix(ui): trim the name first', ['1'], []],
  ['1', 'Usagi', 'feat(ui): add a greeting', [], ['v0.1.0']],
].map(([id, author, subject, parents, refs], i) => ({
  oid: oid(id as string),
  shortOid: (id as string).repeat(8),
  author: author as string,
  subject: subject as string,
  parents: (parents as string[]).map(oid),
  refs: refs as string[],
  dateIso: new Date(Date.UTC(2026, 11, 20 - i * 3)).toISOString(),
}));

const LINES = [
  'export function greeting(name: string): string {',
  '  const who = name.trim();',
  "  if (!who) return 'Hello';",
  '  return `Hello, ${who}`;',
  '}',
] as const;

function HistoryPaneDemo(): JSX.Element {
  const projects = {
    projects: [
      { projectId: 'kit', name: 'usagii', rootPath: REPO, defaultBranch: 'dev', distro: null },
    ],
    activeProjectId: 'kit',
  } as unknown as PayloadOf<'project.list.result'>;
  const session = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    importProject: async () => projects,
    listProjects: async () => projects,
    getGitStatus: async (repoPath) => ({
      repoPath,
      envKind: 'windows',
      branch: 'dev',
      headOid: oid('5'),
      indexVersion: 'kit',
      entries: [],
      worktrees: [],
    }),
    getGitLog: async ({ repoPath, filePath }) => ({
      repoPath,
      commits: COMMITS.filter((commit) => !filePath || commit.parents?.length !== 2),
      hasMore: false,
    }),
    getGitBlame: async ({ repoPath, filePath }) => ({
      repoPath,
      filePath,
      commits: [COMMITS[4], COMMITS[3], COMMITS[2]].flatMap((commit) =>
        commit
          ? [
              {
                oid: commit.oid,
                author: commit.author,
                dateIso: commit.dateIso,
                summary: commit.subject,
              },
            ]
          : [],
      ),
      spans: [
        { commit: 0, lines: 1 },
        { commit: 1, lines: 1 },
        { commit: 2, lines: 2 },
        { commit: 0, lines: 1 },
      ],
      lines: [...LINES],
      truncated: false,
    }),
    getGitCommit: async ({ repoPath, oid: id }) => ({
      repoPath,
      oid: id,
      body: 'The sample commit body, shown in full when it is short.',
      files: [
        {
          oldPath: FILE,
          newPath: FILE,
          status: 'modified',
          isBinary: false,
          addedCount: 2,
          removedCount: 1,
          hunks: [],
        },
      ],
      fileCount: 1,
      addedCount: 2,
      removedCount: 1,
      truncated: false,
    }),
  });
  queueMicrotask(() => void session.importProject(REPO));
  onCleanup(() => session.dispose());
  return (
    <div
      class={`${kitFrameHeightClass(520)} flex rounded-panel border border-solid border-border-subtle bg-bg-canvas overflow-hidden`}
    >
      <GitHistoryPane session={session} searchFiles={async () => [FILE]} />
    </div>
  );
}

function CommitRowsDemo(): JSX.Element {
  const [open, setOpen] = createSignal<string | null>(null);
  const layout = layoutCommitLanes(COMMITS.map((c) => ({ id: c.oid, parents: c.parents })));
  return (
    <div>
      <For each={COMMITS}>
        {(commit, index) => (
          <CommitRow
            kind={(commit.parents?.length ?? 0) > 1 ? 'merge' : 'commit'}
            lanes={layout.rows[index()]}
            title={commit.subject}
            meta={commit.author}
            tag={commit.refs?.[0]}
            tabindex={0}
            expandable
            open={open() === commit.oid}
            onSelect={() => setOpen((id) => (id === commit.oid ? null : commit.oid))}
          >
            <p class="text-caption text-fg-secondary">Details appear under the commit.</p>
          </CommitRow>
        )}
      </For>
    </div>
  );
}

function StepScrubberDemo(): JSX.Element {
  const [step, setStep] = createSignal(7);
  return (
    <div class="flex flex-col gap-2">
      <StepScrubber
        count={12}
        index={step()}
        ariaLabel="Version"
        valueText={`Version ${step() + 1} of 12`}
        previousLabel="Older"
        nextLabel="Newer"
        onChange={(index) => setStep(index)}
      />
      <span class="text-caption text-fg-muted">{`Version ${step() + 1} of 12`}</span>
    </div>
  );
}

export const gitHistoryDocs: readonly ComponentDocEntry[] = [
  {
    id: 'git-history-pane',
    name: 'GitHistoryPane',
    section: 'workspace',
    status: 'canonical',
    summary:
      'History and blame of a worktree in one pane. History lists commits that open in place onto their message and files; Blame shows who last changed each run of lines, with a slider through the versions of the file. Both views share one file filter.',
    importStatement: "import { GitHistoryPane } from '../features/git-history';",
    sourcePath: 'packages/ui/src/features/git-history/GitHistoryPane.tsx',
    props: [
      {
        name: 'session',
        type: 'WorkspaceSession',
        description: 'Supplies git status and session.history, which pages and caches everything.',
      },
      {
        name: 'searchFiles',
        type: '(query: string) => Promise<readonly string[]>',
        description: 'Finds files for the file filter.',
      },
      {
        name: 'onOpenChanges',
        type: '() => void',
        description: 'Runs when the uncommitted files row is chosen.',
      },
    ],
    guidelines: {
      doUse: ['Give it a parent with a fixed height: both lists scroll inside.'],
      avoid: [
        'Do not read the log or blame outside session.history: it shares and caches requests.',
      ],
    },
    playground: () => <HistoryPaneDemo />,
    keywords: ['git', 'history', 'blame', 'log', 'commit', 'version', 'author'],
  },
  {
    id: 'commit-row',
    name: 'CommitRow',
    section: 'workspace',
    status: 'canonical',
    summary:
      'One commit of a long list, drawing its own piece of the branch graph, so any slice of the list can be mounted. Opens in place onto its children.',
    importStatement: "import { CommitRow } from '../primitives/display/CommitRow';",
    sourcePath: 'packages/ui/src/primitives/display/CommitRow.tsx',
    props: [
      {
        name: 'kind',
        type: "'commit' | 'line' | 'merge' | 'work'",
        description:
          'Merges and the working tree take a shorter, quieter row; line is a commit on one line.',
      },
      {
        name: 'lanes',
        type: 'CommitLaneRow',
        description: 'This row of layoutCommitLanes. Leave it out in a filtered list.',
      },
      {
        name: 'tag',
        type: 'string',
        description: 'A branch or tag, shown as an icon in the lane colour that names it on hover.',
      },
      {
        name: 'dense',
        type: 'boolean',
        description: 'For a narrow card: closer lanes and less padding.',
      },
      {
        name: 'onIntent',
        type: '() => void',
        description: 'The row is about to be opened: the moment to prefetch.',
      },
    ],
    guidelines: {
      doUse: ['Lay out lanes once for the whole list, then pass each row its own entry.'],
      avoid: ['Do not use it in chat blocks; CommitGraph has their header and diff counts.'],
    },
    playground: () => <CommitRowsDemo />,
    keywords: ['git', 'commit', 'history', 'graph', 'lanes'],
  },
  {
    id: 'step-scrubber',
    name: 'StepScrubber',
    section: 'forms',
    status: 'canonical',
    summary:
      'A slider over discrete steps that can be dragged, thrown and caught again, with a button at each end and arrow keys.',
    importStatement: "import { StepScrubber } from '../primitives/controls/StepScrubber';",
    sourcePath: 'packages/ui/src/primitives/controls/StepScrubber.tsx',
    props: [
      { name: 'count', type: 'number', description: 'Number of steps; the last is at the right.' },
      { name: 'index', type: 'number', description: 'The current step.' },
      {
        name: 'onChange',
        type: '(index: number, settled: boolean) => void',
        description: 'Runs for each step passed; settled is false while a drag goes on.',
      },
    ],
    guidelines: {
      doUse: ['Put off expensive work until settled is true or the handle rests.'],
      avoid: ['Do not use it for a value such as volume; DetentSlider is for those.'],
    },
    playground: () => <StepScrubberDemo />,
    keywords: ['slider', 'timeline', 'version', 'scrub', 'drag'],
  },
  {
    id: 'blame-row',
    name: 'BlameRow',
    section: 'workspace',
    status: 'canonical',
    summary:
      'One line of code behind a gutter that names who last changed it. The author shows on the first line of each run.',
    importStatement: "import { BlameRow } from '../primitives/code/BlameRow';",
    sourcePath: 'packages/ui/src/primitives/code/BlameRow.tsx',
    props: [
      { name: 'owner', type: 'BlameRowOwner', description: 'Set on the first line of a run.' },
      { name: 'recency', type: 'number', description: '0 (oldest) to 100 (newest).' },
      {
        name: 'state',
        type: "'changed' | 'lit' | 'dim'",
        description: 'Changed by the chosen version, or lit and dimmed while an owner is chosen.',
      },
    ],
    guidelines: {
      doUse: ['Listen for hover once on the list and read data-owner.'],
      avoid: ['Do not give rows different heights: lists place them without measuring.'],
    },
    playground: () => (
      <div>
        <For each={LINES}>
          {(text, index) => (
            <BlameRow
              line={index() + 1}
              ownerId={index() < 2 ? 0 : 1}
              recency={index() < 2 ? 20 : 100}
              state={index() < 2 ? undefined : 'changed'}
              tokens={[{ content: text }]}
              owner={
                index() === 0
                  ? { author: 'Usagi', summary: 'Add a greeting', age: '12d', tone: 'violet' }
                  : index() === 2
                    ? { author: 'Mochi', summary: 'Greet by name', age: '6d', tone: 'sky' }
                    : undefined
              }
            />
          )}
        </For>
      </div>
    ),
    keywords: ['git', 'blame', 'code', 'author', 'line'],
  },
];
