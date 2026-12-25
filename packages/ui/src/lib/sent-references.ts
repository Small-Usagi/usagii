import { decodeComposerRefArg, parseUserTurnEnvelope } from '@usagii/shared';
import { githubRefLabel } from './github-attach';

/** Something that went along with a message, under the name a person knows it by. */
export interface SentReference {
  /** `thread`, `file`, `agent`, … */
  readonly kind: string;
  /** Empty for a session whose name was not sent along. */
  readonly label: string;
}

/** The part of a reference after its colon, readable: `src/a b.ts` of `!file:src/a%20b.ts`. */
export function referenceTarget(ref: string): string {
  const colon = ref.indexOf(':');
  return colon < 0 ? '' : decodeComposerRefArg(ref.slice(colon + 1));
}

function nameOf(ref: { ref: string; kind: string; label?: string }): string {
  if (ref.label && ref.label !== ref.ref) return ref.label;
  if (ref.kind === 'thread') return '';
  if (ref.kind === 'pr' || ref.kind === 'issue') return githubRefLabel(referenceTarget(ref.ref));
  return referenceTarget(ref.ref) || ref.ref.slice(1);
}

/** What went along with a message, by the reference that stands for it in the text. */
export function sentReferences(prompt: string): ReadonlyMap<string, SentReference> {
  return new Map(
    parseUserTurnEnvelope(prompt)
      // An annotation has its own marker in the text.
      .refs.filter((ref) => ref.kind !== 'browser')
      .map((ref) => [ref.ref, { kind: ref.kind, label: nameOf(ref) }]),
  );
}

/**
 * Regex source that finds these references in a text, or `null` without any. A longer reference that
 * starts the same (`!pr:12` for `!pr:1`) is not one of them.
 */
export function referencePattern(refs: Iterable<string>): string | null {
  const escaped = [...refs]
    .sort((a, b) => b.length - a.length)
    .map((ref) => ref.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'));
  return escaped.length > 0 ? `(?<![\\w/])(?:${escaped.join('|')})(?![\\w/-])` : null;
}

/** The words of a message, with the name of each thing that went along instead of its reference. */
export function promptWithNames(prompt: string): string {
  const refs = sentReferences(prompt);
  const text = parseUserTurnEnvelope(prompt).prompt;
  const pattern = referencePattern(refs.keys());
  return pattern
    ? text.replace(new RegExp(pattern, 'g'), (ref) => refs.get(ref)?.label || ref)
    : text;
}
