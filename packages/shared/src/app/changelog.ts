import type { UpdateNote, UpdateRelease } from './updates';

type NoteKind = 'added' | 'improved' | 'fixed';
type Notes = Pick<UpdateRelease, NoteKind>;

/** Which list a heading's notes belong to; `null` for sections that aren't notes. */
function kindOf(heading: string): NoteKind | null {
  if (/contributor|full changelog/i.test(heading)) return null;
  if (/fix|bug/i.test(heading)) return 'fixed';
  if (/new|add|feature/i.test(heading)) return 'added';
  return 'improved';
}

const plain = (text: string): string =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|`)(.+?)\1/g, '$2')
    .trim();

/** A bullet that starts with bold text has a title; the rest is its description. */
function noteOf(bullet: string): UpdateNote | null {
  const line = bullet.replace(/\s+by @\S+ in https?:\/\/\S+$/, '');
  const titled = /^\*\*(.+?)\*\*[\s:.-]*(.+)$/.exec(line);
  const text = plain(titled?.[2] ?? line).slice(0, 280);
  if (!text) return null;
  const title = titled
    ? plain(titled[1] ?? '')
        .replace(/[.:]$/, '')
        .slice(0, 120)
    : '';
  return title ? { title, text } : { text };
}

/** Turns one version's Markdown into the notes the app shows: a list per heading, one note per bullet. */
export function parseReleaseNotes(body: string): Notes {
  const notes: Record<NoteKind, UpdateNote[]> = { added: [], improved: [], fixed: [] };
  let kind: NoteKind | null = 'improved';
  let bullet: string | null = null;
  const end = (): void => {
    const note = bullet === null || kind === null ? null : noteOf(bullet);
    if (note && kind && notes[kind].length < 32) notes[kind].push(note);
    bullet = null;
  };
  for (const line of body.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const start = /^\s*[-*]\s+(.+)$/.exec(line);
    // An indented line goes on with the bullet above it.
    if (!heading && !start && bullet !== null && /^\s+\S/.test(line)) {
      bullet += ` ${line.trim()}`;
      continue;
    }
    end();
    if (heading) kind = kindOf(heading[1] ?? '');
    else if (start) bullet = start[1] ?? '';
  }
  end();
  return Object.fromEntries(Object.entries(notes).filter(([, list]) => list.length > 0));
}

/** The versions in `CHANGELOG.md`, newest first: `## 1.2.0 - 2026-12-24`. `## Unreleased` is left out. */
export function parseChangelog(text: string): readonly {
  readonly release: UpdateRelease;
  /** The Markdown below the heading. */
  readonly body: string;
}[] {
  return text
    .split(/^## /m)
    .slice(1)
    .flatMap((section) => {
      const [heading = '', ...lines] = section.split(/\r?\n/);
      const match = /^v?(\d+\.\d+\.\d+\S*)\s+-\s+(\d{4}-\d{2}-\d{2})\s*$/.exec(heading);
      if (!match?.[1] || !match[2]) return [];
      const body = lines.join('\n').trim();
      return [{ release: { version: match[1], date: match[2], ...parseReleaseNotes(body) }, body }];
    });
}
