import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { createNoopChatIpc } from '../src/AppShell';
import { createChatSession } from '../src/lib/chat-session';
import {
  attachForgeRef,
  createOrderedDraft,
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

describe('each project keeps its own new-session draft', () => {
  test('switching projects swaps the blank draft and coming back restores it', () => {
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
      expect(textOf(session.currentDraft())).toBe('draft for A');
      session.startNewSession('project-b');
      expect(textOf(session.currentDraft())).toBe('draft for B');
    } finally {
      session.dispose();
    }
  });
});

describe("a removed project's draft stays with the project", () => {
  test('the open draft gives way to the Workspace draft and is back if the project returns', () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      session.startNewSession(null);
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'workspace words'));
      session.startNewSession('project-a');
      session.updateCurrentDraft((prev) => setTextPart(prev, '', 'draft for A'));
      expect(session.releaseProjectDraft?.('project-a')).toBe('kept');
      // Nothing from project A reaches the Workspace draft, which now opens.
      expect(session.newSessionProjectId?.()).toBeNull();
      expect(textOf(session.currentDraft())).toBe('workspace words');
      // The same folder added again gets its draft back.
      session.startNewSession('project-a');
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
      session.startNewSession('project-a');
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
        session.startNewSession('project-a');
        expect(textOf(session.currentDraft())).toBe(bindingFails ? 'send me once' : '');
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

  test("deleting the open session opens its own project's draft", async () => {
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
