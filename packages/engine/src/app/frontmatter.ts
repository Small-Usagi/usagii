const FRONTMATTER = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/;
/** A value that is safe on one frontmatter line; everything else becomes a `|` block. */
const PLAIN_VALUE = /^[A-Za-z0-9][^\r\n]*$/;

/** The lines of one text field: `key: value`, or a `|` block when the value needs one. */
export function textField(key: string, value: string): string[] {
  const clean = value.replace(/\r\n/g, '\n');
  if (
    PLAIN_VALUE.test(clean) &&
    !clean.endsWith(' ') &&
    !clean.endsWith(':') &&
    !clean.includes(': ') &&
    !clean.includes(' #')
  ) {
    return [`${key}: ${clean}`];
  }
  return [`${key}: |`, ...clean.split('\n').map((line) => (line === '' ? '' : `  ${line}`))];
}

/**
 * @primitive editFrontmatter
 * @invariants
 * - Replaces only the fields named in `fields` (an empty list removes one) and keeps every other line, such as
 *   `allowed-tools` or `arguments`, as it was. Named fields come first, in the given order.
 * - The body stays as it is unless `body` is given. Line endings of an edited file become `\n`.
 * @consumers `skills.ts`, `commands.ts`
 */
export function editFrontmatter(
  raw: string,
  fields: Readonly<Record<string, readonly string[]>>,
  body?: string,
): string {
  const text = raw.replace(/\r\n/g, '\n');
  const match = FRONTMATTER.exec(text);
  const kept: string[] = [];
  let skipping = false;
  for (const line of match?.[1]?.split('\n') ?? []) {
    if (skipping && (line.trim() === '' || /^[ \t]/.test(line))) continue;
    const key = /^([A-Za-z0-9_-]+)[ \t]*:/.exec(line)?.[1]?.toLowerCase();
    skipping = key !== undefined && Object.hasOwn(fields, key);
    if (!skipping) kept.push(line);
  }
  const front = [...Object.values(fields).flat(), ...kept];
  const rest = body === undefined ? text.slice(match?.[0].length ?? 0) : `${body.trim()}\n`;
  return `---\n${front.map((line) => `${line}\n`).join('')}---\n${rest}`;
}
