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
  if (shell === 'powershell') {
    // A `.cmd` script, such as npm's, gets the name from cmd: bare when it has no space, and `%NAME%` filled in.
    if (/["%]/.test(path) || (/[&|<>^]/.test(path) && !path.includes(' '))) return null;
    return `'${path.replace(POWERSHELL_QUOTES, '$&$&')}'`;
  }
  if (shell === 'cmd') return /["%]/.test(path) ? null : `"${path}"`;
  // A backslash stands outside the quotes, because fish reads one inside them.
  return shell === 'posix' ? `'${path.replace(/['\\]/g, "'\\$&'")}'` : null;
}

/**
 * Whether a quoted word may follow this typed text: outside any quotes the person opened, where a shell would read the
 * word's own quotes as text and act on what is in the name. Only plain, closed quotes are followed; a text with
 * anything trickier in it says no.
 */
function takesQuotedWord(before: string, shell: ShellFamily): boolean {
  // After `--%` PowerShell passes the quotes on as text, so cmd would act on what is in the name.
  if (shell === 'powershell' && before.includes('--%')) return false;
  if (/\(\(|\$\[|<</.test(before)) return false;
  // Quotes start afresh inside `"$(…"`, so these two would not be a pair; and `${` reads up to its `}`.
  if (/"[^"]*\$[({][^"]*"|\$\{[^}]*$/.test(before)) return false;
  return /^(?:[^'"`\\^\u2018-\u201f]|[\\^](?!['"`\\^\u2018-\u201f]|$)|'[^'"`\\\u2018-\u201f]*'|"[^'"`\\\u2018-\u201f]*")*$/.test(
    before,
  );
}

/**
 * Whether the typed text ends inside quotes the person opened. The space that follows a chip would become part of the
 * name there. Quotes start afresh inside `$(…`. Nothing in a plain name can run, so a line with quoting this does not
 * follow is left to the shell.
 */
function endsInQuotes(before: string, shell: ShellFamily): boolean {
  if (shell === 'posix' && /`|\$'|\bcase\b/.test(before)) return false;
  const escapeSign = shell === 'powershell' ? '`' : shell === 'cmd' ? '^' : '\\';
  /** The quotes and brackets that are open, innermost last. */
  const open: string[] = [];
  for (let i = 0; i < before.length; i += 1) {
    const ch = before.charAt(i);
    const inner = open.at(-1);
    if (inner === "'") {
      if (ch === "'") open.pop();
    } else if (ch === escapeSign && !(shell === 'cmd' && inner === '"')) {
      i += 1;
    } else if (ch === '"') {
      if (inner === '"') open.pop();
      else open.push(ch);
    } else if (ch === '(' && (inner !== '"' || before.charAt(i - 1) === '$')) {
      open.push(ch);
    } else if (ch === ')' && inner === '(') {
      open.pop();
    } else if (ch === "'" && inner !== '"' && shell !== 'cmd') {
      open.push(ch);
    }
  }
  return open.at(-1) === '"' || open.at(-1) === "'";
}

/** Whether `word`, from {@link shellWord}, names the same file after this typed text. */
const fitsAfter = (before: string, word: string, shell: ShellFamily): boolean =>
  /["']/.test(word) ? takesQuotedWord(before, shell) : !endsInQuotes(before, shell);

/** Why a file name can't stand in a shell line. */
export type ShellRefusalReason = 'hidden' | 'sign' | 'unknown' | 'quotes';

export interface ShellRefusal {
  /** The chip whose name it is. */
  readonly partId: string;
  readonly reason: ShellRefusalReason;
  /** With `sign`: the sign this shell acts on. */
  readonly sign?: string;
}

/** Why {@link shellWord} has no word for a name. */
function reasonOf(name: string, shell: ShellFamily): Omit<ShellRefusal, 'partId'> {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return { reason: 'hidden' };
  const sign = shell === 'unknown' ? null : (/["%]/.exec(name) ?? /[&|<>^]/.exec(name));
  return sign ? { reason: 'sign', sign: sign[0] } : { reason: 'unknown' };
}

/** The path of a file or folder chip, which stands for that path in a shell line. */
function pathOf(part: DraftPart): string | null {
  // From the file picker, or dropped on the box.
  if (part.kind === 'forge_ref' && part.kindTag === 'file') {
    return part.refId.startsWith('file:') ? part.refId.slice('file:'.length) : null;
  }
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
  const written = (word: (path: string, before: string) => string): string => {
    let line = '';
    // What the person typed, with a plain letter for each chip.
    let typed = '';
    for (const part of draft.parts) {
      const path = part.kind === 'text' ? null : pathOf(part);
      line += part.kind === 'text' ? part.text : path === null ? '' : word(path, typed);
      typed += part.kind === 'text' ? part.text : path === null ? '' : 'x';
    }
    return line;
  };
  // Whether it is a command depends on what was typed, never on a file's name.
  if (parseShellSubmission(written(() => 'x')) === null) return null;
  return (shell) => {
    let safe = true;
    const line = written((path, before) => {
      const word = shellWord(path, shell);
      safe &&= word !== null && fitsAfter(before, word, shell);
      return word ?? '';
    });
    return safe ? (parseShellSubmission(line)?.command ?? null) : null;
  };
}

/**
 * The first file in a `!cmd` that can't be written there, and why. Without a shell yet (`null`) only what no shell could
 * take counts.
 */
export function shellRefusal(
  draft: OrderedDraftState,
  shell: ShellFamily | null,
): ShellRefusal | null {
  if (draftShellCommand(draft) === null) return null;
  const refusedIn = (family: ShellFamily): ShellRefusal | null => {
    let typed = '';
    for (const part of draft.parts) {
      const path = part.kind === 'text' ? null : pathOf(part);
      if (path !== null) {
        const word = shellWord(path, family);
        if (word === null) return { partId: part.id, ...reasonOf(path, family) };
        if (!fitsAfter(typed, word, family)) return { partId: part.id, reason: 'quotes' };
      }
      typed += part.kind === 'text' ? part.text : path === null ? '' : 'x';
    }
    return null;
  };
  if (shell !== null) return refusedIn(shell);
  const everywhere = (['powershell', 'cmd', 'posix'] as const).map(refusedIn);
  return everywhere.includes(null) ? null : (everywhere.at(-1) ?? null);
}

/** A `!cmd` as a person reads it: what was typed, with the plain path for each file. Not for a shell. */
export const shellCommandText = (draft: OrderedDraftState): string =>
  draft.parts
    .map((part) => (part.kind === 'text' ? part.text : (pathOf(part) ?? '')))
    .join('')
    .trim();

/** What stays in the draft once its shell command ran: images and other attachments. */
export const withoutShellCommand = (parts: readonly DraftPart[]): readonly DraftPart[] =>
  parts.filter((part) => part.kind !== 'text' && pathOf(part) === null);
