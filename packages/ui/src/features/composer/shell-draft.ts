import {
  decodeComposerRefArg,
  fileRefPath,
  parseComposerRef,
  parseShellSubmission,
} from '@usagii/shared';
import type { DraftPart, OrderedDraftState } from '../../lib/ordered-draft';

/** A path as one word of a shell line. */
const shellWord = (path: string): string => {
  if (/^[\w./\\:@+-]+$/.test(path)) return path;
  return /^[\w ./\\:@+-]+$/.test(path) ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`;
};

/** The path of a file or folder chip, which stands for that path in a shell line. */
function pathOf(part: DraftPart): string | null {
  if (part.kind !== 'mention') return null;
  if (part.mentionKind === 'file') return fileRefPath(part.ref);
  const arg = part.mentionKind === 'folder' ? parseComposerRef(part.ref)?.arg : undefined;
  return arg === undefined ? null : decodeComposerRefArg(arg);
}

/**
 * The shell command a draft asks for: a single line that starts with an unescaped `!`. A file or folder chip in it
 * is its path; other attachments don't belong to the command. `null` when the draft is a message.
 */
export function draftShellCommand(draft: OrderedDraftState): { readonly command: string } | null {
  if (draft.parts[0]?.kind !== 'text') return null;
  const line = draft.parts
    .map((part) => {
      if (part.kind === 'text') return part.text;
      const path = pathOf(part);
      return path === null ? '' : shellWord(path);
    })
    .join('');
  return parseShellSubmission(line);
}

/** What stays in the draft once its shell command ran: images and other attachments. */
export const withoutShellCommand = (parts: readonly DraftPart[]): readonly DraftPart[] =>
  parts.filter((part) => part.kind !== 'text' && pathOf(part) === null);
