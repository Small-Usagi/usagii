import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type AnnotationLabels,
  type AnnotationState,
  type BrowserAnnotationAttachment,
  parseUserTurnEnvelope,
} from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { AnnotationChipPopover } from '../src/components/chat/composer/AnnotationChipPopover';
import { ComposerInlineEditor } from '../src/components/chat/composer/ComposerInlineEditor';
import { MessageText } from '../src/components/chat/timeline/UserPromptBubble';
import { queuedPromptDisplay } from '../src/features/composer/QueuedFollowUpStrip';
import { annotationCloseUp } from '../src/lib/annotation-close-up';
import {
  type BrowserAnnotatorPort,
  createBrowserAnnotator,
  readAnnotationTheme,
} from '../src/lib/browser-annotator';
import {
  canSendDraft,
  createOrderedDraft,
  draftAnnotations,
  draftTitle,
  insertAnnotationAt,
  insertTextAt,
  type OrderedDraftState,
  removePart,
  setAnnotationComment,
  toPlainPrompt,
  toWireParts,
  undo,
} from '../src/lib/ordered-draft';
import { draftFromRestoredPrompt } from '../src/lib/restored-prompt';
import { insertSentPrompt, rememberAnnotations } from '../src/lib/sent-prompt-draft';

afterEach(cleanup);

function note(n: number, comment: string): BrowserAnnotationAttachment {
  return {
    id: `ann-${String(n).padStart(16, '0')}`,
    kind: 'browser_annotation',
    mode: 'element',
    url: 'http://localhost:3000/',
    viewport: { width: 800, height: 600, dpr: 1 },
    region: { x: 0, y: 0, width: 10, height: 10 },
    comment,
    screenshot: {
      digest: String(n).repeat(64).slice(0, 64),
      mediaType: 'image/png',
      width: 800,
      height: 600,
    },
    targets: [
      {
        selector: '#buy',
        tag: 'button',
        componentName: 'Button',
        rect: { x: 0, y: 0, width: 1, height: 1 },
      },
    ],
    createdAt: 1,
  };
}
const first = note(1, 'Fix padding');
const second = note(2, 'Bigger title');

function twoNotes(): OrderedDraftState {
  let state = insertTextAt(createOrderedDraft(), 'Please ');
  state = insertAnnotationAt(state, first);
  state = insertTextAt(state, ' and ');
  return insertAnnotationAt(state, second);
}

describe('annotations in the draft', () => {
  test('several notes send their details once in the user turn, each with its own image', () => {
    const draft = twoNotes();
    const { refs, prompt } = parseUserTurnEnvelope(toPlainPrompt(draft));
    expect(refs.map((ref) => [ref.slot, ref.kind, ref.ref])).toEqual([
      ['attached_context', 'browser', `@browser:${first.id}`],
      ['attached_context', 'browser', `@browser:${second.id}`],
    ]);
    expect(refs[0]?.content).toContain('User comment: Fix padding');
    expect(prompt).toBe(
      `Please [browser annotation:${first.id}: Button · "Fix padding"] and [browser annotation:${second.id}: Button · "Bigger title"]`,
    );
    const images = toWireParts(draft).filter((part) => part.kind === 'image');
    expect(images).toEqual([
      { kind: 'image', ...first.screenshot, label: `Browser screenshot ${first.id}` },
      { kind: 'image', ...second.screenshot, label: `Browser screenshot ${second.id}` },
    ]);
    for (const [i, image] of images.entries()) {
      expect(refs[i]?.content).toContain(image.kind === 'image' ? image.label : '?');
    }
    // Serializing is pure, so a rejected send that is tried again repeats nothing.
    expect(toPlainPrompt(draft)).toBe(toPlainPrompt(draft));
  });

  test('a note alone can be sent and names the session', () => {
    const draft = insertAnnotationAt(createOrderedDraft(), first);
    expect(canSendDraft(draft)).toBe(true);
    expect(draftTitle(draft)).toBe('Fix padding');
    expect(insertAnnotationAt(draft, first)).toBe(draft);
  });

  test('the comment can be edited, removed and undone', () => {
    const edited = setAnnotationComment(twoNotes(), first.id, 'Fix margin');
    expect(toPlainPrompt(edited)).toContain('User comment: Fix margin');
    expect(toPlainPrompt(undo(edited))).toContain('User comment: Fix padding');
    const removed = removePart(edited, first.id);
    expect(toPlainPrompt(removed)).not.toContain(first.id);
    expect(toWireParts(removed).filter((part) => part.kind === 'image')).toHaveLength(1);
  });

  test('a queued message taken back becomes chips again, and raw text when unknown', () => {
    const sent = twoNotes();
    rememberAnnotations(sent);
    const back = insertSentPrompt(createOrderedDraft(), toPlainPrompt(sent));
    expect(toPlainPrompt(back)).toBe(toPlainPrompt(sent));
    expect(draftAnnotations(back).map((part) => part.annotation)).toEqual([first, second]);

    // A marker typed as text is no chip, so sending it again changes nothing.
    const typed = ' [browser annotation:ann-0123456789abcdef: \\\\@a.ts]';
    const mixed = insertTextAt(sent, typed);
    expect(toPlainPrompt(insertSentPrompt(createOrderedDraft(), toPlainPrompt(mixed)))).toBe(
      toPlainPrompt(mixed),
    );

    // A rewound issue next to a note keeps its name as it was, once.
    const issue = ' [issue 12: Escape \\@name]';
    const both = draftFromRestoredPrompt({
      prompt: `${toPlainPrompt(sent)}${issue}`,
      parts: [
        {
          kind: 'forge_ref',
          refId: '12',
          label: 'Escape \\@name',
          resourceKind: 'issue',
          caret: 0,
        },
      ],
    });
    expect(both.parts.filter((part) => part.kind === 'forge_ref')).toHaveLength(1);
    expect(toPlainPrompt(both)).toBe(`${toPlainPrompt(sent)}${issue}`);

    const unknown = toPlainPrompt(insertAnnotationAt(createOrderedDraft(), note(3, 'Old')));
    expect(insertSentPrompt(createOrderedDraft(), unknown).parts).toMatchObject([
      { kind: 'text', text: unknown },
    ]);
  });
});

describe('the chip', () => {
  function mount(initial: OrderedDraftState) {
    const [draft, setDraft] = createSignal(initial);
    const [open, setOpen] = createSignal<string>();
    const ui = render(() => (
      <>
        <ComposerInlineEditor
          draft={draft()}
          onUpdateDraft={(updater) => setDraft(updater)}
          onOpenAnnotation={(id) => setOpen(id)}
          onActivePosChange={() => undefined}
          onPaste={() => undefined}
          onKeyDown={() => undefined}
        />
        <AnnotationChipPopover
          annotation={draftAnnotations(draft()).find((part) => part.id === open())?.annotation}
          anchor={() =>
            ui.container.querySelector<HTMLElement>('.ura-chat-inline-chip button') ?? undefined
          }
          readImage={async () => 'data:image/png;base64,AA=='}
          onSave={(id, comment) => setDraft((prev) => setAnnotationComment(prev, id, comment))}
          onClose={() => setOpen(undefined)}
        />
      </>
    ));
    flush();
    const chip = (text: string) => ui.getByRole('button', { name: `Browser · Button · "${text}"` });
    return { ui, draft, chip };
  }

  test('shows what and why, and its remove button removes only that note', () => {
    const { ui, draft, chip } = mount(twoNotes());
    expect(chip('Fix padding').getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(
      ui.getByRole('button', { name: 'Remove attachment Browser · Button · "Fix padding"' }),
    );
    flush();
    expect(draftAnnotations(draft()).map((part) => part.id)).toEqual([second.id]);
    expect(ui.queryByRole('button', { name: 'Browser · Button · "Fix padding"' })).toBeNull();
  });

  test('opens the screenshot and saves an edited comment', async () => {
    const { ui, draft, chip } = mount(twoNotes());
    fireEvent.click(chip('Fix padding'));
    flush();
    await waitFor(() => expect(ui.getByAltText('Page screenshot with your mark')).toBeTruthy());
    const field = ui.getByLabelText('Comment') as HTMLTextAreaElement;
    expect(field.value).toBe('Fix padding');
    expect(ui.queryByRole('button', { name: 'Save' })).toBeNull();
    const picture = ui.getByRole('button', { name: 'Whole page' });
    expect(picture.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(picture);
    expect(picture.getAttribute('aria-pressed')).toBe('true');
    fireEvent.input(field, { target: { value: 'Fix margin' } });
    expect(ui.getByRole('button', { name: 'Save' })).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Enter' });
    flush();
    expect(draftAnnotations(draft())[0]?.annotation.comment).toBe('Fix margin');
    expect(chip('Fix margin')).toBeTruthy();
  });

  test('the close-up holds the mark and stays inside the page', () => {
    const viewport = { width: 800, height: 600, dpr: 1 };
    const crop = (x: number, y: number, width: number, height: number) =>
      annotationCloseUp({ viewport, region: { x, y, width, height } }, 2);
    expect(crop(380, 280, 40, 40)).toBe('inset(36.67% 30.00% 36.67% 30.00%)');
    expect(crop(790, 0, 10, 10)).toBe('inset(0.00% 0.00% 73.33% 60.00%)');
    // Taller than the slice: starts just above the mark.
    expect(crop(0, 100, 800, 500)).toBe('inset(12.67% 0.00% 20.67% 0.00%)');
    expect(crop(0, 0, 800, 600)).toBe('inset(0.00% 0.00% 33.33% 0.00%)');
  });

  test('Escape drops the edit', () => {
    const { ui, draft, chip } = mount(twoNotes());
    fireEvent.click(chip('Fix padding'));
    flush();
    const field = ui.getByLabelText('Comment') as HTMLTextAreaElement;
    fireEvent.input(field, { target: { value: 'Never mind' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    flush();
    expect(draftAnnotations(draft())[0]?.annotation.comment).toBe('Fix padding');
  });

  test('sent and queued messages show the label, not the raw reference', () => {
    const { prompt } = parseUserTurnEnvelope(toPlainPrompt(twoNotes()));
    const { container } = render(() => <MessageText text={prompt} />);
    expect(container.textContent).toBe('Please Button · "Fix padding" and Button · "Bigger title"');
    expect(queuedPromptDisplay(toPlainPrompt(twoNotes()))).toBe(
      'Please Button · "Fix padding" and Button · "Bigger title"',
    );
  });
});

describe('createBrowserAnnotator', () => {
  function setup(reply?: (state: AnnotationState) => Promise<AnnotationState>) {
    type Listener = Parameters<NonNullable<BrowserAnnotatorPort['subscribeBrowserAnnotations']>>[0];
    let listener: Listener | undefined;
    let status: ((next: 'reconnecting' | 'online') => void) | undefined;
    const sent: AnnotationState[] = [];
    const created: BrowserAnnotationAttachment[] = [];
    const targets: (string | undefined)[] = [];
    let draft = 'draft-a';
    const annotator = createBrowserAnnotator({
      port: {
        setBrowserAnnotation: ({ tabId, mode, pinned }) => {
          sent.push({ tabId, mode, pinned });
          return (reply ?? (async (state) => state))({ tabId, mode, pinned });
        },
        subscribeBrowserAnnotations: (next) => {
          listener = next;
          return () => undefined;
        },
        subscribeEngineStatus: (next) => {
          status = next;
          return () => undefined;
        },
      },
      theme: () => readAnnotationTheme(document.documentElement),
      labels: () => ({}) as AnnotationLabels,
      draftKey: () => draft,
      onCreated: (annotation, key) => {
        created.push(annotation);
        targets.push(key);
      },
    });
    const push = () => {
      if (!listener) throw new Error('not subscribed');
      return listener;
    };
    return {
      annotator,
      sent,
      created,
      targets,
      show: (key: string) => {
        draft = key;
      },
      push,
      status: (s: 'reconnecting') => status?.(s),
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test('follows the page: tool switches, closing, and the tool used last', async () => {
    const t = setup();
    t.annotator.toggle('preview-1');
    t.annotator.toggle('preview-1');
    await settle();
    expect(t.sent).toEqual([{ tabId: 'preview-1', mode: 'element', pinned: false }]);
    expect(t.annotator.modeFor('preview-1')).toBe('element');
    expect(t.annotator.modeFor('preview-2')).toBeUndefined();
    t.push().onState({ tabId: 'preview-1', mode: 'draw', pinned: true });
    t.push().onState({ tabId: 'preview-1', mode: 'off', pinned: false, reason: 'user' });
    expect(t.annotator.modeFor('preview-1')).toBeUndefined();
    t.annotator.toggle('preview-1');
    expect(t.sent.at(-1)).toEqual({ tabId: 'preview-1', mode: 'draw', pinned: true });
  });

  test('a note goes to the draft it was started from, even after that became a session', async () => {
    const t = setup();
    t.annotator.toggle('preview-1');
    await settle();
    t.show('draft-b');
    t.push().onCreated({ tabId: 'preview-1', annotation: first });
    t.annotator.followDraft('draft-a', 'thread-1');
    t.push().onCreated({ tabId: 'preview-1', annotation: second });
    expect(t.targets).toEqual(['draft-a', 'thread-1']);
  });

  test('reports a note, a page it cannot use, and forgets everything when the engine is lost', async () => {
    const t = setup();
    t.push().onCreated({ tabId: 'preview-1', annotation: first });
    expect(t.created).toEqual([first]);
    expect(t.annotator.noticeFor('preview-1')).toBe('added');
    t.push().onState({ tabId: 'preview-1', mode: 'area', pinned: false });
    t.status('reconnecting');
    expect(t.annotator.modeFor('preview-1')).toBeUndefined();

    const broken = setup(() => Promise.reject(new Error('gone')));
    broken.annotator.toggle('preview-1');
    await settle();
    expect(broken.annotator.noticeFor('preview-1')).toBe('unavailable');
    broken.annotator.toggle(null);
    expect(broken.sent).toHaveLength(1);
  });
});
