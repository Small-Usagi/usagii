import {
  composerMentionKindSchema,
  composerTriggerPrefixOf,
  escapeComposerText,
  parseUserTurnEnvelope,
  serializeUserTurnEnvelope,
  type TextRange,
} from '@usagii/shared';
import type { PayloadOf } from './engine-ipc';
import {
  createOrderedDraft,
  currentMention,
  type DraftPart,
  draftAnnotations,
  draftHasWords,
  type OrderedDraftState,
  replaceDraftParts,
} from './ordered-draft';
import { insertSentPrompt } from './sent-prompt-draft';

export type RestoredPrompt = NonNullable<PayloadOf<'turn.rewind.result'>['restoredPrompt']>;
/** A draft part without its id; an attachment's `token` is how `toPlainPrompt` wrote it. */
interface Attached {
  readonly token: string;
  readonly make: (id: string) => DraftPart;
  readonly once: boolean;
}

let restoredSeq = 0;
const nextId = (kind: string): string => `${kind}-restored-${++restoredSeq}`;

/** True when a rewind would replace something the person wrote or attached. */
export const draftHasContent = (draft: OrderedDraftState): boolean =>
  draftHasWords(draft) || draft.parts.some((part) => part.kind !== 'text');

/** Where these become chips: a picture or issue once for each time it was attached, a mention wherever it stands. */
function chipRanges(text: string, attached: readonly Attached[]): TextRange[] {
  const out: TextRange[] = [];
  const next = new Map<string, number>();
  for (const { token, once } of attached) {
    let at = text.indexOf(token, next.get(token) ?? 0);
    while (at >= 0) {
      out.push([at, at + token.length]);
      next.set(token, at + token.length);
      at = once ? -1 : text.indexOf(token, at + token.length);
    }
  }
  return out.sort(([a], [b]) => a - b);
}

function attachedParts(
  restored: RestoredPrompt,
  refs: ReturnType<typeof parseUserTurnEnvelope>['refs'],
): Attached[] {
  const parts = restored.parts.flatMap((part): Attached[] => {
    if (part.kind === 'image') {
      const { kind: _kind, ...image } = part;
      const make = (id: string): DraftPart => ({
        id,
        kind: 'image',
        slotId: id,
        status: 'ready',
        ...image,
      });
      return [{ token: `[image: ${part.label}]`, make, once: true }];
    }
    if (part.kind !== 'forge_ref') return [];
    const { refId, label, resourceKind: kindTag } = part;
    const make = (id: string): DraftPart => ({ id, kind: 'forge_ref', refId, label, kindTag });
    return [{ token: `[${kindTag} ${refId}: ${label}]`, make, once: true }];
  });
  const mentions = refs.flatMap(({ ref, kind: rawKind, label, content }): Attached[] => {
    const prefix = composerTriggerPrefixOf(ref.charAt(0));
    const { data: kind } = composerMentionKindSchema.safeParse(rawKind);
    if (!prefix || !kind) return [];
    // No old content: the engine reads the file (or issue, skill…) again on send.
    const make = (id: string): DraftPart =>
      currentMention({
        id,
        kind: 'mention',
        prefix,
        mentionKind: kind,
        ref,
        label: label ?? ref,
        // Nothing can read a command's output again.
        ...(kind === 'terminal' && content !== undefined ? { content } : {}),
      });
    return [{ token: ref, make, once: false }];
  });
  return [...parts, ...mentions];
}

/**
 * @primitive draftFromRestoredPrompt
 * @invariants The message a rewind took back, as a draft that can be sent again: its text, with
 * images, issues, pull requests and mentions back as chips where they were. An attachment with no
 * place in the text goes to the end. Content that was sent along with a mention is dropped, so the
 * next send reads it fresh.
 * @consumers `rewind-actions.ts`, `test/restored-prompt.test.ts`
 */
export function draftFromRestoredPrompt(restored: RestoredPrompt): OrderedDraftState {
  const { prompt, refs } = parseUserTurnEnvelope(restored.prompt);
  const browser = refs.filter((ref) => ref.kind === 'browser');
  const annotated = serializeUserTurnEnvelope({
    prompt,
    pills: browser.flatMap(({ ref, label, content }) => {
      const prefix = composerTriggerPrefixOf(ref.charAt(0));
      if (!prefix) return [];
      return [
        { prefix, kind: 'browser', ref, label: label ?? ref, ...(content ? { content } : {}) },
      ];
    }),
  });
  const annotations = draftAnnotations(insertSentPrompt(createOrderedDraft(), annotated));
  // An annotation chip brings its own screenshot.
  const shots = new Set(annotations.map((part) => part.annotation.screenshot?.digest));
  const attached = attachedParts(
    {
      ...restored,
      parts: restored.parts.filter((p) => p.kind !== 'image' || !shots.has(p.digest)),
    },
    refs.filter((ref) => !annotations.length || ref.kind !== 'browser'),
  );

  // Typed again it must stay a message: a `!` or `/` at its start runs nothing. What becomes a chip is left as it is.
  const base =
    annotations.length > 0
      ? insertSentPrompt(createOrderedDraft(), annotated, (text) => chipRanges(text, attached))
      : createOrderedDraft(escapeComposerText(prompt, chipRanges(prompt, attached)));

  const parts: DraftPart[] = [];
  const left = [...attached];
  for (const part of base.parts) {
    if (part.kind !== 'text') {
      parts.push(part);
      continue;
    }
    let text = part.text;
    for (;;) {
      let next: { readonly at: number; readonly by: Attached } | undefined;
      for (const by of left) {
        const at = text.indexOf(by.token);
        if (at < 0) continue;
        const longer = next?.at === at && by.token.length > next.by.token.length;
        if (!next || at < next.at || longer) next = { at, by };
      }
      if (!next) break;
      if (next.at > 0)
        parts.push({ id: nextId('text'), kind: 'text', text: text.slice(0, next.at) });
      parts.push(next.by.make(nextId(next.by.token.startsWith('[') ? 'attachment' : 'mention')));
      text = text.slice(next.at + next.by.token.length);
      if (next.by.once) left.splice(left.indexOf(next.by), 1);
    }
    if (text) parts.push({ id: nextId('text'), kind: 'text', text });
  }
  for (const { make, once } of left) if (once) parts.push(make(nextId('attachment')));
  return replaceDraftParts(createOrderedDraft(), parts);
}
