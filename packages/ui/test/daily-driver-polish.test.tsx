import './setup-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type ClipboardErrorCandidate,
  type ClipboardSafeReadResult,
  DEFAULT_APPEARANCE_SETTINGS,
  type SessionRecap,
} from '@usagii/shared';
import { createRoot, createSignal, flush } from 'solid-js';
import { AppShell, type AppShellProps } from '../src/AppShell';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { createI18n } from '../src/i18n/catalog';
import { type ChatSession, createChatSession } from '../src/lib/chat-session';
import {
  CLIPBOARD_FOCUS_DEBOUNCE_MS,
  createClipboardErrorWatcher,
} from '../src/lib/clipboard-error-watcher';
import { AppearanceIpcError, type ChatSessionIpc, type PayloadOf } from '../src/lib/engine-ipc';
import { toPlainPrompt } from '../src/lib/ordered-draft';
import { createSessionRecap, RECAP_REFOCUS_MS } from '../src/lib/session-recap';
import { createThreadTitleSettings } from '../src/lib/thread-title-settings';
import { reloadThreadTitleOverrides, THREAD_TITLES_STORAGE_KEY } from '../src/lib/thread-titles';
import { createMemoryLayoutStorage } from '../src/lib/workspace-layout';
import { ChatWorkspace } from '../src/pages/ChatWorkspace';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createStaticMediaPort } from './helpers/appearance-ipc';
import {
  composerText,
  createStatefulChatIpc,
  flush as settle,
} from './helpers/chat-workspace-harness';

const THREAD = '11111111-1111-4111-8111-111111111111';
const HASH = 'a'.repeat(64);

const candidate = (extra: Partial<ClipboardErrorCandidate> = {}): ClipboardErrorCandidate => ({
  hash: HASH,
  kind: 'js_stack',
  errorName: 'TypeError',
  location: 'auth.ts:42',
  files: [
    { path: 'src/auth.ts', line: 42 },
    { path: 'src/session.ts', line: 7 },
    { path: 'src/index.ts', line: 3 },
  ],
  tokenCount: 310,
  maskedSecretCount: 1,
  content: 'TypeError: x is undefined\n{{API_KEY_1}}',
  ...extra,
});

const recapFacts = (extra: Partial<SessionRecap> = {}): SessionRecap => ({
  threadId: THREAD,
  fingerprint: 'b'.repeat(64),
  reason: 'idle',
  lastTurnAt: Date.now() - 2 * 86_400_000,
  lastTurnStatus: 'completed',
  lastActivity: 'Fix the login redirect',
  workingTree: {
    branch: 'feat/login',
    changedFiles: 2,
    samplePaths: ['src/auth.ts', 'src/session.ts'],
    available: true,
  },
  nextStep: 'Add a regression test',
  ...extra,
});

/** A clipboard whose host half counts reads, like `clipboard_read_safe`. */
function fakeClipboard(rootPath: string | null = 'C:/repo') {
  let read: ClipboardSafeReadResult = { changed: true, sequence: 5, text: 'TypeError: boom' };
  let found: ClipboardErrorCandidate | null = candidate();
  const reads: number[] = [];
  const inspected: string[] = [];
  const dismissed: string[] = [];
  const target = document.createElement('div') as unknown as Window;
  const [root, setRoot] = createSignal(rootPath);
  const watcher = createClipboardErrorWatcher({
    target,
    scope: () => ({ rootPath: root() }),
    ipc: {
      async readClipboardSafe(lastSequence) {
        reads.push(lastSequence);
        return lastSequence === read.sequence ? { changed: false, sequence: read.sequence } : read;
      },
      async inspectClipboardError(input) {
        inspected.push(input.text);
        return { candidate: found };
      },
      async dismissClipboardError(hash) {
        dismissed.push(hash);
        return { candidate: null };
      },
    },
  });
  return {
    watcher,
    reads,
    inspected,
    dismissed,
    setRoot,
    copy: (next: ClipboardSafeReadResult, next2: ClipboardErrorCandidate | null = null) => {
      read = next;
      found = next2;
    },
    focus: async () => {
      target.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, CLIPBOARD_FOCUS_DEBOUNCE_MS + 30));
      flush();
    },
    burst: () => target.dispatchEvent(new Event('focus')),
  };
}

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  },
});

let session: ChatSession | undefined;

async function openSession(extra: Partial<ChatSessionIpc> = {}): Promise<ChatSession> {
  const { ipc } = createStatefulChatIpc();
  session = createChatSession({ ...ipc, ...extra });
  await session.load();
  await settle();
  return session;
}

beforeEach(() => {
  localStorage.clear();
  reloadThreadTitleOverrides();
});
afterEach(() => {
  cleanup();
  session?.dispose();
  session = undefined;
});

describe('clipboard error chip', () => {
  test('reads only after focus, once per burst, and skips an unchanged clipboard', async () => {
    const clip = fakeClipboard();
    await new Promise((resolve) => setTimeout(resolve, CLIPBOARD_FOCUS_DEBOUNCE_MS + 30));
    expect(clip.reads).toEqual([]);
    clip.burst();
    clip.burst();
    await clip.focus();
    expect(clip.reads).toEqual([0]);
    expect(clip.watcher.candidate()?.hash).toBe(HASH);
    await clip.focus();
    expect(clip.reads).toEqual([0, 5]);
    expect(clip.inspected).toHaveLength(1);
    expect(clip.watcher.candidate()?.hash).toBe(HASH);
    clip.watcher.dispose();
  });

  test('a private or oversized clipboard is never inspected and clears the chip', async () => {
    const clip = fakeClipboard();
    await clip.focus();
    clip.copy({ changed: true, sequence: 6, skippedPrivate: true });
    await clip.focus();
    expect(clip.watcher.candidate()).toBeNull();
    clip.copy({ changed: true, sequence: 7, tooLarge: true });
    await clip.focus();
    expect(clip.inspected).toHaveLength(1);
    clip.watcher.dispose();
  });

  test('the chip hides while another project is open', async () => {
    const clip = fakeClipboard();
    await clip.focus();
    clip.setRoot('C:/other');
    flush();
    expect(clip.watcher.candidate()).toBeNull();
    clip.watcher.dispose();
  });

  test('Attach puts the masked excerpt into the draft, inside the user turn envelope', async () => {
    const chat = await openSession();
    const clip = fakeClipboard();
    const view = render(() => (
      <ChatWorkspace session={chat} inspectorOpen={false} clipboardError={clip.watcher} />
    ));
    await clip.focus();
    const attach = await view.findByText(
      'Attach error: TypeError in auth.ts:42 (+2 files · 310 tok)',
    );
    expect(chat.currentDraft().parts.some((p) => p.kind === 'mention')).toBe(false);
    fireEvent.click(attach);
    const pill = chat.currentDraft().parts.find((p) => p.kind === 'mention');
    expect(pill).toMatchObject({
      prefix: '@',
      mentionKind: 'errors',
      label: 'TypeError in auth.ts:42',
    });
    const prompt = toPlainPrompt(chat.currentDraft());
    expect(prompt).toContain('<attached_context');
    expect(prompt).toContain('{{API_KEY_1}}');
    expect(view.container.querySelector('[data-clipboard-error-chip]')).toBeNull();
    expect(clip.dismissed).toEqual([]);
    clip.watcher.dispose();
  });

  test('Dismiss leaves the draft alone and remembers the error', async () => {
    const chat = await openSession();
    const clip = fakeClipboard();
    const view = render(() => (
      <ChatWorkspace session={chat} inspectorOpen={false} clipboardError={clip.watcher} />
    ));
    await clip.focus();
    fireEvent.click(await view.findByLabelText('Dismiss error'));
    expect(clip.dismissed).toEqual([HASH]);
    expect(chat.currentDraft().parts.some((p) => p.kind === 'mention')).toBe(false);
    expect(view.container.querySelector('[data-clipboard-error-chip]')).toBeNull();
    clip.watcher.dispose();
  });
});

describe('Where You Left Off', () => {
  test('marks the end of the timeline; Continue fills the composer without sending', async () => {
    const { ipc, counts } = createStatefulChatIpc();
    session = createChatSession(ipc);
    await session.load();
    const chat = session;
    const [recap, setRecap] = createSignal<SessionRecap | null>(null);
    let reviewed = 0;
    let dismissed = 0;
    const view = render(() => (
      <ChatWorkspace
        session={chat}
        inspectorOpen={false}
        onOpenGit={() => (reviewed += 1)}
        recap={{ recap, hide: () => setRecap(null), dismiss: () => (dismissed += 1) }}
      />
    ));
    setRecap(recapFacts());
    flush();
    const marker = view.container.querySelector<HTMLElement>('[data-recap-marker]');
    expect(marker?.closest('[data-timeline-tail]')).not.toBeNull();
    expect(marker?.closest('[data-virtualized-timeline]')).toBeNull();
    expect(marker?.textContent).toContain('2 days ago');
    expect(marker?.textContent).toContain('feat/login, 2 files changed');
    expect(marker?.textContent).toContain('Add a regression test');
    expect(marker?.textContent).not.toContain('Fix the login redirect');
    // Only changed files, with no open step: still something to pick up.
    setRecap(recapFacts({ nextStep: null }));
    flush();
    expect(marker?.hidden).toBe(false);
    expect(marker?.textContent).toContain('feat/login, 2 files changed');
    // Nothing pending and nothing changed: there is nothing to pick up, so no marker.
    setRecap(
      recapFacts({
        nextStep: null,
        workingTree: { branch: null, changedFiles: 0, samplePaths: [], available: false },
      }),
    );
    flush();
    expect(marker?.hidden).toBe(true);
    // The next step alone shows it again.
    setRecap(
      recapFacts({
        workingTree: { ...recapFacts().workingTree, changedFiles: 0, samplePaths: [] },
      }),
    );
    flush();
    expect(marker?.hidden).toBe(false);
    expect(marker?.textContent).not.toContain('files changed');
    setRecap(recapFacts());
    flush();
    fireEvent.click(view.getByText('Review Diff'));
    fireEvent.click(view.getByLabelText('Dismiss'));
    expect([reviewed, dismissed]).toEqual([1, 1]);
    fireEvent.click(view.getByText('Continue'));
    const box = view.container.querySelector<HTMLElement>(
      '[data-draft-text-part], [role="textbox"]',
    );
    expect(toPlainPrompt(chat.currentDraft())).toContain('Add a regression test');
    expect(box ? composerText(box) : '').toContain('Add a regression test');
    expect(counts.sendTurn).toBe(0);
    expect(recap()).toBeNull();
  });

  test('asks on open and after a long absence, and drops answers for a closed session', async () => {
    const target = document.createElement('div') as unknown as Window;
    const asked: string[] = [];
    const dismissals: string[] = [];
    const waiting: Array<() => void> = [];
    let clock = 0;
    let hold = false;
    const [threadId, setThreadId] = createSignal<string | null>(THREAD);
    const [running, setRunning] = createSignal(false);
    const { store, dispose } = createRoot((dispose) => ({
      dispose,
      store: createSessionRecap({
        target,
        now: () => clock,
        activeThreadId: threadId,
        turnRunning: running,
        ipc: {
          async getSessionRecap(id) {
            asked.push(id);
            if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
            return { threadId: id, recap: recapFacts({ threadId: id }) };
          },
          async dismissSessionRecap(id, fingerprint) {
            dismissals.push(fingerprint);
            return { threadId: id, recap: null };
          },
        },
      }),
    }));
    flush();
    await settle();
    expect(store.recap()?.threadId).toBe(THREAD);
    store.dismiss();
    expect(store.recap()).toBeNull();
    expect(dismissals).toEqual(['b'.repeat(64)]);

    target.dispatchEvent(new Event('blur'));
    clock += RECAP_REFOCUS_MS - 1;
    target.dispatchEvent(new Event('focus'));
    expect(asked).toHaveLength(1);
    target.dispatchEvent(new Event('blur'));
    clock += RECAP_REFOCUS_MS;
    target.dispatchEvent(new Event('focus'));
    await settle();
    expect(asked).toHaveLength(2);
    setRunning(true);
    flush();
    expect(store.recap()).toBeNull();
    setRunning(false);

    hold = true;
    setThreadId('t2');
    flush();
    setThreadId(null);
    flush();
    for (const resolve of waiting) resolve();
    await settle();
    expect(store.recap()).toBeNull();
    dispose();
  });
});

describe('live session titles', () => {
  const sidebar = (chat: ChatSession) =>
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar
          session={chat}
          envKind="local"
          onToggleEnv={() => {}}
          onCollapse={() => {}}
        />
      </PrimitiveI18nProvider>
    ));

  test('thread_title_updated renames the sidebar row and the open session', async () => {
    let push: ((payload: PayloadOf<'thread_title_updated'>) => void) | undefined;
    const chat = await openSession({
      subscribeThreadTitles: (listener) => {
        push = listener;
        return () => {};
      },
    });
    const view = sidebar(chat);
    push?.({ threadId: THREAD, title: 'Fix login redirect', titleSource: 'auto_draft' });
    flush();
    expect(view.container.textContent).toContain('Fix login redirect');
    expect(view.container.textContent).not.toContain('Alpha initial thread');
    expect(chat.activeThread()?.title).toBe('Fix login redirect');
  });

  test('a rename is stored by the engine and then no longer kept on this device', async () => {
    const sent: string[] = [];
    const chat = await openSession({
      async setThreadTitle(threadId, title) {
        sent.push(title);
        return { threadId, title, titleSource: 'user' };
      },
    });
    await chat.renameThread?.(THREAD, '  My name  ');
    expect(sent).toEqual(['My name']);
    expect(chat.threads().find((t) => t.threadId === THREAD)?.title).toBe('My name');
    expect(localStorage.getItem(THREAD_TITLES_STORAGE_KEY)).toBe('{}');
  });

  test('a list asked for before a rename does not bring the old name back', async () => {
    const { ipc } = createStatefulChatIpc();
    let saved: string | undefined;
    let hold = false;
    const answers: (() => void)[] = [];
    const chat = await openSession({
      async setThreadTitle(threadId, title) {
        saved = title;
        return { threadId, title, titleSource: 'user' };
      },
      async listThreads(cursor, limit) {
        const title = saved;
        const page = await ipc.listThreads(cursor, limit);
        if (hold) await new Promise<void>((resolve) => answers.push(resolve));
        const renamed = page.items.map((item) =>
          title && item.threadId === THREAD ? { ...item, title } : item,
        );
        return { ...page, items: renamed };
      },
    });
    const shown = () => chat.threads().find((t) => t.threadId === THREAD)?.title;
    hold = true;
    const refreshed = chat.refreshThreads();
    await chat.renameThread?.(THREAD, 'New name');
    // The old list comes in while the new one is still on its way.
    answers[0]?.();
    await settle();
    expect(answers.length).toBe(2);
    expect(shown()).toBe('New name');
    answers[1]?.();
    await refreshed;
    await settle();
    expect(shown()).toBe('New name');
  });

  test('older device-only renames move to the engine once; an unreachable engine loses none', async () => {
    const before = JSON.stringify({ gone: 'Deleted', [THREAD]: '名前'.repeat(80) });
    localStorage.setItem(THREAD_TITLES_STORAGE_KEY, before);
    reloadThreadTitleOverrides();
    await openSession({
      async setThreadTitle() {
        throw new AppearanceIpcError('unavailable');
      },
    });
    expect(localStorage.getItem(THREAD_TITLES_STORAGE_KEY)).toBe(before);
    session?.dispose();

    const sent: string[] = [];
    await openSession({
      async setThreadTitle(threadId, title) {
        if (threadId === 'gone') throw new AppearanceIpcError('not_found');
        sent.push(title);
        return { threadId, title, titleSource: 'user' };
      },
    });
    expect(sent).toHaveLength(1);
    expect(new TextEncoder().encode(sent[0]).length).toBeLessThanOrEqual(256);
    expect(localStorage.getItem(THREAD_TITLES_STORAGE_KEY)).toBe('{}');
  });

  test('the settings switch never writes before loading and rolls back a failed save', async () => {
    let stored = false;
    let fail = false;
    const settings = createThreadTitleSettings({
      getThreadTitleSettings: async () => ({ autoGenerateThreadTitles: stored }),
      setThreadTitleSettings: async (next) => {
        if (fail) throw new Error('no');
        stored = next.autoGenerateThreadTitles;
        return next;
      },
    });
    await settings.setAutoGenerate(true);
    expect(stored).toBe(false);
    await settings.load();
    expect(settings.autoGenerate()).toBe(false);
    await settings.setAutoGenerate(true);
    expect(stored).toBe(true);
    fail = true;
    expect(await settings.setAutoGenerate(false)).toBe(false);
    expect(settings.autoGenerate()).toBe(true);
  });
});

describe('app shell wiring', () => {
  test('focus, session recap and the titles switch reach the engine', async () => {
    const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    const calls: string[] = [];
    const { ipc: chatIpc } = createStatefulChatIpc();
    const shellIpc = {
      ...chatIpc,
      attach: async () => ({ pid: 1, engineVersion: '0', reattached: false, pipeName: 'test' }),
      getAppearance: async () => appearance,
      updateSettings: async () => appearance,
      scanThemes: async () => [],
      importTheme: async () => appearance,
      getThreadTitleSettings: async () => {
        calls.push('titles');
        return { autoGenerateThreadTitles: true };
      },
      setThreadTitleSettings: async () => ({ autoGenerateThreadTitles: true }),
      readClipboardSafe: async () => ({ changed: true, sequence: 9, text: 'TypeError: boom' }),
      inspectClipboardError: async () => ({ candidate: candidate() }),
      dismissClipboardError: async () => ({ candidate: null }),
      getSessionRecap: async (threadId: string) => {
        calls.push(`recap:${threadId}`);
        return { threadId, recap: recapFacts() };
      },
      dismissSessionRecap: async (threadId: string) => ({ threadId, recap: null }),
    };
    const view = render(() => (
      <AppShell
        ipc={shellIpc as unknown as AppShellProps['ipc']}
        layoutStorage={createMemoryLayoutStorage()}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await waitFor(() => expect(calls).toContain(`recap:${THREAD}`));
    expect(calls).toContain('titles');
    await view.findByText('Where you left off');
    window.dispatchEvent(new Event('focus'));
    await view.findByText('Attach error: TypeError in auth.ts:42 (+2 files · 310 tok)');
    themeRoot.remove();
  });
});
