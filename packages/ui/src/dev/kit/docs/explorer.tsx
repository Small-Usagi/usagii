import type { JSX } from '@solidjs/web';
import type { ExplorerEntry, ExternalAppEntry, ExternalAppId } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { ExplorerHeaderActions } from '../../../features/explorer/ExplorerHeaderActions';
import { FileExplorerPane } from '../../../features/explorer/FileExplorerPane';
import { createSyncedSignal } from '../../../lib/sync-signal';
import type { ExplorerPreviewFile, WorkspaceSession } from '../../../lib/workspace-session';
import { SegmentedControl, Switch } from '../../../primitives';
import { type ComponentDocEntry, type KitFrameHeight, kitFrameHeightClass } from '../types';

/** A made-up worktree for the kit: folders map to their entries, files to their text. */
const KIT_ROOT = 'C:/Users/you/projects/usagii';

const FIXTURE_COUNT = 72;

const KIT_FILES: Readonly<Record<string, string>> = {
  'README.md': [
    '# usagii',
    '',
    'A desktop workspace for coding agents.',
    '',
    '## Getting started',
    '',
    '```sh',
    'bun install',
    'bun run dev',
    '```',
  ].join('\n'),
  'package.json': JSON.stringify(
    {
      name: 'usagii',
      private: true,
      workspaces: ['packages/*'],
      scripts: { dev: 'bun run --filter ui dev', verify: 'bun run verify:ci' },
    },
    null,
    2,
  ),
  'tsconfig.json': JSON.stringify(
    { compilerOptions: { strict: true, jsx: 'preserve', jsxImportSource: 'solid-js' } },
    null,
    2,
  ),
  '.gitignore': ['node_modules', 'dist', '.env'].join('\n'),
  'src/app.tsx': [
    "import { Composer } from './components/Composer';",
    "import { createSession } from './lib/session';",
    '',
    'export function App() {',
    '  const session = createSession();',
    '  return <Composer session={session} />;',
    '}',
  ].join('\n'),
  'src/index.ts': ["export { App } from './app';", "export * from './lib/session';"].join('\n'),
  'src/components/Composer.tsx': [
    "import type { Session } from '../lib/session';",
    '',
    'export function Composer(props: { session: Session }) {',
    '  return <textarea placeholder="Ask anything" />;',
    '}',
  ].join('\n'),
  'src/components/Button.tsx': [
    'export function Button(props: { label: string; onClick: () => void }) {',
    '  return <button onClick={props.onClick}>{props.label}</button>;',
    '}',
  ].join('\n'),
  'src/lib/session.ts': [
    'export interface Session {',
    '  readonly id: string;',
    '}',
    '',
    'export function createSession(): Session {',
    '  return { id: crypto.randomUUID() };',
    '}',
  ].join('\n'),
  // Long enough to show "Load more lines" (the pane shows 400 at a time).
  'src/lib/generated-models.ts': Array.from(
    { length: 1000 },
    (_, index) =>
      `export const MODEL_${String(index + 1).padStart(4, '0')} = 'model-${index + 1}';`,
  ).join('\n'),
  'docs/guide.md': ['# Guide', '', 'How the workspace panes fit together.'].join('\n'),
  ...Object.fromEntries(
    Array.from({ length: FIXTURE_COUNT }, (_, index) => {
      const name = `case-${String(index + 1).padStart(2, '0')}.json`;
      return [`fixtures/${name}`, JSON.stringify({ case: index + 1, ok: true }, null, 2)];
    }),
  ),
};

/** Files whose preview the engine would not show as text. */
const BINARY_FILES: Readonly<Record<string, number>> = { 'docs/logo.png': 48_213 };

const KIT_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  '': ['docs', 'fixtures', 'src', '.gitignore', 'package.json', 'README.md', 'tsconfig.json'],
  src: ['components', 'lib', 'app.tsx', 'index.ts'],
  'src/components': ['Button.tsx', 'Composer.tsx'],
  'src/lib': ['generated-models.ts', 'session.ts'],
  docs: ['guide.md', 'logo.png'],
  fixtures: Array.from(
    { length: FIXTURE_COUNT },
    (_, index) => `case-${String(index + 1).padStart(2, '0')}.json`,
  ),
};

/** Two edits, one new file: the pane marks them M and A. */
const KIT_GIT_ENTRIES = [
  { path: 'src/app.tsx', indexStatus: ' ', worktreeStatus: 'M' },
  { path: 'README.md', indexStatus: 'M', worktreeStatus: ' ' },
  { path: 'docs/guide.md', indexStatus: '?', worktreeStatus: '?' },
] as const;

const KIT_APPS: readonly ExternalAppEntry[] = [
  { id: 'vscode', label: 'Visual Studio Code', category: 'ide' },
  { id: 'cursor', label: 'Cursor', category: 'ide' },
  { id: 'file-explorer', label: 'File Explorer', category: 'explorer' },
  { id: 'windows-terminal', label: 'Windows Terminal', category: 'terminal' },
];

const joinRel = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

function entriesOf(dir: string): readonly ExplorerEntry[] {
  return (KIT_FOLDERS[dir] ?? []).map((name) => {
    const relPath = joinRel(dir, name);
    const isDir = relPath in KIT_FOLDERS;
    const sizeBytes = isDir
      ? 0
      : (BINARY_FILES[relPath] ?? new TextEncoder().encode(KIT_FILES[relPath] ?? '').length);
    return { name, relPath, isDir, sizeBytes };
  });
}

function previewOf(relPath: string): ExplorerPreviewFile {
  if (relPath in BINARY_FILES) return { relPath, isBinary: true, truncated: false, content: '' };
  return { relPath, isBinary: false, truncated: false, content: KIT_FILES[relPath] ?? '' };
}

/**
 * Only the parts of a workspace session the explorer reads, backed by the folders above. Opening a
 * folder or file updates the session the way the engine's replies would; launching an app does nothing.
 */
function createKitExplorerSession(options: {
  readonly hasProject: () => boolean;
  readonly startFile?: string;
}): WorkspaceSession {
  const [relPath, setRelPath] = createSyncedSignal(
    options.startFile?.includes('/')
      ? options.startFile.slice(0, options.startFile.lastIndexOf('/'))
      : '',
  );
  const [preview, setPreview] = createSyncedSignal<ExplorerPreviewFile | null>(
    options.startFile ? previewOf(options.startFile) : null,
  );
  const [defaultApp, setDefaultApp] = createSyncedSignal<ExternalAppId | null>('vscode');
  const session = {
    activeWorktreePath: () => (options.hasProject() ? KIT_ROOT : null),
    explorerRelPath: relPath,
    explorerEntries: () => entriesOf(relPath()),
    previewFile: preview,
    gitStatus: () => ({ branch: 'feat/composer-redesign', entries: KIT_GIT_ENTRIES }),
    externalApps: () => KIT_APPS,
    defaultExternalAppId: defaultApp,
    loadExternalApps: async () => {},
    openExternal: async (_relPath?: string, appId?: ExternalAppId) => {
      if (appId && appId !== 'file-explorer') setDefaultApp(appId);
      return true;
    },
    openExplorerDir: async (dir: string) => {
      setRelPath(dir);
    },
    // A short wait, as the engine takes a moment, so the tree's loading row shows.
    listExplorerDir: (dir: string) =>
      new Promise<readonly ExplorerEntry[] | null>((resolve) => {
        window.setTimeout(() => resolve(entriesOf(dir)), 120);
      }),
    openExplorerFile: async (file: string) => {
      setPreview(previewOf(file));
      return true;
    },
    history: { openBlame: async () => {} },
  };
  return session as unknown as WorkspaceSession;
}

type ExplorerLayout = 'split' | 'combined' | 'sidebar' | 'preview';

const LAYOUTS: readonly { value: ExplorerLayout; label: string }[] = [
  { value: 'split', label: 'Sidebar + preview' },
  { value: 'combined', label: 'Combined' },
  { value: 'sidebar', label: 'Sidebar' },
  { value: 'preview', label: 'Preview' },
];

/** A bordered box of fixed height, since the pane fills its parent the way it does in a dock. */
const frame = (body: JSX.Element, height: KitFrameHeight = 520, fitWidth = false): JSX.Element => (
  <div
    class={`${kitFrameHeightClass(height)}${fitWidth ? ' w-fit' : ''} flex rounded-panel border border-solid border-border-subtle bg-bg-canvas overflow-hidden`}
  >
    {body}
  </div>
);

function ExplorerDemo(): JSX.Element {
  const [layout, setLayout] = createSignal<ExplorerLayout>('split');
  const [hasProject, setHasProject] = createSignal(true);
  const session = createKitExplorerSession({ hasProject, startFile: 'src/app.tsx' });
  // Mirrors the real drawer: the title and ExplorerHeaderActions live above the sidebar pane.
  const sidebar = () => (
    <div class="w-sidebar shrink-0 flex flex-col ura-divider-r bg-bg-surface">
      <div class="h-control-height px-3 flex items-center justify-between gap-2 shrink-0">
        <span class="ura-sidebar-title leading-none truncate">Explorer</span>
        <div class="flex items-center gap-1 shrink-0">
          <ExplorerHeaderActions session={session} />
        </div>
      </div>
      <FileExplorerPane session={session} mode="sidebar" />
    </div>
  );
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-4">
        <SegmentedControl
          ariaLabel="Explorer layout"
          compact
          value={layout()}
          onChange={setLayout}
          options={LAYOUTS}
        />
        <Switch label="Project open" checked={hasProject()} onChange={setHasProject} />
      </div>
      <Show
        when={layout() === 'split'}
        fallback={frame(
          layout() === 'sidebar' ? (
            sidebar()
          ) : (
            <FileExplorerPane
              session={session}
              mode={layout() as Exclude<ExplorerLayout, 'split' | 'sidebar'>}
            />
          ),
        )}
      >
        {frame(
          <>
            {sidebar()}
            <div class="flex-1 min-w-0 flex flex-col">
              <FileExplorerPane session={session} mode="preview" />
            </div>
          </>,
        )}
      </Show>
    </div>
  );
}

export const explorerDocs: readonly ComponentDocEntry[] = [
  {
    id: 'file-explorer-pane',
    name: 'FileExplorerPane',
    section: 'workspace',
    status: 'canonical',
    summary:
      "The worktree's file browser. In the app the sidebar mode sits in the left drawer and the preview mode in the right split, both reading one workspace session; combined puts the tree and the preview in one column. Folders open in place with indent guides; changed files take their git colour and their folders get a dot. The sample tree has a 72-file folder, a 1,000-line file and a binary picture.",
    importStatement: "import { FileExplorerPane } from '../features/explorer/FileExplorerPane';",
    sourcePath: 'packages/ui/src/features/explorer/FileExplorerPane.tsx',
    props: [
      {
        name: 'session',
        type: 'WorkspaceSession',
        description:
          'Supplies the folders, the previewed file, git status and the detected desktop apps. With listExplorerDir the pane shows a folder tree; without it, one folder at a time.',
      },
      {
        name: 'mode',
        type: "'combined' | 'sidebar' | 'preview'",
        defaultValue: "'combined'",
        description:
          'Sidebar shows the tree only, preview shows the selected file (or the tree until one is picked), combined shows both.',
      },
      {
        name: 'onSelectFile',
        type: '(relPath: string) => void',
        description: 'Called when a file is clicked, so the shell can open the preview pane.',
      },
      {
        name: 'onOpenGit',
        type: '() => void',
        description: 'Optional. Shows a Git button beside the search outside sidebar mode.',
      },
      {
        name: 'onOpenHistory',
        type: '(relPath: string) => void',
        description: "Called by the preview's Blame button after it loads the file's blame.",
      },
    ],
    guidelines: {
      doUse: [
        'Give it a parent with a fixed height: it fills the space and scrolls inside.',
        'Share one session between the sidebar and the preview so a click in the tree opens the file.',
      ],
      avoid: [
        'Do not load a whole repository into it: folders load when opened, 50 entries and 400 lines at a time on purpose.',
      ],
    },
    playground: () => <ExplorerDemo />,
    examples: [
      {
        title: 'Sidebar in a narrow drawer',
        description: 'The left drawer at its usual width. Open docs to see a new file in green.',
        render: () => {
          const session = createKitExplorerSession({ hasProject: () => true });
          return frame(
            <div class="w-sidebar flex flex-col bg-bg-surface">
              <FileExplorerPane session={session} mode="sidebar" />
            </div>,
            360,
            true,
          );
        },
      },
      {
        title: 'Binary file',
        description: 'The preview says the file cannot be shown instead of printing its bytes.',
        render: () => {
          const session = createKitExplorerSession({
            hasProject: () => true,
            startFile: 'docs/logo.png',
          });
          return frame(<FileExplorerPane session={session} mode="preview" />, 200);
        },
      },
      {
        title: 'No project open',
        render: () =>
          frame(
            <FileExplorerPane
              session={createKitExplorerSession({ hasProject: () => false })}
              mode="combined"
            />,
            240,
          ),
      },
    ],
    keywords: ['explorer', 'files', 'tree', 'preview', 'worktree', 'workspace'],
  },
];
