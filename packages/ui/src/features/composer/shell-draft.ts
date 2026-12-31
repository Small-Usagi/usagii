import {
  decodeComposerRefArg,
  fileRefPath,
  parseComposerRef,
  parseShellSubmission,
} from '@usagii/shared';
import type { DraftPart, OrderedDraftState } from '../../lib/ordered-draft';
import type { ShellFamily, ShellLine } from '../../lib/shell-line';

/** Quote marks PowerShell reads as a single quote. */
const POWERSHELL_QUOTES = /['\u2018\u2019\u201a\u201b]/g;

/**
 * A path as one word of a shell line, so that nothing in a file's name runs. `null` when this shell has no safe way
 * to write it: a control character acts on the terminal even inside quotes, and cmd fills in `%NAME%` there.
 */
export function shellWord(name: string, shell: ShellFamily): string | null {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return null;
  // A name that starts with a dash would be read as an option.
  const path = name.startsWith('-') ? `./${name}` : name;
  // cmd reads `/x` as a switch unless it is quoted.
  if (/^[\w./:+][\w./:@+-]*$/.test(path) && (shell !== 'cmd' || !path.includes('/'))) return path;
  // These mean the same in double quotes everywhere.
  if (/^[\w ./:@+-]+$/.test(path)) return `"${path}"`;
  if (shell === 'powershell') return `'${path.replace(POWERSHELL_QUOTES, '$&$&')}'`;
  if (shell === 'cmd') return /["%]/.test(path) ? null : `"${path}"`;
  // A backslash stands outside the quotes, because fish reads one inside them.
  return shell === 'posix' ? `'${path.replace(/['\\]/g, "'\\$&'")}'` : null;
}

/** The path of a file or folder chip, which stands for that path in a shell line. */
function pathOf(part: DraftPart): string | null {
  if (part.kind !== 'mention') return null;
  if (part.mentionKind === 'file') return fileRefPath(part.ref);
  const arg = part.mentionKind === 'folder' ? parseComposerRef(part.ref)?.arg : undefined;
  return arg === undefined ? null : decodeComposerRefArg(arg);
}

/**
 * The shell command a draft asks for: a single line that starts with an unescaped `!`. A file or folder chip in it
 * is its path, quoted for the shell it goes to; other attachments don't belong to the command. `null` when the draft
 * is a message.
 */
export function draftShellCommand(draft: OrderedDraftState): ShellLine | null {
  if (draft.parts[0]?.kind !== 'text') return null;
  const written = (word: (path: string) => string): string =>
    draft.parts
      .map((part) => {
        if (part.kind === 'text') return part.text;
        const path = pathOf(part);
        return path === null ? '' : word(path);
      })
      .join('');
  // Whether it is a command depends on what was typed, never on a file's name.
  if (parseShellSubmission(written(() => 'x')) === null) return null;
  return (shell) => {
    let safe = true;
    const line = written((path) => {
      const word = shellWord(path, shell);
      safe &&= word !== null;
      return word ?? '';
    });
    return safe ? (parseShellSubmission(line)?.command ?? null) : null;
  };
}

/** What stays in the draft once its shell command ran: images and other attachments. */
export const withoutShellCommand = (parts: readonly DraftPart[]): readonly DraftPart[] =>
  parts.filter((part) => part.kind !== 'text' && pathOf(part) === null);
