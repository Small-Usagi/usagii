import {
  annotationImageLabel,
  annotationLabel,
  annotationRef,
  annotationToken,
  type BlobMediaType,
  type BrowserAnnotationAttachment,
  type ComposerMentionKind,
  type ComposerTriggerPrefix,
  canonicalComposerRef,
  composerPrefixForKind,
  composerUnescapePoints,
  type EnvelopePillInput,
  fitEnvelopeToBytes,
  formatBrowserAnnotation,
  type GithubExtra,
  type GithubKind,
  serializeUserTurnEnvelope,
  type TextRange,
  USER_TURN_PROMPT_MAX_BYTES,
  unescapeAt,
} from '@usagii/shared';

/**
 * Pure ordered-part composer document model (M2 R9: Ordered Parts, Async Image Slot
 * Reservation, Undo/Redo, and Forge References).
 */

export type DraftPart =
  | {
      readonly id: string;
      readonly kind: 'text';
      readonly text: string;
      readonly diffReference?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'image';
      readonly slotId: string;
      readonly status: 'pending' | 'ready' | 'error';
      readonly label: string;
      readonly digest?: string;
      readonly mediaType?: BlobMediaType;
      readonly width?: number;
      readonly height?: number;
      readonly errorCode?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'forge_ref';
      readonly refId: string;
      readonly label: string;
      readonly kindTag: 'issue' | 'pr' | 'file' | 'session';
    }
  | MentionDraftPart
  | AnnotationDraftPart;

/**
 * Atomic inline mention pill from the composer grammar (`@`, `$`). Serialized
 * into the user turn envelope by {@link toPlainPrompt}; `Backspace` unwraps it to raw `ref` text.
 */
export interface MentionDraftPart {
  readonly id: string;
  readonly kind: 'mention';
  readonly prefix: ComposerTriggerPrefix;
  readonly mentionKind: ComposerMentionKind;
  /** Canonical raw token, e.g. `@file:src/a.ts`. */
  readonly ref: string;
  readonly label: string;
  /** `gpt-tokenizer` count once the engine resolved the context. */
  readonly tokenCount?: number;
  /** Secrets masked (`{{API_KEY_<hash>}}`) in the resolved content. */
  readonly secretWarnings?: number;
  /** Resolved, already-masked content (absent = the engine expands the bare ref on send). */
  readonly content?: string;
  /** Start of the masked text for the chip's preview; never sent. */
  readonly preview?: { readonly text: string; readonly truncated: boolean };
  /** Set for a pull request or issue: where it is from and what goes along with it. */
  readonly github?: GithubSource;
}

/** Whether a mention is a pull request or issue: shown by its title, never as its raw reference. */
export function isGithubMention(
  part: MentionDraftPart,
): part is MentionDraftPart & { readonly mentionKind: GithubKind } {
  return part.mentionKind === 'pr' || part.mentionKind === 'issue';
}

export interface GithubSource {
  readonly repo: string;
  readonly kind: GithubKind;
  readonly number: number;
  readonly include: readonly GithubExtra[];
  readonly available: readonly GithubExtra[];
}

/**
 * A browser annotation: one chip that sends its details in the user turn envelope and its marked
 * screenshot as an image part.
 */
export interface AnnotationDraftPart {
  readonly id: string;
  readonly kind: 'browser_annotation';
  readonly annotation: BrowserAnnotationAttachment;
}

export type WireMessagePartDescriptor =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'image';
      readonly digest: string;
      readonly mediaType: BlobMediaType;
      readonly width: number;
      readonly height: number;
      readonly label: string;
    }
  | {
      readonly kind: 'forge_ref';
      readonly refId: string;
      readonly label: string;
      readonly resourceKind: 'issue' | 'pr';
      readonly caret: number;
    };

export interface DraftPosition {
  readonly partIndex: number;
  readonly offset?: number;
}

export interface OrderedDraftState {
  readonly parts: readonly DraftPart[];
  readonly undoStack: ReadonlyArray<readonly DraftPart[]>;
  readonly redoStack: ReadonlyArray<readonly DraftPart[]>;
  readonly nextSeq: number;
}

/**
 * Process-wide instance counter for mention pills. `nextSeq` restarts at 1 when a draft is cleared
 * after a send, so a pill id built from it alone could be reused by the next pill, and a late
 * resolution for the sent pill would land on the new one.
 */
let mentionInstanceSeq = 0;

function nextId(state: OrderedDraftState, prefix: string): { id: string; nextSeq: number } {
  return {
    id: `${prefix}-${state.nextSeq}`,
    nextSeq: state.nextSeq + 1,
  };
}

function normalizeParts(
  parts: readonly DraftPart[],
  nextSeqStart: number,
): {
  parts: DraftPart[];
  nextSeq: number;
} {
  const merged: DraftPart[] = [];
  let seq = nextSeqStart;

  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text.length === 0) {
        continue;
      }
      const prev = merged[merged.length - 1];
      if (prev && prev.kind === 'text' && !prev.diffReference && !part.diffReference) {
        merged[merged.length - 1] = {
          id: prev.id,
          kind: 'text',
          text: `${prev.text}${part.text}`,
        };
      } else {
        merged.push(part.id ? part : { id: `part-${seq++}`, kind: 'text', text: part.text });
      }
      continue;
    }
    merged.push(part);
  }

  return { parts: merged, nextSeq: seq };
}

function pushUndoSnapshot(
  state: OrderedDraftState,
  nextParts: readonly DraftPart[],
  nextSeq: number,
): OrderedDraftState {
  const normalized = normalizeParts(nextParts, nextSeq);
  return {
    parts: normalized.parts,
    undoStack: [...state.undoStack, state.parts],
    redoStack: [],
    nextSeq: normalized.nextSeq,
  };
}

function insertPartAtPosition(
  state: OrderedDraftState,
  inserted: DraftPart,
  pos?: DraftPosition,
): OrderedDraftState {
  const current = [...state.parts];
  if (current.length === 0) {
    return pushUndoSnapshot(state, [inserted], state.nextSeq);
  }

  const rawIndex = pos ? Math.max(0, Math.min(pos.partIndex, current.length)) : current.length;
  if (rawIndex === current.length) {
    return pushUndoSnapshot(state, [...current, inserted], state.nextSeq);
  }

  const target = current[rawIndex];
  let seq = state.nextSeq;

  if (target && target.kind === 'text') {
    const rawOffset = pos?.offset ?? target.text.length;
    const offset = Math.max(0, Math.min(rawOffset, target.text.length));
    const replacement: DraftPart[] = [];
    if (offset > 0) {
      replacement.push({ id: target.id, kind: 'text', text: target.text.slice(0, offset) });
    }
    replacement.push(inserted);
    if (offset < target.text.length) {
      const tailId = offset === 0 ? target.id : `text-${seq++}`;
      replacement.push({ id: tailId, kind: 'text', text: target.text.slice(offset) });
    }
    current.splice(rawIndex, 1, ...replacement);
    return pushUndoSnapshot(state, current, seq);
  }

  const afterTarget = (pos?.offset ?? 0) > 0;
  const insertIndex = afterTarget ? rawIndex + 1 : rawIndex;
  current.splice(insertIndex, 0, inserted);
  return pushUndoSnapshot(state, current, seq);
}

/** Creates an empty ordered-part draft (or seeded with initial plain text). */
export function createOrderedDraft(initialText = ''): OrderedDraftState {
  if (!initialText) {
    return { parts: [], undoStack: [], redoStack: [], nextSeq: 1 };
  }
  return {
    parts: [{ id: 'text-1', kind: 'text', text: initialText }],
    undoStack: [],
    redoStack: [],
    nextSeq: 2,
  };
}

/** Inserts text at `pos` (defaults to the end of the draft) and pushes an undo step. */
export function insertTextAt(
  state: OrderedDraftState,
  text: string,
  pos?: DraftPosition,
): OrderedDraftState {
  if (text.length === 0) {
    return state;
  }
  const { id, nextSeq } = nextId(state, 'text');
  return insertPartAtPosition({ ...state, nextSeq }, { id, kind: 'text', text }, pos);
}

/** Keep review references distinct even when adjacent text is normalized. */
export function updateDiffComment(
  state: OrderedDraftState,
  commentId: string,
  reference: string,
): OrderedDraftState {
  const id = `diff:${commentId}`;
  const text = reference ? `${reference} ` : '';
  const part = state.parts.find((candidate) => candidate.id === id);
  if (part?.kind === 'text' && part.diffReference) {
    const start = part.text.indexOf(part.diffReference);
    if (start < 0) return state; // The composer user manually replaced this reference.
    const next =
      part.text.slice(0, start) + text + part.text.slice(start + part.diffReference.length);
    const parts = state.parts.map((item) =>
      item === part ? { ...part, text: next, diffReference: text } : item,
    );
    return pushUndoSnapshot(state, parts, state.nextSeq);
  }
  if (!reference || part) return state;
  return insertPartAtPosition(state, { id, kind: 'text', text, diffReference: text });
}

/** Replaces the text contents of a specific text part (or appends/replaces whole single text). */
export function setTextPart(
  state: OrderedDraftState,
  partId: string,
  text: string,
): OrderedDraftState {
  const idx = state.parts.findIndex((p) => p.id === partId && p.kind === 'text');
  if (idx === -1) {
    return text.length > 0 ? insertTextAt(state, text) : state;
  }
  const existing = state.parts[idx];
  if (existing?.kind === 'text' && existing.text === text) {
    return state;
  }
  const next = state.parts.map((part, i) =>
    i === idx && part.kind === 'text' ? { ...part, text } : part,
  );
  return pushUndoSnapshot(state, next, state.nextSeq);
}

/**
 * Reserves an image placeholder slot at the exact caret position BEFORE async
 * decoding begins so out-of-order decode completion preserves visual paste order.
 */
export function reserveImageSlotAt(
  state: OrderedDraftState,
  input: { readonly slotId?: string; readonly label: string },
  pos?: DraftPosition,
): { readonly state: OrderedDraftState; readonly slotId: string } {
  const partGen = nextId(state, 'img');
  const slotId = input.slotId ?? `slot-${partGen.nextSeq - 1}`;
  const part: DraftPart = {
    id: partGen.id,
    kind: 'image',
    slotId,
    status: 'pending',
    label: input.label,
  };
  const nextState = insertPartAtPosition({ ...state, nextSeq: partGen.nextSeq }, part, pos);
  return { state: nextState, slotId };
}

function mapPartsStack(
  stack: ReadonlyArray<readonly DraftPart[]>,
  updater: (part: DraftPart) => DraftPart,
): ReadonlyArray<readonly DraftPart[]> {
  return stack.map((snapshot) => snapshot.map(updater));
}

/** Resolves a previously reserved image slot once decode + blob upload succeed. */
export function resolveImageSlot(
  state: OrderedDraftState,
  slotId: string,
  resolved: {
    readonly digest: string;
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
  },
): OrderedDraftState {
  const updater = (part: DraftPart): DraftPart =>
    part.kind === 'image' && part.slotId === slotId
      ? {
          id: part.id,
          kind: 'image',
          slotId: part.slotId,
          status: 'ready',
          label: part.label,
          digest: resolved.digest,
          mediaType: resolved.mediaType,
          width: resolved.width,
          height: resolved.height,
        }
      : part;

  return {
    ...state,
    parts: state.parts.map(updater),
    undoStack: mapPartsStack(state.undoStack, updater),
    redoStack: mapPartsStack(state.redoStack, updater),
  };
}

/** Marks a reserved image slot as failed so silent incomplete send is blocked. */
export function failImageSlot(
  state: OrderedDraftState,
  slotId: string,
  errorCode: string,
): OrderedDraftState {
  const updater = (part: DraftPart): DraftPart =>
    part.kind === 'image' && part.slotId === slotId
      ? {
          id: part.id,
          kind: 'image',
          slotId: part.slotId,
          status: 'error',
          label: part.label,
          errorCode,
        }
      : part;

  return {
    ...state,
    parts: state.parts.map(updater),
    undoStack: mapPartsStack(state.undoStack, updater),
    redoStack: mapPartsStack(state.redoStack, updater),
  };
}

/** Inserts an issue, pull-request, file, or session reference token at `pos`. */
export function insertForgeRefAt(
  state: OrderedDraftState,
  input: {
    readonly refId: string;
    readonly label: string;
    readonly kindTag: 'issue' | 'pr' | 'file' | 'session';
  },
  pos?: DraftPosition,
): OrderedDraftState {
  const { id, nextSeq } = nextId(state, 'ref');
  return insertPartAtPosition(
    { ...state, nextSeq },
    {
      id,
      kind: 'forge_ref',
      refId: input.refId,
      label: input.label,
      kindTag: input.kindTag,
    },
    pos,
  );
}

/**
 * Attaches a forge reference (a session, file, issue or PR) to the draft at `pos`, the caret,
 * so it sits inline in the text like any other chip; with no `pos` it goes at the end.
 * Attaching the same `refId` twice is a no-op.
 */
export function attachForgeRef(
  state: OrderedDraftState,
  input: {
    readonly refId: string;
    readonly label: string;
    readonly kindTag: 'issue' | 'pr' | 'file' | 'session';
  },
  pos?: DraftPosition,
): OrderedDraftState {
  if (state.parts.some((part) => part.kind === 'forge_ref' && part.refId === input.refId)) {
    return state;
  }
  return insertForgeRefAt(state, input, pos);
}

/**
 * Replaces the draft's parts with what the inline editor now shows (text typed between chips,
 * chips deleted with Backspace) and pushes one undo step. Text runs keep their ids in order;
 * a text part with an empty id gets a fresh one. Returns `state` unchanged when nothing differs.
 */
export function replaceDraftParts(
  state: OrderedDraftState,
  parts: readonly DraftPart[],
): OrderedDraftState {
  const normalized = normalizeParts(parts, state.nextSeq);
  const same =
    normalized.parts.length === state.parts.length &&
    normalized.parts.every((part, i) => {
      const prev = state.parts[i];
      if (!prev || prev.kind !== part.kind) return false;
      if (part.kind === 'text') return prev.kind === 'text' && prev.text === part.text;
      return prev.id === part.id;
    });
  if (same) return state;
  return pushUndoSnapshot(state, normalized.parts, normalized.nextSeq);
}

/** Adds an annotation chip at `pos`, the caret; the same annotation twice is a no-op. */
export function insertAnnotationAt(
  state: OrderedDraftState,
  annotation: BrowserAnnotationAttachment,
  pos?: DraftPosition,
): OrderedDraftState {
  if (draftAnnotations(state).some((part) => part.annotation.id === annotation.id)) return state;
  return insertPartAtPosition(
    state,
    { id: annotation.id, kind: 'browser_annotation', annotation },
    pos,
  );
}

/** Changes an annotation's comment, as one undo step. */
export function setAnnotationComment(
  state: OrderedDraftState,
  partId: string,
  comment: string,
): OrderedDraftState {
  const current = draftAnnotations(state).find((part) => part.id === partId);
  if (!current || current.annotation.comment === comment) return state;
  const parts = state.parts.map((part) =>
    part === current ? { ...current, annotation: { ...current.annotation, comment } } : part,
  );
  return pushUndoSnapshot(state, parts, state.nextSeq);
}

/** Annotation chips of a draft, in order. */
export function draftAnnotations(state: OrderedDraftState): readonly AnnotationDraftPart[] {
  return state.parts.filter((p): p is AnnotationDraftPart => p.kind === 'browser_annotation');
}

/** The draft's attachments (forge references), in the order they were attached. */
export function draftAttachments(
  state: OrderedDraftState,
): ReadonlyArray<Extract<DraftPart, { kind: 'forge_ref' }>> {
  return state.parts.filter(
    (part): part is Extract<DraftPart, { kind: 'forge_ref' }> => part.kind === 'forge_ref',
  );
}

/**
 * Replaces `[start, end)` of the text part at `partIndex` (the typed `@exp` trigger) with an
 * atomic mention pill, splitting the text around it. A trailing space follows the pill so typing
 * continues naturally.
 */
export function insertMentionAt(
  state: OrderedDraftState,
  range: { readonly partIndex: number; readonly start: number; readonly end: number },
  mention: Omit<MentionDraftPart, 'id' | 'kind'>,
): OrderedDraftState {
  const target = state.parts[range.partIndex];
  const { id: seqId, nextSeq } = nextId(state, 'mention');
  mentionInstanceSeq += 1;
  const id = `${seqId}.${mentionInstanceSeq.toString(36)}`;
  const pill: MentionDraftPart = { id, kind: 'mention', ...mention };
  if (!target || target.kind !== 'text') {
    return insertPartAtPosition({ ...state, nextSeq }, pill, {
      partIndex: range.partIndex,
      offset: 0,
    });
  }
  const start = Math.max(0, Math.min(range.start, target.text.length));
  const end = Math.max(start, Math.min(range.end, target.text.length));
  let seq = nextSeq;
  const before = target.text.slice(0, start);
  const after = target.text.slice(end);
  const replacement: DraftPart[] = [];
  if (before) replacement.push({ id: target.id, kind: 'text', text: before });
  replacement.push(pill);
  replacement.push({
    id: before ? `text-${seq++}` : target.id,
    kind: 'text',
    text: after.startsWith(' ') ? after : ` ${after}`,
  });
  const parts = [...state.parts];
  parts.splice(range.partIndex, 1, ...replacement);
  return pushUndoSnapshot(state, parts, seq);
}

/**
 * Replaces the draft's text with `text` (one leading text part) and keeps every non-text part
 * (images, forge refs, mention pills) in order after it. Pushes an undo step.
 */
export function replaceDraftText(state: OrderedDraftState, text: string): OrderedDraftState {
  const kept = state.parts.filter((p) => p.kind !== 'text');
  if (kept.length === 0)
    return pushUndoSnapshot(
      state,
      text ? [{ id: `text-${state.nextSeq}`, kind: 'text', text }] : [],
      state.nextSeq + 1,
    );
  const { id, nextSeq } = nextId(state, 'text');
  const parts: DraftPart[] = text ? [{ id, kind: 'text', text }, ...kept] : kept;
  return pushUndoSnapshot(state, parts, nextSeq);
}

/** Records the engine's resolution of a pill (token count, masked-secret count, content). */
export function setMentionResolution(
  state: OrderedDraftState,
  partId: string,
  resolution: {
    readonly tokenCount: number;
    readonly secretWarnings: number;
    readonly content?: string;
    readonly preview?: MentionDraftPart['preview'];
    readonly github?: GithubSource;
  },
): OrderedDraftState {
  let changed = false;
  const updater = (part: DraftPart): DraftPart => {
    if (part.id !== partId || part.kind !== 'mention') return part;
    changed = true;
    return {
      ...part,
      tokenCount: resolution.tokenCount,
      secretWarnings: resolution.secretWarnings,
      ...(resolution.content !== undefined ? { content: resolution.content } : {}),
      ...(resolution.preview ? { preview: resolution.preview } : {}),
      ...(resolution.github ? { github: resolution.github } : {}),
    };
  };
  const parts = state.parts.map(updater);
  // Resolution is metadata, not an edit: no undo snapshot. Copies of the same pill in the undo
  // and redo history get it too, so undo or redo never brings the pill back without its content
  // (a terminal capture can't be taken again later).
  const undoStack = mapPartsStack(state.undoStack, updater);
  const redoStack = mapPartsStack(state.redoStack, updater);
  return changed ? { ...state, parts, undoStack, redoStack } : state;
}

/**
 * Unwraps a mention pill back into raw `ref` text merged with its neighbours (`Backspace` on a
 * pill). Returns the new state and the caret position at the end of the unwrapped text.
 */
export function unwrapMentionPart(
  state: OrderedDraftState,
  partId: string,
): { readonly state: OrderedDraftState; readonly caret: DraftPosition | null } {
  const index = state.parts.findIndex((p) => p.id === partId);
  const found = state.parts[index];
  if (!found || found.kind !== 'mention') return { state, caret: null };
  const part = currentMention(found);
  const prev = state.parts[index - 1];
  const next = state.parts[index + 1];
  const prevText = prev?.kind === 'text' ? prev.text : '';
  const nextText = next?.kind === 'text' ? next.text : '';
  const start = prev?.kind === 'text' ? index - 1 : index;
  const count = 1 + (prev?.kind === 'text' ? 1 : 0) + (next?.kind === 'text' ? 1 : 0);
  const mergedId = prev?.kind === 'text' ? prev.id : next?.kind === 'text' ? next.id : part.id;
  const parts = [...state.parts];
  parts.splice(start, count, {
    id: mergedId,
    kind: 'text',
    text: `${prevText}${part.ref}${nextText}`,
  });
  return {
    state: pushUndoSnapshot(state, parts, state.nextSeq),
    caret: { partIndex: start, offset: prevText.length + part.ref.length },
  };
}

/** A chip as today's grammar writes it; one from an older draft or chat may hold `!file:…` or `#thread:…`. */
export const currentMention = (part: MentionDraftPart): MentionDraftPart => ({
  ...part,
  prefix: composerPrefixForKind(part.mentionKind),
  ref: canonicalComposerRef(part.ref, part.mentionKind),
});

/** Mention pills of a draft, in order. */
export function draftMentions(state: OrderedDraftState): readonly MentionDraftPart[] {
  return state.parts.filter((p): p is MentionDraftPart => p.kind === 'mention');
}

/** Removes any part by ID and coalesces adjacent text parts cleanly. */
export function removePart(state: OrderedDraftState, partId: string): OrderedDraftState {
  const filtered = state.parts.filter((part) => part.id !== partId);
  if (filtered.length === state.parts.length) {
    return state;
  }
  return pushUndoSnapshot(state, filtered, state.nextSeq);
}

export function canUndo(state: OrderedDraftState): boolean {
  return state.undoStack.length > 0;
}

export function canRedo(state: OrderedDraftState): boolean {
  return state.redoStack.length > 0;
}

export function undo(state: OrderedDraftState): OrderedDraftState {
  const previous = state.undoStack[state.undoStack.length - 1];
  if (!previous) {
    return state;
  }
  return {
    ...state,
    parts: previous,
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [state.parts, ...state.redoStack],
  };
}

export function redo(state: OrderedDraftState): OrderedDraftState {
  const [next, ...rest] = state.redoStack;
  if (!next) {
    return state;
  }
  return {
    ...state,
    parts: next,
    undoStack: [...state.undoStack, state.parts],
    redoStack: rest,
  };
}

export function hasPendingOrFailedImages(state: OrderedDraftState): boolean {
  return state.parts.some(
    (part) => part.kind === 'image' && (part.status === 'pending' || part.status === 'error'),
  );
}

/** Whether the draft has text, a mention or an annotation's note, not only attachments. */
export function draftHasWords(state: OrderedDraftState): boolean {
  return state.parts.some(
    (p) =>
      p.kind === 'mention' ||
      (p.kind === 'text' && p.text.trim()) ||
      (p.kind === 'browser_annotation' && p.annotation.comment.trim()),
  );
}

export function canSendDraft(state: OrderedDraftState): boolean {
  if (hasPendingOrFailedImages(state)) {
    return false;
  }
  return state.parts.some((part) => {
    if (part.kind === 'text') {
      return part.text.trim().length > 0;
    }
    return true;
  });
}

/** How a part reads in the prompt's text. */
function partText(part: DraftPart): string {
  if (part.kind === 'text') return part.text;
  if (part.kind === 'image') return `[image: ${part.label}]`;
  if (part.kind === 'mention') return part.ref;
  if (part.kind === 'browser_annotation') return annotationToken(part.annotation);
  return `[${part.kindTag} ${part.refId}: ${part.label}]`;
}

/** The draft as one text, and where its chips are in it. */
export function joinedDraft(state: OrderedDraftState): { text: string; chips: TextRange[] } {
  let text = '';
  const chips: TextRange[] = [];
  for (const part of state.parts) {
    const start = text.length;
    text += partText(part);
    if (part.kind !== 'text') chips.push([start, text.length]);
  }
  return { text, chips };
}

/** The parts as they are sent: a `\` that only kept a trigger from acting while typing is gone. */
function sentParts(state: OrderedDraftState): readonly DraftPart[] {
  const { text, chips } = joinedDraft(state);
  const points = composerUnescapePoints(text, chips);
  if (points.length === 0) return state.parts;
  let at = 0;
  return state.parts.map((part) => {
    const start = at;
    at += partText(part).length;
    return part.kind === 'text' ? { ...part, text: unescapeAt(text, points, start, at) } : part;
  });
}

/**
 * Plain prompt for the user turn. Mention pills stay inline as their raw `ref` and are also
 * serialized into the user turn envelope (`<delegation_target>`, `<active_skill>`,
 * `<attached_context>`) ahead of the text; nothing goes into the system prompt.
 */
export function toPlainPrompt(state: OrderedDraftState): string {
  const prompt = sentParts(state).map(partText).join('').trim();
  if (!prompt) return prompt;
  // With no mentions this is the prompt itself, unless it starts like an envelope: then it is
  // marked as plain text so the engine and the timeline never read it as attachments.
  // Attachment content is trimmed here, largest first, so the turn fits `thread.send`'s byte
  // limit before it leaves (bare refs are kept when nothing else fits); the text is never cut.
  const pills = state.parts.flatMap((part): EnvelopePillInput[] => {
    if (part.kind === 'browser_annotation') {
      return [
        {
          prefix: '@',
          kind: 'browser',
          ref: annotationRef(part.annotation.id),
          label: annotationLabel(part.annotation),
          content: formatBrowserAnnotation(part.annotation),
        },
      ];
    }
    if (part.kind !== 'mention') return [];
    return [
      {
        prefix: part.prefix,
        kind: part.mentionKind,
        ref: part.ref,
        label: part.label,
        ...(part.tokenCount !== undefined ? { tokenCount: part.tokenCount } : {}),
        ...(part.content !== undefined ? { content: part.content } : {}),
      },
    ];
  });
  return serializeUserTurnEnvelope({
    prompt,
    pills: fitEnvelopeToBytes(prompt, pills, USER_TURN_PROMPT_MAX_BYTES),
  });
}

/**
 * Identity of the words of a mid-stream send (text parts and mention pills by id and ref), without
 * resolution metadata: a pill that resolves after the send snapshot still counts as the same draft,
 * while a real edit (typed text, an added or removed pill) does not.
 */
export function midStreamDraftIdentity(state: OrderedDraftState): string {
  // Attachments are excluded and the text around them coalesced: an image inserted mid-text splits
  // one text part in two without changing what was sent.
  const entries: Array<[string, ...string[]]> = [];
  for (const p of state.parts) {
    if (p.kind === 'text') {
      const last = entries.at(-1);
      if (last?.[0] === 't') last[1] = `${last[1] ?? ''}${p.text}`;
      else entries.push(['t', p.text]);
    } else if (p.kind === 'mention') {
      entries.push(['m', p.id, p.ref]);
    }
  }
  return JSON.stringify(entries);
}

/** Name for a session started by this draft: the words, else what is attached. */
export function draftTitle(state: OrderedDraftState): string {
  const words = sentParts(state)
    .map((p) => {
      if (p.kind === 'text') return p.text;
      // Who or what works on it keeps its sign; a file, a session or a pull request reads by its name.
      if (p.kind === 'mention')
        return `${['agent', 'harness', 'skill'].includes(p.mentionKind) ? p.prefix : ''}${p.label}`;
      return p.kind === 'browser_annotation' ? ` ${p.annotation.comment} ` : ' ';
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  const labels = state.parts.map((p) =>
    p.kind === 'browser_annotation' ? annotationLabel(p.annotation) : 'label' in p ? p.label : '',
  );
  return words || labels.join(', ');
}

export function toWireParts(state: OrderedDraftState): WireMessagePartDescriptor[] {
  if (hasPendingOrFailedImages(state)) {
    throw new Error('draft_has_incomplete_images');
  }
  const descriptors: WireMessagePartDescriptor[] = [];
  let caret = 0;

  for (const part of sentParts(state)) {
    if (part.kind === 'text') {
      if (part.text.length > 0) {
        descriptors.push({ kind: 'text', text: part.text });
        caret += part.text.length;
      }
      continue;
    }
    if (part.kind === 'image') {
      if (!part.digest || !part.mediaType || !part.width || !part.height) {
        throw new Error('draft_image_missing_metadata');
      }
      descriptors.push({
        kind: 'image',
        digest: part.digest,
        mediaType: part.mediaType,
        width: part.width,
        height: part.height,
        label: part.label,
      });
      caret += `[image: ${part.label}]`.length;
      continue;
    }
    if (part.kind === 'mention') {
      // Display text only; the envelope rides in the prompt.
      descriptors.push({ kind: 'text', text: part.ref });
      caret += part.ref.length;
      continue;
    }
    if (part.kind === 'browser_annotation') {
      const { screenshot, id } = part.annotation;
      const token = annotationToken(part.annotation);
      const label = annotationImageLabel(id);
      descriptors.push({ kind: 'text', text: token }, { kind: 'image', ...screenshot, label });
      caret += token.length;
      continue;
    }
    if (part.kindTag === 'issue' || part.kindTag === 'pr') {
      descriptors.push({
        kind: 'forge_ref',
        refId: part.refId,
        label: part.label,
        resourceKind: part.kindTag,
        caret,
      });
    } else {
      descriptors.push({
        kind: 'text',
        text: `[${part.kindTag} ${part.refId}: ${part.label}]`,
      });
    }
    caret += `[${part.kindTag} ${part.refId}: ${part.label}]`.length;
  }

  return descriptors;
}
