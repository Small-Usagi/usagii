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

/** Linear-time replacement for `[label](url)` -> `label`. */
function stripMarkdownLinks(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('[', i);
    if (open === -1) {
      out += text.slice(i);
      break;
    }
    const mid = text.indexOf('](', open + 1);
    if (mid === -1) {
      out += text.slice(i);
      break;
    }
    const label = text.slice(open + 1, mid);
    const close = text.indexOf(')', mid + 2);
    if (close === -1 || label.length === 0 || label.includes(']')) {
      out += text.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    out += text.slice(i, open) + label;
    i = close + 1;
  }
  return out;
}

/** Linear-time removal of simple inline markers (`**`, `__`, `*`, `` ` ``). */
function stripInlineMarkers(text: string): string {
  let result = stripMarkdownLinks(text);
  for (const marker of ['**', '__', '*', '`']) {
    let next = '';
    let i = 0;
    while (i < result.length) {
      const start = result.indexOf(marker, i);
      if (start === -1) {
        next += result.slice(i);
        break;
      }
      const end = result.indexOf(marker, start + marker.length);
      if (end === -1 || end === start + marker.length) {
        next += result.slice(i, start + marker.length);
        i = start + marker.length;
        continue;
      }
      next += result.slice(i, start) + result.slice(start + marker.length, end);
      i = end + marker.length;
    }
    result = next;
  }
  return result.trim();
}

const plain = (text: string): string => stripInlineMarkers(text);

/** Removes trailing ` by @user in https://...` attribution from a release bullet. */
function stripAttribution(bullet: string): string {
  const marker = ' by @';
  const idx = bullet.lastIndexOf(marker);
  if (idx === -1) return bullet;
  const tail = bullet.slice(idx + marker.length);
  const inIdx = tail.indexOf(' in http');
  if (inIdx <= 0) return bullet;
  const user = tail.slice(0, inIdx);
  if (/\s/.test(user)) return bullet;
  const rest = tail.slice(inIdx + 4);
  if (!/^https?:\/\/\S+$/.test(rest)) return bullet;
  return bullet.slice(0, idx).trimEnd();
}

/** A bullet that starts with bold text has a title; the rest is its description. */
function noteOf(bullet: string): UpdateNote | null {
  const line = stripAttribution(bullet);
  let titleRaw: string | null = null;
  let bodyRaw = line;
  if (line.startsWith('**')) {
    const close = line.indexOf('**', 2);
    if (close > 2) {
      let restStart = close + 2;
      while (restStart < line.length && ' \t:.-'.includes(line[restStart] ?? '')) {
        restStart += 1;
      }
      if (restStart < line.length) {
        titleRaw = line.slice(2, close);
        bodyRaw = line.slice(restStart);
      }
    }
  }
  const text = plain(bodyRaw).slice(0, 280);
  if (!text) return null;
  const title = titleRaw !== null ? plain(titleRaw).replace(/[.:]$/, '').slice(0, 120) : '';
  return title ? { title, text } : { text };
}

/** Parses a Markdown heading line (`#`..`######` followed by whitespace and text). */
function parseHeading(line: string): string | null {
  let hashes = 0;
  while (hashes < line.length && hashes < 7 && line[hashes] === '#') hashes += 1;
  if (hashes === 0 || hashes > 6) return null;
  const after = line[hashes];
  if (after !== ' ' && after !== '\t') return null;
  const text = line.slice(hashes + 1).trimStart();
  return text.length > 0 ? text : null;
}

/** Parses a Markdown unordered bullet line (`- ` or `* ` after optional indentation). */
function parseBulletStart(line: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('- ') && !trimmed.startsWith('* ')) return null;
  const text = trimmed.slice(2).trimStart();
  return text.length > 0 ? text : null;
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
    const heading = parseHeading(line);
    const start = heading === null ? parseBulletStart(line) : null;
    // An indented line goes on with the bullet above it.
    if (heading === null && start === null && bullet !== null && /^\s+\S/.test(line)) {
      bullet += ` ${line.trim()}`;
      continue;
    }
    end();
    if (heading !== null) kind = kindOf(heading);
    else if (start !== null) bullet = start;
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
      const trimmedHeading = heading.trim();
      const sepIdx = trimmedHeading.indexOf(' - ');
      if (sepIdx === -1) return [];
      const versionPart = trimmedHeading.slice(0, sepIdx).trim();
      const datePart = trimmedHeading.slice(sepIdx + 3).trim();
      const version = versionPart.startsWith('v') ? versionPart.slice(1) : versionPart;
      if (!/^\d+\.\d+\.\d+\S*$/.test(version) || !/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
        return [];
      }
      const body = lines.join('\n').trim();
      return [{ release: { version, date: datePart, ...parseReleaseNotes(body) }, body }];
    });
}
