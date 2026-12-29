import { afterEach, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { GitDiffFile } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { createNoopWorkspaceIpc } from '../src/AppShell';
import { FileExplorerPane } from '../src/features/explorer/FileExplorerPane';
import { GenUiCodeSnippet } from '../src/features/genui/GenUiCodeSnippet';
import {
  getActiveSyntaxTheme,
  resetActiveSyntaxThemeForTests,
  setActiveSyntaxThemeFromResolved,
} from '../src/lib/syntax-theme';
import { createWorkspaceSession, type WorkspaceSession } from '../src/lib/workspace-session';
import { GitWorkspace } from '../src/pages/GitWorkspace';
import { MarkdownStream } from '../src/primitives/markdown';
import { type PaneColumnState, PaneContainer } from '../src/primitives/split-pane/PaneContainer';
import { resetShikiTokenCacheForTests } from '../src/primitives/worker';
import { tokenizeCodeWithShiki } from '../src/primitives/worker/renderWorker';
import { createPaneRegistry } from '../src/registries/paneRegistry';

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    flush();
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  flush();
  expect(predicate()).toBe(true);
}

function makeImportedNeonTheme() {
  return {
    mode: 'dark' as const,
    underlyingPolarity: 'dark' as const,
    activeTheme: {
      themeId: 'vscode-neon-custom',
      digest: 'deadbeef00112233',
      slotKind: 'dark' as const,
      tokens: {
        '--ura-bg-surface': '#121118',
        '--ura-bg-canvas': '#171620',
        '--ura-fg-primary': '#f4f2ee',
      },
      tokenColors: [
        { scope: 'keyword', settings: { foreground: '#ff22bb', fontStyle: 'bold' } },
        { scope: 'string', settings: { foreground: '#22ee99' } },
      ],
    },
  };
}

async function createTestWorkspaceSession(
  initialPreview: { relPath: string; content: string; isBinary?: boolean; truncated?: boolean },
  diffFiles: readonly GitDiffFile[] = [],
): Promise<WorkspaceSession> {
  const baseIpc = createNoopWorkspaceIpc();
  const session = createWorkspaceSession({
    ...baseIpc,
    async listProjects() {
      return {
        projects: [
          {
            projectId: 'proj-1',
            name: 'demo',
            rootPath: '/repo',
            envKind: 'windows',
            distro: null,
            defaultBranch: 'main',
            createdAt: 100,
            updatedAt: 200,
          },
        ],
        activeProjectId: 'proj-1',
      };
    },
    async readExplorerFile(rootPath, relPath) {
      return {
        rootPath,
        relPath,
        isBinary: initialPreview.isBinary ?? false,
        truncated: initialPreview.truncated ?? false,
        content: initialPreview.content,
      };
    },
    async getGitStatus(repoPath) {
      return {
        repoPath,
        envKind: 'windows',
        branch: 'main',
        headOid: 'a'.repeat(40),
        indexVersion: 'a'.repeat(64),
        worktrees: [],
        aheadBehind: { ahead: 0, behind: 0, upstream: null },
        entries: diffFiles.map((f) => ({
          path: f.newPath,
          indexStatus: ' ',
          worktreeStatus: 'M',
        })),
      };
    },
    async getGitDiff({ repoPath, staged }) {
      return {
        repoPath,
        staged,
        indexVersion: 'a'.repeat(64),
        files: [...diffFiles],
      };
    },
  });
  await session.load();
  await session.openExplorerFile(initialPreview.relPath);
  if (diffFiles.length > 0) {
    await session.refreshGit();
  }
  return session;
}

afterEach(() => {
  resetShikiTokenCacheForTests();
  resetActiveSyntaxThemeForTests();
});

describe('Theme-reactive Shiki syntax highlighting across previews, markdown, snippets & diffs', () => {
  test('MarkdownStream emits structured Shiki tokens (not plain <pre><code>) and updates reactively on theme switch', async () => {
    const md = '```TS\nconst msg = "hello";\n```';
    const view = render(() => <MarkdownStream content={md} isStreaming={false} />);

    await waitFor(
      () => view.container.querySelectorAll('.ura-shiki-tok[data-token-color]').length > 0,
    );

    const lightColors = Array.from(
      view.container.querySelectorAll<HTMLElement>('.ura-shiki-tok[data-token-color]'),
    ).map((el) => el.getAttribute('data-token-color')?.toLowerCase());
    expect(lightColors.length).toBeGreaterThan(0);

    // Switch to imported VS Code JSONC theme with custom tokenColors.
    setActiveSyntaxThemeFromResolved(makeImportedNeonTheme());

    await waitFor(() => {
      const colors = Array.from(
        view.container.querySelectorAll<HTMLElement>('.ura-shiki-tok[data-token-color]'),
      ).map((el) => el.getAttribute('data-token-color')?.toLowerCase());
      return colors.includes('#22ee99');
    });

    const block = view.container.querySelector('.ura-code-block');
    expect(block?.getAttribute('data-syntax-theme')).toContain('usagii-custom-vscode-neon-custom');
  });

  test('the highlighter loads grammars itself inside a worker', async () => {
    const scope = globalThis as { WorkerGlobalScope?: unknown };
    const before = scope.WorkerGlobalScope;
    // What `@pierre/diffs` checks to tell that it runs in a worker.
    class Scope {
      static [Symbol.hasInstance](): boolean {
        return true;
      }
    }
    scope.WorkerGlobalScope = Scope;
    try {
      // A language no other test loads, so its grammar has to be resolved here.
      const lines = await tokenizeCodeWithShiki('SELECT 1 FROM t;', 'sql', getActiveSyntaxTheme());
      expect(lines[0]?.some((token) => token.color !== undefined)).toBe(true);
    } finally {
      if (before === undefined) delete scope.WorkerGlobalScope;
      else scope.WorkerGlobalScope = before;
    }
  });

  test('GenUiCodeSnippet emits structured Shiki tokens and updates reactively on theme switch', async () => {
    const view = render(() => (
      <GenUiCodeSnippet
        filename="src/example.ts"
        language="tsx"
        code={'const label = "usagii";\nexport default label;'}
      />
    ));

    await waitFor(
      () => view.container.querySelectorAll('.ura-shiki-tok[data-token-color]').length > 0,
    );

    setActiveSyntaxThemeFromResolved(makeImportedNeonTheme());

    await waitFor(() => {
      const colors = Array.from(
        view.container.querySelectorAll<HTMLElement>('.ura-shiki-tok[data-token-color]'),
      ).map((el) => el.getAttribute('data-token-color')?.toLowerCase());
      return colors.includes('#22ee99');
    });
  });

  test('FileExplorerPane renders standalone source files via PierreFileView and toggles .md Preview/Raw', async () => {
    const mdSession = await createTestWorkspaceSession({
      relPath: 'docs/README.md',
      content: '# Hello Docs\n\n```rs\nlet msg = "rust";\n```',
    });

    const view = render(() => <FileExplorerPane mode="preview" session={mdSession} />);

    // Default for .md is Preview (MarkdownStream with colored Shiki tokens).
    expect(view.container.querySelector('[data-explorer-markdown-preview="true"]')).not.toBeNull();
    expect(view.container.querySelector('h1')?.textContent).toBe('Hello Docs');
    await waitFor(
      () => view.container.querySelectorAll('.ura-shiki-tok[data-token-color]').length > 0,
    );

    // Toggle to Raw mode via SegmentedControl -> renders PierreFileView.
    const rawBtn = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Raw',
    );
    expect(rawBtn).toBeDefined();
    if (rawBtn) fireEvent.click(rawBtn);

    expect(view.container.querySelector('[data-explorer-markdown-preview="true"]')).toBeNull();
    const pierre = view.container.querySelector('.ura-pierre-file-view');
    expect(pierre).not.toBeNull();
    expect(pierre?.getAttribute('data-syntax-lang')).toBe('markdown');
    expect(pierre?.getAttribute('data-syntax-theme')).toBe('vitesse-light');

    // Switching active theme updates PierreFileView attributes reactively.
    setActiveSyntaxThemeFromResolved(makeImportedNeonTheme());
    await waitFor(() =>
      Boolean(
        view.container
          .querySelector('.ura-pierre-file-view')
          ?.getAttribute('data-syntax-theme')
          ?.includes('usagii-custom-vscode-neon-custom'),
      ),
    );
  });

  test('GitWorkspace diffs and inactive keep-alive PaneContainer tabs update reactively on theme switch', async () => {
    const sampleDiff: GitDiffFile = {
      oldPath: 'src/app.ts',
      newPath: 'src/app.ts',
      status: 'modified',
      addedCount: 1,
      removedCount: 0,
      isBinary: false,
      hunks: [
        {
          hunkId: 'hunk-1',
          header: '@@ -1,1 +1,2 @@',
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 2,
          patch: '@@ -1,1 +1,2 @@\n const a = 1;\n+const b = "added";\n',
          lines: [
            { kind: 'context', oldLine: 1, newLine: 1, text: 'const a = 1;' },
            { kind: 'add', oldLine: null, newLine: 2, text: 'const b = "added";' },
          ],
        },
      ],
    };

    const session = await createTestWorkspaceSession(
      { relPath: 'src/app.ts', content: 'const b = "added";' },
      [sampleDiff],
    );

    const registry = createPaneRegistry([
      {
        kind: 'git',
        label: 'Git',
        allowMultiple: false,
        component: () => <GitWorkspace session={session} />,
      },
      {
        kind: 'file-explorer',
        label: 'Preview',
        allowMultiple: false,
        component: () => <FileExplorerPane mode="preview" session={session} />,
      },
    ]);

    const [activeTabId, setActiveTabId] = createSignal<string>('tab-git');
    const pane = (): PaneColumnState => ({
      id: 'right-1',
      activeTabId: activeTabId(),
      tabs: [
        { id: 'tab-git', kind: 'git', keepAlive: true },
        { id: 'tab-preview', kind: 'file-explorer', keepAlive: true },
      ],
    });

    const view = render(() => (
      <PaneContainer
        pane={pane()}
        registry={registry}
        onSelectTab={(_, id) => setActiveTabId(id)}
        onCloseTab={() => undefined}
        onSpawnTab={() => undefined}
      />
    ));

    // Expand the collapsed diff card for src/app.ts.
    const toggleDiffBtn = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((btn) => (btn.getAttribute('aria-label') ?? '').includes('src/app.ts'));
    expect(toggleDiffBtn).toBeDefined();
    if (toggleDiffBtn) fireEvent.click(toggleDiffBtn);

    // Mount both tabs so tab-git becomes an inactive keep-alive tab when we switch to tab-preview.
    await waitFor(
      () =>
        view.container.querySelectorAll('.ura-git-hunk-block .ura-shiki-tok[data-token-color]')
          .length > 0,
    );
    setActiveTabId('tab-preview');
    flush();

    // Switch theme while tab-git is hidden in keep-alive!
    setActiveSyntaxThemeFromResolved(makeImportedNeonTheme());

    // Reveal tab-git and confirm its tokens updated to the imported VS Code JSONC theme.
    setActiveTabId('tab-git');
    flush();

    await waitFor(() => {
      const hunk = view.container.querySelector('.ura-git-hunk-block');
      const colors = Array.from(
        view.container.querySelectorAll<HTMLElement>(
          '.ura-git-hunk-block .ura-shiki-tok[data-token-color]',
        ),
      ).map((el) => el.getAttribute('data-token-color')?.toLowerCase());
      return (
        Boolean(hunk?.getAttribute('data-syntax-theme')?.includes('vscode-neon-custom')) &&
        colors.includes('#22ee99')
      );
    });
  });
});
