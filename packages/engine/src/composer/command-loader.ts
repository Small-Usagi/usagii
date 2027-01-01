import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import {
  isAppGroup,
  itemGroupSchema,
  normalizeCommandTemplate,
  type SlashCommandArgument,
  type SlashCommandDef,
  type SlashCommandSource,
  SNIPPET_NAME_PATTERN,
  type Snippet,
  slashCommandDefSchema,
  snippetSchema,
} from '@usagii/shared';

/** Where custom `/commands` and saved workflows are read from. */
export interface CommandRootSpec {
  readonly dir: string;
  readonly source: Extract<SlashCommandSource, 'custom' | 'workflow'>;
}

export interface LoadCommandsOptions {
  readonly worktreeRoot?: string;
  readonly userHomeDir?: string;
  readonly extraRoots?: readonly CommandRootSpec[];
  readonly maxFileBytes?: number;
  /** Read the user's own roots too (default true); `false` lists one project only. */
  readonly includeUserRoots?: boolean;
}

/** A command with its file, from the project or home folder it is in. */
export interface LoadedSlashCommand extends SlashCommandDef {
  readonly file: string;
}

const DEFAULT_MAX_COMMAND_BYTES = 64 * 1024;
const MAX_COMMANDS = 512;
const MAX_DEPTH = 3;

/** Repo roots first (they win on a name clash), then the user's home roots. */
export function resolveCommandRoots(options: LoadCommandsOptions = {}): CommandRootSpec[] {
  const roots: CommandRootSpec[] = [];
  if (options.worktreeRoot) {
    roots.push({ dir: join(options.worktreeRoot, '.usagii', 'commands'), source: 'custom' });
    roots.push({ dir: join(options.worktreeRoot, '.usagii', 'workflows'), source: 'workflow' });
  }
  if (options.includeUserRoots !== false) {
    const home = options.userHomeDir ?? homedir();
    roots.push({ dir: join(home, '.usagii', 'commands'), source: 'custom' });
    roots.push({ dir: join(home, '.usagii', 'workflows'), source: 'workflow' });
  }
  return [...roots, ...(options.extraRoots ?? [])];
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Parses the small YAML frontmatter subset command files use:
 * `group: Name`, `description: …`, and `arguments:` as an inline list (`[file, focus]`), a block list of names
 * (`- file`) or a block list of maps (`- name: file` / `required: true` / `default: …`).
 */
export function parseCommandFrontmatter(raw: string): {
  readonly description?: string;
  readonly group?: string;
  readonly arguments: readonly SlashCommandArgument[];
  readonly body: string;
} {
  // Delimiters are whole `---` lines; the section between them may be empty (`---\n---\n`).
  const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!match) return { arguments: [], body: raw };
  const lines = (match[1] ?? '').split(/\r?\n/);
  let description: string | undefined;
  let group: string | undefined;
  const args: Array<{ name: string; description?: string; required?: boolean; default?: string }> =
    [];
  let inArgs = false;
  let block: string[] | null = null;
  let blockFolded = false;
  const flushBlock = (): void => {
    if (!block) return;
    const text = (blockFolded ? block.join(' ') : block.join('\n')).replace(/^\n+|\s+$/g, '');
    if (text) description = text;
    block = null;
    blockFolded = false;
  };
  for (const line of lines) {
    if (block) {
      if (line.trim() === '') {
        block.push('');
        continue;
      }
      const indented = /^[ \t]+(.*)$/.exec(line);
      if (indented) {
        block.push(indented[1] ?? '');
        continue;
      }
      flushBlock();
    }
    const top = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (top) {
      const key = top[1] ?? '';
      const value = top[2] ?? '';
      inArgs = false;
      if (key === 'description') {
        const marker = value.trim();
        if (marker === '|' || marker === '>') {
          block = [];
          blockFolded = marker === '>';
        } else {
          description = unquote(value);
        }
      }
      if (key === 'group') {
        const name = itemGroupSchema.safeParse(unquote(value));
        if (name.success && !isAppGroup(name.data)) group = name.data;
      }
      if (key === 'arguments' || key === 'args') {
        const inline = /^\[(.*)\]$/.exec(value.trim());
        if (inline) {
          for (const name of (inline[1] ?? '').split(',')) {
            const n = unquote(name);
            if (n) args.push({ name: n });
          }
        } else {
          inArgs = true;
        }
      }
      continue;
    }
    if (!inArgs) continue;
    const item = /^\s*-\s*(.*)$/.exec(line);
    if (item) {
      const rest = item[1] ?? '';
      const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(rest);
      if (kv && kv[1] === 'name') args.push({ name: unquote(kv[2] ?? '') });
      else if (!kv && rest.trim()) args.push({ name: unquote(rest) });
      continue;
    }
    const prop = /^\s+([A-Za-z_-]+):\s*(.*)$/.exec(line);
    const last = args.at(-1);
    if (prop && last) {
      const value = unquote(prop[2] ?? '');
      if (prop[1] === 'description') last.description = value;
      if (prop[1] === 'required') last.required = value === 'true';
      if (prop[1] === 'default') last.default = value;
    }
  }
  flushBlock();
  return {
    ...(description ? { description } : {}),
    ...(group ? { group } : {}),
    arguments: args.filter((a) => /^[A-Za-z][\w-]{0,63}$/.test(a.name)),
    body: raw.slice(match[0].length),
  };
}

function walkMarkdown(dir: string, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walkMarkdown(full, depth + 1));
    else if (st.isFile() && name.toLowerCase().endsWith('.md')) out.push(full);
  }
  return out;
}

/** One readable `*.md` file below a root. `parts` is its place there, without the extension; `path` as it is on disk. */
interface TemplateFile {
  readonly path: string;
  readonly parts: readonly string[];
  readonly raw: string;
}

/** The `*.md` files of one root, by name. One that is too large, unreadable or a link out of the root is left out. */
function* templateFiles(dir: string, maxBytes: number): Generator<TemplateFile> {
  let realRoot: string;
  try {
    realRoot = realpathSync(dir);
  } catch {
    return;
  }
  for (const file of walkMarkdown(realRoot)) {
    try {
      const real = realpathSync(file);
      if (!real.startsWith(realRoot + sep) || statSync(real).size > maxBytes) continue;
      const path = relative(realRoot, real).split(sep).join('/');
      const parts = path.replace(/\.md$/i, '').split('/');
      yield { path, parts, raw: readFileSync(real, 'utf8') };
    } catch {
      // Removed or unreadable since the folder was listed: keep discovering the rest.
    }
  }
}

/**
 * @primitive loadSlashCommands (custom `/commands` & saved workflows)
 * @invariants
 * - Reads `*.md` from `<worktree>/.usagii/{commands,workflows}` then `~/.usagii/{commands,workflows}`;
 *   nested folders namespace the command (`review/pr.md` -> `/review:pr`). Repo roots win a name clash.
 * - Every file is realpath-contained in its root, size-bounded and validated by
 *   `slashCommandDefSchema`; invalid files are skipped, never thrown.
 * - Frontmatter `arguments` become `argumentsSchema` (the composer's parameter bar). The older `$ARGUMENTS` and
 *   `$name` placeholders come back as `{{arguments}}` and `{{name}}`.
 * @consumers `ComposerMentionResolver` (`/` index), `packages/engine/test/composer-grammar-queue.test.ts`
 */
export function loadSlashCommands(options: LoadCommandsOptions = {}): LoadedSlashCommand[] {
  const byName = new Map<string, LoadedSlashCommand>();
  for (const root of resolveCommandRoots(options)) {
    for (const { path, parts, raw } of templateFiles(
      root.dir,
      options.maxFileBytes ?? DEFAULT_MAX_COMMAND_BYTES,
    )) {
      if (byName.size >= MAX_COMMANDS) break;
      const folder = parts.slice(0, -1).join('-');
      const name = folder ? `${folder}:${parts.at(-1)}` : (parts[0] ?? '');
      // Case-insensitive like the picker's matching: repo `Review.md` shadows home `review.md`.
      const key = name.toLowerCase();
      if (byName.has(key)) continue;
      const parsed = parseCommandFrontmatter(raw);
      const candidate = slashCommandDefSchema.safeParse({
        name,
        source: root.source,
        ...(parsed.description ? { description: parsed.description.slice(0, 2_000) } : {}),
        template: commandTemplate(parsed),
        ...(parsed.group ? { group: parsed.group } : {}),
        ...(parsed.arguments.length > 0 ? { argumentsSchema: parsed.arguments.slice(0, 16) } : {}),
      });
      if (candidate.success) {
        const folderOf = root.source === 'workflow' ? 'workflows' : 'commands';
        const file = `.usagii/${folderOf}/${path}`;
        byName.set(key, { ...candidate.data, file });
      }
    }
  }
  return [...byName.values()];
}

/** The body of a command file, with its placeholders written as `{{…}}`. */
export function commandTemplate(parsed: ReturnType<typeof parseCommandFrontmatter>): string {
  return normalizeCommandTemplate(
    parsed.body.trim(),
    parsed.arguments.map(({ name }) => name),
  );
}

/**
 * @primitive loadSnippets (`#snippets`)
 * @invariants
 * - Reads `*.md` from `<worktree>/.usagii/snippets`, then `~/.usagii/snippets`, with the same limits as commands.
 *   A repo's snippet wins a name clash.
 * - A file in a folder is `folder-name`: a `#name` holds no `:`. Names that are no `#name` are left out.
 * @consumers `registerSnippetsFeature`, `renderCommand` (`#name` in a command file)
 */
export function loadSnippets(
  options: Pick<LoadCommandsOptions, 'worktreeRoot' | 'userHomeDir'> = {},
): Snippet[] {
  const byName = new Map<string, Snippet>();
  const roots = [
    ...(options.worktreeRoot ? [{ dir: options.worktreeRoot, origin: 'project' as const }] : []),
    { dir: options.userHomeDir ?? homedir(), origin: 'own' as const },
  ];
  for (const { dir, origin } of roots) {
    const folder = join(dir, '.usagii', 'snippets');
    for (const { parts, raw } of templateFiles(folder, DEFAULT_MAX_COMMAND_BYTES)) {
      if (byName.size >= MAX_COMMANDS) break;
      const name = parts.join('-');
      if (!SNIPPET_NAME_PATTERN.test(name) || byName.has(name.toLowerCase())) continue;
      const { description = '', body } = parseCommandFrontmatter(raw);
      const snippet = snippetSchema.safeParse({
        name,
        description: description.slice(0, 2_000),
        body: body.trim(),
        origin,
      });
      if (snippet.success) byName.set(name.toLowerCase(), snippet.data);
    }
  }
  return [...byName.values()];
}
