import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { savedDraftPartSchema } from '@usagii/shared';
import { createNoopChatIpc } from '../src/AppShell';
import { createChatSession } from '../src/lib/chat-session';
import { type DraftStorage, fromSavedParts, toSavedParts } from '../src/lib/new-session-drafts';
import {
  attachForgeRef,
  createOrderedDraft,
  type DraftPart,
  draftAttachments,
  setTextPart,
  toPlainPrompt,
} from '../src/lib/ordered-draft';

const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function textOf(state: ReturnType<typeof createOrderedDraft>): string {
  return state.parts
    .filter((p) => p.kind === 'text')
    .map((p) => (p.kind === 'text' ? p.text : ''))
    .join('');
}

type Session = ReturnType<typeof createChatSession>;

/** Goes back to a draft from the sessions list, by its title. */
function reopen(session: Session, title: string): void {
  const draft = session.newSessionDrafts?.().find((d) => d.title === title);
  if (!draft) throw new Error(`no draft ${title}`);
  session.openNewSessionDraft?.(draft.id);
}

const titles = (session: Session): string[] =>
  (session.newSessionDrafts?.() ?? []).map((d) => d.title);

describe('attachments are chips in line with the text', () => {
  test('attachForgeRef with no caret goes at the end of the text', () => {
    let doc = createOrderedDraft('Summarise this');
    doc = attachForgeRef(doc, { refId: `session:${OTHER}`, label: 'Old chat', kindTag: 'session' });
    expect(doc.parts.map((p) => p.kind)).toEqual(['text', 'forge_ref']);
    expect(textOf(doc)).toBe('Summarise this');
    expect(draftAttachments(doc).map((p) => p.refId)).toEqual([`session:${OTHER}`]);
  });

  test('attachForgeRef at the caret puts the chip inside the text', () => {
    let doc = createOrderedDraft('Compare  with main');
    doc = attachForgeRef(
      doc,
      { refId: 'file:a.ts', label: 'a.ts', kindTag: 'file' },
      { partIndex: 0, offset: 8 },
    );
    expect(doc.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual([
      'Compare ',
      'forge_ref',
      ' with main',
    ]);
    expect(toPlainPrompt(doc)).toBe('Compare [file file:a.ts: a.ts] with main');
  });

  test('attaching the same item twice keeps one chip', () => {
    let doc = createOrderedDraft('');
    const ref = { refId: 'file:a.ts', label: 'a.ts', kindTag: 'file' as const };
    doc = attachForgeRef(doc, ref);
    const again = attachForgeRef(doc, ref);
    expect(draftAttachments(again)).toHaveLength(1);
    expect(again).toBe(doc);
  });

  test('typing after an attachment still edits the one text part', () => {
    let doc = attachForgeRef(createOrderedDraft('Hi'), {
      refId: 'file:b.ts',
      label: 'b.ts',
      kindTag: 'file',
    });
    const textPart = doc.parts.find((p) => p.kind === 'text');
    doc = setTextPart(doc, textPart?.id ?? '', 'Hi there');
    expect(doc.parts.map((p) => p.kind)).toEqual(['text', 'forge_ref']);
    expect(toPlainPrompt(doc)).toContain('Hi there');
  });
});

describe('attaching a session reads it without touching its queue', () => {
  test('the attached session is opened as a peek', async () => {
    const noop = createNoopChatIpc();
    const opens: { threadId: string; peek: boolean | undefined }[] = [];
    const session = createChatSession({
      ...noop,
      openThread: async (threadId, afterSeq, limit, peek) => {
        opens.push({ threadId, peek });
        return noop.openThread(threadId, afterSeq, limit);
      },
    });
    try {
      session.updateCurrentDraft((prev) =>
        attachForgeRef(setTextPart(prev, '', 'What did we decide?'), {
          refId: `session:${OTHER}`,
          label: 'Planning',
          kindTag: 'session',
        }),
      );
      await session.sendCurrentDraft();
      const reads = opens.filter((o) => o.threadId === OTHER);
      expect(reads.length).toBeGreaterThan(0);
      expect(reads.every((o) => o.peek === true)).toBe(true);
    } finally {
      session.dispose();
    }
  });
});

describe('unsent new sessions are kept as drafts', () => {
  test('New session is blank, and the drafts left behind can be opened again', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for A'));
      expect(textOf(session.currentDraft())).toBe('draft for A');

      session.startNewSession('project-b');
      expect(textOf(session.currentDraft())).toBe('');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for B'));

      session.startNewSession(null);
      expect(textOf(session.currentDraft())).toBe('');

      session.startNewSession('project-a');
      expect(textOf(session.currentDraft())).toBe('');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'another for A'));
      expect(session.newSessionDrafts?.().map((d) => [d.title, d.projectId])).toEqual([
        ['another for A', 'project-a'],
        ['draft for B', 'project-b'],
        ['draft for A', 'project-a'],
      ]);
      reopen(session, 'draft for A');
      expect(textOf(session.currentDraft())).toBe('draft for A');
      expect(session.newSessionProjectId?.()).toBe('project-a');
      expect(titles(session)).toHaveLength(3);
    } finally {
      session.dispose();
    }
  });

  test('erasing everything, or leaving only spaces, takes the draft out of the list', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      expect(titles(session)).toEqual([]);
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'hello'));
      const id = session.openDraftId?.();
      expect(titles(session)).toEqual(['hello']);
      const textId = session.currentDraft().parts[0]?.id ?? '';
      session.updateCurrentDraft((prev) => setTextPart(prev, textId, '  '));
      expect(titles(session)).toEqual([]);
      session.updateCurrentDraft((prev) => setTextPart(prev, textId, ''));
      expect(titles(session)).toEqual([]);
      // The composer still shows the same draft, so typing again brings its row back.
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'again'));
      expect(titles(session)).toEqual(['again']);
      expect(session.openDraftId?.()).toBe(id ?? '');
    } finally {
      session.dispose();
    }
  });

  test('picking another project moves the open draft and leaves the drafts there alone', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession('project-b');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for B'));
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'moving'));
      session.retargetNewSession?.('project-b');
      expect(textOf(session.currentDraft())).toBe('moving');
      expect(session.newSessionDrafts?.().map((d) => [d.title, d.projectId])).toEqual([
        ['moving', 'project-b'],
        ['draft for B', 'project-b'],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('a permission picked for one draft stays with it and never reaches a new session', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession('project-a');
      const usual = session.permission();
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'careful one'));
      session.setPermission('full');
      const picked = session.permission();
      expect(picked).not.toEqual(usual);
      session.startNewSession('project-a');
      expect(session.permission()).toEqual(usual);
      reopen(session, 'careful one');
      expect(session.permission()).toEqual(picked);
      // Erased and left behind: the next new session may use its place, but not its permission.
      const textId = session.currentDraft().parts[0]?.id ?? '';
      session.updateCurrentDraft((prev) => setTextPart(prev, textId, ''));
      session.startNewSession(null);
      session.startNewSession('project-a');
      expect(session.permission()).toEqual(usual);
    } finally {
      session.dispose();
    }
  });

  test('changing or clearing permission on an active thread syncs the effective level live', async () => {
    const calls: Array<{ threadId: string; permission: string }> = [];
    const threadId = '11111111-1111-4111-8111-111111111111';
    const ipc: ReturnType<typeof createNoopChatIpc> = {
      ...createNoopChatIpc(),
      setThreadPermission: async (input) => {
        calls.push(input);
        return { ...input, applied: true };
      },
      createThread: async () => ({ threadId, turnId: null, firstSeq: '0', lastSeq: '0' }),
    };
    const session = createChatSession(ipc, {
      projectPermission: () => 'risky',
    });
    try {
      await session.createAndOpenThread('live');
      session.setPermission('full');
      session.setPermission(null);
      expect(calls).toEqual([
        { threadId, permission: 'full' },
        { threadId, permission: 'risky' },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('every kind of attachment fits the saved form, and new parts get their own ids', () => {
    const parts: DraftPart[] = [
      { id: 'text-1', kind: 'text', text: 'Look at ' },
      {
        id: 'mention-7.2',
        kind: 'mention',
        prefix: '#',
        mentionKind: 'pr',
        ref: '!pr:12',
        label: 'Fix',
        preview: { text: 'Body', truncated: false },
        github: {
          repo: 'o/r',
          kind: 'pr',
          number: 12,
          include: ['changes'],
          available: ['changes', 'comments', 'checks'],
        },
      },
      {
        id: 'ann-3',
        kind: 'browser_annotation',
        annotation: {
          id: 'ann-0123456789abcdef',
          kind: 'browser_annotation',
          mode: 'area',
          url: 'http://localhost/',
          viewport: { width: 800, height: 600, dpr: 1 },
          region: { x: 0, y: 0, width: 10, height: 10 },
          comment: 'too tight',
          screenshot: { digest: 'a'.repeat(64), mediaType: 'image/png', width: 10, height: 10 },
          targets: [],
          createdAt: 1,
        },
      },
      { id: 'ref-4', kind: 'forge_ref', refId: 'file:a.ts', label: 'a.ts', kindTag: 'file' },
      { id: 'img-5', kind: 'image', slotId: 'slot-5', status: 'pending', label: 'wait.png' },
    ];
    const saved = toSavedParts(parts);
    // The picture still uploading is the only thing left out.
    expect(saved.map((part) => part.id)).toEqual(['text-1', 'mention-7.2', 'ann-3', 'ref-4']);
    expect(savedDraftPartSchema.array().parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    // A mention saved under the old `!` or `#` comes back under `@`.
    const current = saved.map((part) =>
      part.kind === 'mention' ? { ...part, prefix: '@', ref: '@pr:12' } : part,
    );
    expect(fromSavedParts(saved)).toMatchObject({ parts: current, nextSeq: 8 });
  });
  test('drafts are saved, come back after a restart, and go when sent or erased', async () => {
    const saved = new Map<string, Parameters<DraftStorage['save']>[0]>();
    let offline = false;
    const storage: DraftStorage = {
      list: async () => {
        if (offline) throw new Error('unreachable');
        return [...saved.values()];
      },
      save: async (draft) => {
        if (offline) throw new Error('unreachable');
        saved.set(draft.id, draft);
      },
      remove: async (id) => {
        saved.delete(id);
      },
    };
    const texts = () => [...saved.values()].map((d) => d.parts.map((p) => 'text' in p && p.text));
    const first = createChatSession(createNoopChatIpc(), { draftStorage: storage });
    first.startNewSession('project-a');
    first.updateCurrentDraft((prev) => setTextPart(prev, '', 'keep me'));
    first.startNewSession(null);
    first.updateCurrentDraft((prev) => setTextPart(prev, '', 'send me'));
    // A write that fails goes out with the next one.
    offline = true;
    await first.syncDrafts?.();
    expect(saved.size).toBe(0);
    offline = false;
    await first.syncDrafts?.();
    expect(texts()).toEqual([['keep me'], ['send me']]);
    first.dispose();

    offline = true;
    const second = createChatSession(createNoopChatIpc(), { draftStorage: storage });
    try {
      await second.syncDrafts?.();
      expect(titles(second)).toEqual([]);
      offline = false;
      await second.syncDrafts?.();
      expect(titles(second)).toEqual(['send me', 'keep me']);
      reopen(second, 'send me');
      expect(await second.sendCurrentDraft()).toBe('accepted');
      await second.syncDrafts?.();
      expect(titles(second)).toEqual(['keep me']);
      expect(texts()).toEqual([['keep me']]);

      reopen(second, 'keep me');
      expect(second.newSessionProjectId?.()).toBe('project-a');
      const textId = second.currentDraft().parts[0]?.id ?? '';
      second.updateCurrentDraft((prev) => setTextPart(prev, textId, ''));
      await second.syncDrafts?.();
      expect(saved.size).toBe(0);
    } finally {
      second.dispose();
    }
  });
});

describe("a removed project's draft stays with the project", () => {
  test('the open draft gives way to a blank Workspace one and is still there if the project returns', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession(null);
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'workspace words'));
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for A'));
      expect(session.releaseProjectDraft?.('project-a')).toBe('kept');
      // Nothing from project A reaches the Workspace.
      expect(session.newSessionProjectId?.()).toBeNull();
      expect(textOf(session.currentDraft())).toBe('');
      expect(titles(session)).toEqual(['draft for A', 'workspace words']);
      reopen(session, 'draft for A');
      expect(textOf(session.currentDraft())).toBe('draft for A');
    } finally {
      session.dispose();
    }
  });

  test('another open draft is left alone', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for A'));
      session.startNewSession('project-b');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for B'));
      expect(session.releaseProjectDraft?.('project-a')).toBe('kept');
      expect(session.newSessionProjectId?.()).toBe('project-b');
      expect(textOf(session.currentDraft())).toBe('draft for B');
    } finally {
      session.dispose();
    }
  });

  test('a pending picture still fills its own draft after the project goes', async () => {
    const noop = createNoopChatIpc();
    let finish: ((digest: string) => void) | undefined;
    const session = createChatSession({
      ...noop,
      putBlob: (input) =>
        new Promise((resolve) => {
          finish = (digest) =>
            resolve({
              digest,
              mediaType: input.mediaType,
              width: input.width,
              height: input.height,
              byteLength: 1,
            });
        }),
    });
    try {
      session.startNewSession('project-a');
      const upload = session.attachImageAsync({
        mediaType: 'image/png',
        width: 1,
        height: 1,
        contentBase64: 'AA==',
        label: 'project.png',
      });
      await Promise.resolve();
      expect(session.releaseProjectDraft?.('project-a')).toBe('kept');
      finish?.('sha256:project');
      await upload;
      expect(session.currentDraft().parts.some((p) => p.kind === 'image')).toBe(false);
      reopen(session, 'project.png');
      const images = session
        .currentDraft()
        .parts.filter((p) => p.kind === 'image')
        .map((p) => (p.kind === 'image' ? [p.label, p.status, p.digest] : []));
      expect(images).toEqual([['project.png', 'ready', 'sha256:project']]);
    } finally {
      session.dispose();
    }
  });

  test('a draft being sent when its project goes is never copied to the Workspace', async () => {
    for (const bindingFails of [false, true]) {
      const noop = createNoopChatIpc();
      let release: (() => void) | undefined;
      const session = createChatSession(
        {
          ...noop,
          createThread: (title) =>
            new Promise((resolve) => {
              release = () => resolve(noop.createThread(title));
            }),
          deleteThread: async (threadId) => ({
            threadId,
            turnId: null,
            firstSeq: '1',
            lastSeq: '1',
          }),
        },
        {
          onNewSessionThreadCreated: async () => {
            if (bindingFails) throw new Error('project_removed');
          },
        },
      );
      try {
        session.startNewSession('project-a');
        session.updateCurrentDraft((prev) => setTextPart(prev, '', 'send me once'));
        const sending = session.sendCurrentDraft();
        await Promise.resolve();
        // The project is removed while its draft is on the way.
        session.releaseProjectDraft?.('project-a');
        release?.();
        await sending;
        session.startNewSession(null);
        expect(textOf(session.currentDraft())).toBe('');
        expect(session.newSessionDrafts?.().map((d) => [d.title, d.projectId])).toEqual(
          bindingFails ? [['send me once', 'project-a']] : [],
        );
      } finally {
        session.dispose();
      }
    }
  });

  test('an empty project draft reports nothing', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession('project-a');
      expect(session.releaseProjectDraft?.('project-a')).toBe('empty');
      expect(session.newSessionProjectId?.()).toBeNull();
    } finally {
      session.dispose();
    }
  });
});

describe('a project draft sends only once its session is bound to the project', () => {
  test('a failed binding stops the send, drops the empty thread and keeps the draft', async () => {
    const noop = createNoopChatIpc();
    const deleted: string[] = [];
    let sent = 0;
    const session = createChatSession(
      {
        ...noop,
        deleteThread: async (threadId) => {
          deleted.push(threadId);
          return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
        },
        sendTurn: async (input) => {
          sent += 1;
          return noop.sendTurn(input);
        },
      },
      {
        onNewSessionThreadCreated: async () => {
          throw new Error('project_removed');
        },
      },
    );
    try {
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'keep me'));
      expect(await session.sendCurrentDraft()).toBe('rejected');
      expect(sent).toBe(0);
      expect(deleted.length).toBe(1);
      expect(textOf(session.currentDraft())).toBe('keep me');
    } finally {
      session.dispose();
    }
  });

  test('deleting the open session opens a blank draft in its own project', async () => {
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      deleteThread: async (threadId) => ({ threadId, turnId: null, firstSeq: '1', lastSeq: '1' }),
    });
    try {
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for A'));
      const threadId = await session.createAndOpenThread('In B');
      expect(threadId).not.toBeNull();
      if (!threadId) return;
      expect(await session.deleteThread?.(threadId, 'project-b')).toBe(true);
      expect(session.newSessionProjectId?.()).toBe('project-b');
      expect(textOf(session.currentDraft())).toBe('');
    } finally {
      session.dispose();
    }
  });
});
