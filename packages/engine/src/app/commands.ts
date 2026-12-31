import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type AppCommand,
  appCommandSchema,
  COMMAND_DESCRIPTION_MAX,
  COMMAND_LIST_MAX,
  COMMAND_NAME_PATTERN,
  COMMAND_PROMPT_MAX,
  isAppGroup,
  isSwitchedOn,
  normalizeCommandTemplate,
  RESERVED_COMMAND_NAMES,
} from '@usagii/shared';
import {
  commandTemplate,
  loadSlashCommands,
  parseCommandFrontmatter,
} from '../composer/command-loader';
import { attachCommandRendering, commandPlaces } from './command-rendering';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { editFrontmatter, textField } from './frontmatter';
import { type PluginCommandContribution, readPluginContributions } from './plugins';
import { AppError, type AppRouter } from './router';
import { watchFolder } from './watch-folder';

/** SHA-256 of the file text, which is what a save is checked against. */
function digest(raw: string): string {
  return new Bun.CryptoHasher('sha256').update(raw).digest('hex');
}

/**
 * The markdown file of one command: frontmatter with the description and group, then the prompt as the body. It is
 * the same shape `loadSlashCommands` reads, so a command saved here shows up in the `/` menu as it is. Other
 * frontmatter in `current`, such as `arguments`, is kept.
 */
export function serializeCommand(
  description: string,
  prompt: string,
  group?: string,
  current = '',
): string {
  const clean = description.trim();
  return editFrontmatter(
    current,
    {
      description: clean ? textField('description', clean) : [],
      group: group ? [`group: "${group}"`] : [],
    },
    prompt.replace(/\r\n/g, '\n'),
  );
}

/** Writes a file that must not exist yet; a link that points nowhere counts as existing too. */
function writeNew(path: string, raw: string): void {
  try {
    writeFileSync(path, raw, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new AppError('already_exists');
    throw error;
  }
}

interface CommandFields {
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
  readonly group?: string | undefined;
}

/** Checks the fields of a command the user writes; refusals carry a stable code, never the value. */
function validateCommand({ name, description, prompt, group }: CommandFields): void {
  if (!COMMAND_NAME_PATTERN.test(name)) throw new AppError('invalid_name');
  if (RESERVED_COMMAND_NAMES.has(name)) throw new AppError('reserved_name');
  if (description.length > COMMAND_DESCRIPTION_MAX) throw new AppError('description_too_long');
  if (prompt.trim() === '') throw new AppError('empty_prompt');
  if (prompt.length > COMMAND_PROMPT_MAX) throw new AppError('prompt_too_long');
  if (group !== undefined && isAppGroup(group)) throw new AppError('reserved_group');
}

/**
 * @primitive CommandFileStore
 * @invariants
 * - One command is one `<name>.md` in `<home>/.usagii/commands`; names come only from `COMMAND_NAME_PATTERN`, so a
 *   name can never reach outside that folder. A file that links outside it is neither read nor written.
 * - A save is checked against the SHA-256 of the file text that was read (`conflict` when it changed), and a rename
 *   never overwrites an existing command.
 * - A save keeps frontmatter it does not edit, such as `arguments`.
 * - Files that can't be read or don't fit `appCommandSchema` are skipped in listings, so one broken file never
 *   hides the other commands.
 * @consumers `registerCommandsFeature`, `packages/engine/test/app-commands.test.ts`
 */
export class CommandFileStore {
  constructor(private readonly homeDir: string) {}

  /** The folder of the user's own commands. */
  dir(): string {
    return join(this.homeDir, '.usagii', 'commands');
  }

  private pathOf(name: string): string {
    if (!COMMAND_NAME_PATTERN.test(name)) throw new AppError('invalid_name');
    return join(this.dir(), `${name}.md`);
  }

  private read(name: string): string | undefined {
    try {
      const path = this.pathOf(name);
      if (!statSync(path).isFile()) return undefined;
      if (dirname(realpathSync(path)) !== realpathSync(this.dir())) return undefined;
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  private toCommand(name: string, raw: string): AppCommand {
    const parsed = parseCommandFrontmatter(raw);
    return {
      name,
      source: 'custom',
      description: parsed.description ?? '',
      template: commandTemplate(parsed),
      ...(parsed.arguments.length > 0 ? { argumentsSchema: parsed.arguments.slice(0, 16) } : {}),
      ...(parsed.group ? { group: parsed.group } : {}),
      origin: 'own',
      file: `~/.usagii/commands/${name}.md`,
      revision: digest(raw),
    };
  }

  /** The user's own commands, sorted by name. */
  list(): AppCommand[] {
    let entries: string[];
    try {
      entries = readdirSync(this.dir());
    } catch {
      return [];
    }
    const commands: AppCommand[] = [];
    for (const entry of entries.sort()) {
      if (!entry.toLowerCase().endsWith('.md')) continue;
      const name = entry.slice(0, -3);
      if (!COMMAND_NAME_PATTERN.test(name)) continue;
      const raw = this.read(name);
      if (raw === undefined) continue;
      const command = appCommandSchema.safeParse(this.toCommand(name, raw));
      if (command.success) commands.push(command.data);
    }
    return commands;
  }

  create(fields: CommandFields): string {
    validateCommand(fields);
    if (this.read(fields.name) !== undefined) throw new AppError('already_exists');
    mkdirSync(this.dir(), { recursive: true });
    const raw = serializeCommand(fields.description, fields.prompt, fields.group);
    writeNew(this.pathOf(fields.name), raw);
    return digest(raw);
  }

  save(fields: CommandFields & { readonly from: string; readonly revision: string }): string {
    validateCommand(fields);
    const current = this.read(fields.from);
    if (current === undefined) throw new AppError('not_found');
    if (digest(current) !== fields.revision) throw new AppError('conflict');
    const renaming = fields.from !== fields.name;
    if (renaming && this.read(fields.name) !== undefined) throw new AppError('already_exists');
    const raw = serializeCommand(fields.description, fields.prompt, fields.group, current);
    if (renaming) {
      writeNew(this.pathOf(fields.name), raw);
      rmSync(this.pathOf(fields.from), { force: true });
    } else {
      writeFileSync(this.pathOf(fields.name), raw, 'utf8');
    }
    return digest(raw);
  }

  delete(name: string): void {
    const current = this.read(name);
    if (current === undefined) throw new AppError('not_found');
    rmSync(this.pathOf(name), { force: true });
  }
}

/**
 * @primitive registerCommandsFeature
 * @invariants
 * - Own commands live in the user's home; `commands.list` with a `project` also returns the repo's commands (which
 *   win a name clash, like the `/` menu).
 * - Every change is announced as `commands.changed`.
 * - Returns the list `commands.list` answers with, which `commands.render` looks a command up in.
 * @consumers `features.ts`, `packages/ui/src/pages/settings/CommandsPage.tsx`, `custom-slash-commands.ts`
 */
export function attachCommands(
  router: AppRouter,
  store: CommandFileStore,
  pluginCommands: (
    project?: string,
  ) => Promise<PluginCommandContribution[]> | PluginCommandContribution[] = () => [],
): (project?: string) => Promise<AppCommand[]> {
  const changed = (): void => router.emit('commands.changed', {});

  const list = async (project?: string): Promise<AppCommand[]> => {
    const own = store.list();
    const projectCommands: AppCommand[] = project
      ? loadSlashCommands({
          worktreeRoot: project,
          includeUserRoots: false,
        }).map((def) => ({ ...def, origin: 'project' as const }))
      : [];
    const taken = new Set(projectCommands.map((command) => command.name.toLowerCase()));
    const ownCommands = own.filter((command) => !taken.has(command.name.toLowerCase()));
    for (const command of ownCommands) taken.add(command.name.toLowerCase());
    const fromPlugins: AppCommand[] = (await pluginCommands(project))
      .filter((command) => !taken.has(command.name.toLowerCase()))
      .map((command) => ({
        name: command.name,
        source: 'custom' as const,
        description: command.description.slice(0, COMMAND_DESCRIPTION_MAX),
        template: normalizeCommandTemplate(command.prompt, []),
        origin: 'plugin' as const,
        file: command.pluginId,
      }));
    return [...projectCommands, ...ownCommands, ...fromPlugins].slice(0, COMMAND_LIST_MAX);
  };
  router.handle('commands.list', async ({ project }) => ({ commands: await list(project) }));

  router.handle('commands.create', (fields) => {
    const revision = store.create(fields);
    changed();
    return { revision };
  });

  router.handle('commands.save', (fields) => {
    const revision = store.save(fields);
    changed();
    return { revision };
  });

  router.handle('commands.delete', ({ name }) => {
    store.delete(name);
    changed();
    return {};
  });
  return list;
}

/** Registers the user's own slash commands, stored in `~/.usagii/commands`. */
export function registerCommandsFeature(ctx: AppFeatureContext): AppFeatureHandle {
  const home = homedir();
  const store = new CommandFileStore(home);
  const list = attachCommands(ctx.router, store, async (project) => {
    const plugins = await ctx.settings.get(
      'plugins',
      project ? await ctx.projectOverrides.owner(project) : null,
    );
    return readPluginContributions(home, (id) => isSwitchedOn(plugins, id)).commands;
  });
  attachCommandRendering({ router: ctx.router, list, ...commandPlaces(ctx, home) });
  return { dispose: watchFolder(store.dir(), () => ctx.router.emit('commands.changed', {})) };
}
