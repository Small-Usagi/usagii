import {
  ANNOTATION_TOKEN_RE,
  annotationRef,
  type BrowserAnnotationAttachment,
  codeRanges,
  composerEscapePoints,
  composerMentionKindSchema,
  composerTriggerPrefixOf,
  type EnvelopePillInput,
  escapeAt,
  parseUserTurnEnvelope,
  serializeUserTurnEnvelope,
  type TextRange,
} from '@usagii/shared';
import {
  currentMention,
  type DraftPart,
  draftAnnotations,
  insertAnnotationAt,
  insertTextAt,
  joinedDraft,
  type OrderedDraftState,
  replaceDraftParts,
} from './ordered-draft';

/**
 * A sent message going back into the composer.
 *
 * Its text gets a `\` wherever sending it again would drop one, run it as a `!cmd` or call a `/command`, so an
 * unchanged message goes out exactly as it did before.
 */
function escapedAfter(
  state: OrderedDraftState,
  text: string,
  chips: readonly TextRange[] = [],
): (start?: number, end?: number) => string {
  const before = joinedDraft(state);
  const shift = before.text.length;
  const points = composerEscapePoints(before.text + text, [
    ...before.chips,
    ...chips.map(([start, end]): TextRange => [start + shift, end + shift]),
  ]).map((at) => at - shift);
  return (start = 0, end = text.length) => escapeAt(text, points, start, end);
}

let restoredSeq = 0;
/** Unique in this window, so a late answer for an earlier chip never lands on this one. */
const newId = (kind: string): string => `${kind}-sent-${++restoredSeq}`;

const textPart = (text: string): DraftPart[] =>
  text ? [{ id: newId('text'), kind: 'text', text }] : [];

/**
 * Adds an already composed message (a waiting one that is edited, a filled-in command) to the end of the draft.
 * What went along with it comes back as chips; a message this cannot rebuild comes back as the text it was.
 */
export function appendPromptToDraft(state: OrderedDraftState, message: string): OrderedDraftState {
  const { refs, prompt, terminalRuns } = parseUserTurnEnvelope(message);
  const hasText = state.parts.some((p) => p.kind === 'text' && p.text.trim().length > 0);
  const base = hasText ? insertTextAt(state, '\n') : state;
  const mentions: { readonly at: number; readonly end: number; readonly part: DraftPart }[] = [];
  const taken: TextRange[] = [];
  // Where a reference stands, and not a longer one that starts the same (`@pr:1` in `@pr:12`), which is placed first.
  const find = (ref: string, off: readonly TextRange[]): number => {
    let at = prompt.indexOf(ref);
    while (
      at >= 0 &&
      (/[\w/-]/.test(prompt.charAt(at + ref.length)) ||
        off.some(([start, end]) => at < end && at + ref.length > start))
    )
      at = prompt.indexOf(ref, at + 1);
    return at;
  };
  const code = codeRanges(prompt);
  const places = refs
    .toSorted((a, b) => b.ref.length - a.ref.length)
    .map((ref) => {
      // In code it is most likely an example.
      const typed = find(ref.ref, [...taken, ...code]);
      const at = typed >= 0 ? typed : find(ref.ref, taken);
      if (at >= 0) taken.push([at, at + ref.ref.length]);
      return { ref, at };
    })
    .sort((a, b) => a.at - b.at);
  for (const { ref, at } of places) {
    const prefix = composerTriggerPrefixOf(ref.ref.charAt(0));
    const mentionKind = composerMentionKindSchema.safeParse(ref.kind);
    if (at < (mentions.at(-1)?.end ?? 0) || !prefix || !mentionKind.success) {
      mentions.length = 0;
      break;
    }
    mentions.push({
      at,
      end: at + ref.ref.length,
      part: currentMention({
        id: newId('mention'),
        kind: 'mention',
        prefix,
        mentionKind: mentionKind.data,
        ref: ref.ref,
        label: ref.label ?? ref.ref.slice(1),
        ...(ref.content !== undefined ? { content: ref.content } : {}),
      }),
    });
  }
  if (terminalRuns || (refs.length > 0 && mentions.length === 0)) {
    return insertTextAt(base, escapedAfter(base, message)());
  }
  const escaped = escapedAfter(
    base,
    prompt,
    mentions.map(({ at, end }) => [at, end]),
  );
  const added: DraftPart[] = [];
  let done = 0;
  for (const { at, end, part } of mentions) {
    added.push(...textPart(escaped(done, at)), part);
    done = end;
  }
  added.push(...textPart(escaped(done)));
  // One undo step, but ids go on from the line break's.
  return replaceDraftParts({ ...state, nextSeq: base.nextSeq }, [...base.parts, ...added]);
}

/**
 * Annotations drafted since the app started, so taking a queued message back into the composer can
 * restore its chips: the engine keeps only the message text and its parts.
 */
const knownAnnotations = new Map<string, BrowserAnnotationAttachment>();

export function rememberAnnotations(state: OrderedDraftState): void {
  for (const { annotation } of draftAnnotations(state)) {
    knownAnnotations.delete(annotation.id);
    knownAnnotations.set(annotation.id, annotation);
  }
  for (const id of knownAnnotations.keys()) {
    if (knownAnnotations.size <= 200) break;
    knownAnnotations.delete(id);
  }
}

const isAnnotation = (ref: string): boolean =>
  ref.startsWith(annotationRef('ann-')) || ref.startsWith('!browser:ann-');

/**
 * Appends a sent prompt to a draft, turning its annotation tokens back into chips. Other envelope
 * content stays as text, and so does the whole prompt when an annotation is not known anymore. `chips` says what
 * else in the text the caller turns into a chip.
 */
export function insertSentPrompt(
  state: OrderedDraftState,
  prompt: string,
  chips: (text: string) => readonly TextRange[] = () => [],
): OrderedDraftState {
  const parsed = parseUserTurnEnvelope(prompt);
  const ids = parsed.refs.filter((r) => isAnnotation(r.ref)).map((r) => r.ref.split(':')[1] ?? '');
  const restorable =
    ids.length > 0 && !parsed.terminalRuns && ids.every((id) => knownAnnotations.has(id));
  if (!restorable) return insertTextAt(state, escapedAfter(state, prompt)());
  const others = parsed.refs.filter((r) => !isAnnotation(r.ref));
  const text =
    others.length === 0
      ? parsed.prompt
      : serializeUserTurnEnvelope({
          prompt: parsed.prompt,
          pills: others.map(({ slot: _slot, ...pill }) => pill as EnvelopePillInput),
        });
  // An unknown one is text the person typed, and stays text.
  const tokens = [...text.matchAll(ANNOTATION_TOKEN_RE)].filter(([, id = '']) =>
    knownAnnotations.has(id),
  );
  const escaped = escapedAfter(
    state,
    text,
    [
      ...chips(text),
      ...tokens.map(({ index, 0: token }): TextRange => [index, index + token.length]),
    ].sort(([a], [b]) => a - b),
  );
  let next = state;
  let end = 0;
  for (const match of tokens) {
    const annotation = knownAnnotations.get(match[1] ?? '');
    if (!annotation) continue;
    next = insertTextAt(next, escaped(end, match.index));
    next = insertAnnotationAt(next, annotation);
    end = match.index + match[0].length;
  }
  return insertTextAt(next, escaped(end));
}
