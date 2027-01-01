export interface CommandPart {
  readonly text: string;
  readonly kind?: 'program' | 'flag' | 'string' | 'variable' | 'operator';
}

const PART_RE = /\s+|"[^"]*"?|'[^']*'?|\|\||&&|[|;<>]+|[^\s"'|;<>]+/g;

/** Splits a shell command into the parts that get their own colour. Joined, the parts are the command again. */
export function commandParts(command: string): CommandPart[] {
  const parts: CommandPart[] = [];
  let programNext = true;
  for (const [text] of command.matchAll(PART_RE)) {
    if (/^\s/.test(text)) {
      parts.push({ text });
      if (text.includes('\n')) programNext = true;
    } else if (/^(?:\|\||&&|[|;<>]+)$/.test(text)) {
      parts.push({ text, kind: 'operator' });
      programNext = !/[<>]/.test(text);
    } else if (/^["']/.test(text)) {
      parts.push({ text, kind: 'string' });
      programNext = false;
    } else if (text.startsWith('$')) {
      parts.push({ text, kind: 'variable' });
      programNext = false;
    } else if (programNext) {
      parts.push({ text, kind: 'program' });
      programNext = false;
    } else {
      parts.push(/^--?[A-Za-z]/.test(text) ? { text, kind: 'flag' } : { text });
    }
  }
  return parts;
}
