import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AGENT_SKILLS_MAX,
  type AppSettingValue,
  isSwitchedOn,
  SKILL_NAME_MAX,
  SKILL_NAME_PATTERN,
  type SkillItem,
  type SkillText,
  type SkillUse,
  skillKey,
} from '@usagii/shared';
import type { ComposerSkill } from '../composer/mention-resolver';
import { BUILT_IN_SKILLS, builtInSkillFile, writeBuiltInSkills } from '../skills/built-in-skills';
import { writeCodexPolicy } from '../skills/codex-policy';
import { type AggregatedSkill, aggregateSkills, firstOfEachName } from '../skills/skill-aggregator';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { editFrontmatter, textField } from './frontmatter';
import { type PluginSkillContribution, readPluginContributions } from './plugins';
import { AppError, type AppRouter } from './router';
import type { AppSettingsService } from './settings';
import { watchFolder } from './watch-folder';

const DESCRIPTION_MAX = 4096;
const INSTRUCTIONS_MAX = 262_144;
const FRONTMATTER = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/;
const AGENT_DESCRIPTION_MAX = 400;

const sha256 = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex');

/** Stable 24-hex id of a skill, taken from the file it is read from first. */
function skillId(primaryPath: string): string {
  return sha256(primaryPath).slice(0, 24);
}

type SkillSettings = AppSettingValue<'skills'>;

const builtInId = (name: string): string => sha256(`builtin:${name}`).slice(0, 24);

/** When a skill is used, from the on/off choice and whether it waits for the user. */
const useOf = (settings: SkillSettings, key: string, manualOnly: boolean): SkillUse =>
  !isSwitchedOn(settings, key) ? 'off' : manualOnly ? 'ask' : 'auto';

/** What a `SKILL.md` says below its frontmatter. */
function skillBody(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  const match = FRONTMATTER.exec(normalized);
  return (match ? normalized.slice(match[0].length) : normalized).trim();
}

/** A new skill file: name and description in frontmatter, instructions below. */
export function serializeSkill(name: string, description: string, instructions: string): string {
  return updateSkillFile('', name, description, instructions);
}

/**
 * Rewrites name, description and instructions of an existing skill file, keeping every other frontmatter field
 * (such as `allowed-tools`) as it was.
 */
export function updateSkillFile(
  raw: string,
  name: string,
  description: string,
  instructions: string,
): string {
  return editFrontmatter(
    raw,
    { name: textField('name', name), description: textField('description', description) },
    instructions,
  );
}

function validateSkill(name: string, description: string, instructions: string): void {
  if (name.length > SKILL_NAME_MAX || !SKILL_NAME_PATTERN.test(name)) {
    throw new AppError('invalid_name');
  }
  if (description.trim() === '') throw new AppError('empty_description');
  if (description.length > DESCRIPTION_MAX) throw new AppError('description_too_long');
  if (instructions.trim() === '') throw new AppError('empty_instructions');
  if (instructions.length > INSTRUCTIONS_MAX) throw new AppError('instructions_too_long');
}

/**
 * @primitive SkillFileStore
 * @invariants
 * - Skills are found with `aggregateSkills` in the user's roots (`~/.usagii/skills` and the other harness folders);
 *   with a `project`, the repo's roots are scanned too and skills from them are `project` scope.
 * - A skill's id is derived from its primary file path, so it stays the same while its text changes; the
 *   `revision` is the SHA-256 of the text that was read and a save with another one is refused (`conflict`).
 * - Whether agents pick a skill by themselves is stored in its files, so harnesses follow it outside Usagii too:
 *   `disable-model-invocation` in `SKILL.md`, and `agents/openai.yaml` for the folders Codex reads.
 * - A save rewrites every file that holds the skill (all identical copies); a delete removes the `SKILL.md`
 *   files of the matching scope and a folder only once it is empty, never the skill's other files.
 * @consumers `attachSkills`, `packages/engine/test/app-skills.test.ts`
 */
export class SkillFileStore {
  constructor(private readonly homeDir: string) {}

  /** The folder the "Open folder" button shows; the user's own skills live here. */
  userSkillsDir(): string {
    return join(this.homeDir, '.usagii', 'skills');
  }

  private aggregate(project?: string): AggregatedSkill[] {
    return aggregateSkills({
      userHomeDir: this.homeDir,
      ...(project ? { worktreeRoot: project } : {}),
    });
  }

  /** Without a `use`: that needs the settings, which `attachSkills` has. */
  list(project?: string): (Omit<SkillItem, 'use'> & { readonly manualOnly: boolean })[] {
    return this.aggregate(project).map((skill) => {
      const fromRepo = project !== undefined && skill.sources.some((s) => s.scope === 'worktree');
      return {
        id: skillId(skill.primaryPath),
        key: skillKey(skill.name),
        name: skill.name,
        description: skill.description,
        scope: fromRepo ? 'project' : 'user',
        origins: [...new Set(skill.harnessOrigins)],
        manualOnly: skill.manualOnly,
      };
    });
  }

  private find(id: string, project?: string): AggregatedSkill {
    const skill = this.aggregate(project).find((entry) => skillId(entry.primaryPath) === id);
    if (!skill) throw new AppError('not_found');
    return skill;
  }

  read(id: string, project?: string): SkillText {
    const skill = this.find(id, project);
    return {
      id,
      name: skill.name,
      description: skill.description,
      instructions: skillBody(skill.content),
      revision: skill.contentHash,
      copies: skill.sources.length,
    };
  }

  save(fields: {
    id: string;
    project?: string;
    revision: string;
    name: string;
    description: string;
    instructions: string;
  }): SkillText {
    const name = fields.name.trim();
    const description = fields.description.trim();
    validateSkill(name, description, fields.instructions);
    const skill = this.find(fields.id, fields.project);
    if (skill.contentHash !== fields.revision) throw new AppError('conflict');
    const taken = this.list(fields.project).some(
      (other) => other.id !== fields.id && other.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new AppError('already_exists');
    for (const source of skill.sources) {
      let raw: string;
      try {
        raw = readFileSync(source.path, 'utf8');
      } catch {
        throw new AppError('conflict');
      }
      if (sha256(raw.replace(/\r\n/g, '\n').trim()) !== fields.revision) {
        throw new AppError('conflict');
      }
    }
    for (const source of skill.sources) {
      const raw = readFileSync(source.path, 'utf8');
      writeFileSync(
        source.path,
        updateSkillFile(raw, name, description, fields.instructions),
        'utf8',
      );
    }
    return this.read(fields.id, fields.project);
  }

  create(fields: { name: string; description: string; instructions: string }): string {
    const name = fields.name.trim();
    const description = fields.description.trim();
    validateSkill(name, description, fields.instructions);
    if (this.list().some((skill) => skill.name.toLowerCase() === name.toLowerCase())) {
      throw new AppError('already_exists');
    }
    const dir = join(this.userSkillsDir(), name);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'SKILL.md');
    try {
      writeFileSync(path, serializeSkill(name, description, fields.instructions), {
        encoding: 'utf8',
        flag: 'wx',
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new AppError('already_exists');
      throw error;
    }
    const created = this.list().find((skill) => skill.name.toLowerCase() === name.toLowerCase());
    return created?.id ?? skillId(realpathSync(path));
  }

  /** Writes into every copy of the user's skill whether agents may pick it by themselves. */
  setManualOnly(id: string, manualOnly: boolean): SkillText {
    const skill = this.find(id);
    for (const source of skill.sources) {
      if (skill.manualOnly !== manualOnly) {
        const raw = readFileSync(source.path, 'utf8');
        const field = manualOnly ? ['disable-model-invocation: true'] : [];
        writeFileSync(
          source.path,
          editFrontmatter(raw, { 'disable-model-invocation': field }),
          'utf8',
        );
      }
      if (source.origin === 'codex' || source.origin === 'shared') {
        writeCodexPolicy(source.path, manualOnly);
      }
    }
    return this.read(id);
  }

  delete(id: string, project?: string): void {
    const skill = this.find(id, project);
    const scope = project ? 'worktree' : 'user';
    const sources = skill.sources.filter((source) => source.scope === scope);
    if (sources.length === 0) throw new AppError('not_found');
    for (const source of sources) {
      writeCodexPolicy(source.path, false);
      rmSync(source.path, { force: true });
      const folder = dirname(source.path);
      try {
        if (statSync(folder).isDirectory() && readdirSync(folder).length === 0) rmdirSync(folder);
      } catch {
        // The folder is gone or still holds other files; nothing else to remove.
      }
    }
  }
}

/** Harnesses that find skills in these folders themselves, so Usagii does not tell them again. */
const OWN_FOLDERS: Readonly<Record<string, readonly SkillItem['origins'][number][]>> = {
  'claude-code': ['claude'],
  codex: ['codex', 'shared'],
  opencode: ['opencode', 'claude', 'shared'],
  'cursor-agent': ['cursor', 'claude', 'codex', 'shared'],
};

/** A Windows path the way an agent inside WSL sees it, when the chat's folder is a Linux one. */
const agentPath = (file: string, root: string | null): string =>
  root?.startsWith('/')
    ? file
        .replace(/^([A-Za-z]):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`)
        .replaceAll('\\', '/')
    : file;

/**
 * @primitive agentSkillList
 * @invariants
 * - Tells an agent which Usagii skills it may pick by itself: name, short description and the file to read. Never the
 *   instructions, so unused skills cost a line each. '' when there are none.
 * - Only skills in Usagii's folders (built-in, `~/.usagii/skills`, `<repo>/.usagii/skills`) that are on `auto` and that
 *   the harness does not already find in a folder of its own.
 * - At most `AGENT_SKILLS_MAX`; past that the last line says how many are left out.
 * @consumers `registerSkillsFeature` (through `DurableChatService.setAgentSkills`)
 */
export function agentSkillList(input: {
  readonly home: string;
  readonly root: string | null;
  readonly harnessId: string | null;
  readonly settings: SkillSettings;
  readonly builtInFiles: ReadonlyMap<string, string>;
}): string {
  const { settings, root } = input;
  const found = aggregateSkills({
    ...(root ? { worktreeRoot: root } : {}),
    userHomeDir: input.home,
  });
  const taken = new Set(found.map((skill) => skillKey(skill.name)));
  const known = OWN_FOLDERS[input.harnessId ?? ''] ?? [];
  const skills = [
    ...found
      .filter(
        (skill) =>
          skill.harnessOrigins.includes('usagii') &&
          !skill.harnessOrigins.some((origin) => known.includes(origin)) &&
          useOf(settings, skillKey(skill.name), skill.manualOnly) === 'auto',
      )
      .map((skill) => ({ ...skill, file: skill.primaryPath })),
    ...BUILT_IN_SKILLS.filter(
      ({ name }) =>
        !taken.has(name) && useOf(settings, name, settings.instructed[name] ?? false) === 'auto',
    ).map((skill) => ({ ...skill, file: input.builtInFiles.get(skill.name) ?? '' })),
  ].filter((skill) => skill.file !== '');
  if (skills.length === 0) return '';
  const left = skills.length - AGENT_SKILLS_MAX;
  return [
    '# Usagii skills',
    'When a task matches one of these descriptions, read its file first and follow it.',
    ...skills.slice(0, AGENT_SKILLS_MAX).map((skill) => {
      const text = skill.description.replace(/\s+/g, ' ').trim().slice(0, AGENT_DESCRIPTION_MAX);
      return `- ${skill.name}: ${text} (${agentPath(skill.file, root)})`;
    }),
    ...(left > 0
      ? [
          `Not listed for space: ${left} more. If the user names a skill that is not here, ask them to type $ and its name.`,
        ]
      : []),
  ].join('\n');
}

/**
 * @primitive attachSkills
 * @invariants Registers `skills.*` on the router; every change emits `skills.changed`.
 * @consumers `registerSkillsFeature`, `packages/engine/test/app-skills.test.ts`
 */
export function attachSkills(deps: {
  readonly router: AppRouter;
  readonly store: SkillFileStore;
  readonly settings: Pick<AppSettingsService, 'get' | 'patch'>;
  readonly openFolder: () => Promise<void>;
  readonly pluginSkills?: (
    project?: string,
  ) => Promise<PluginSkillContribution[]> | PluginSkillContribution[];
}): void {
  const { router, store, settings } = deps;
  const changed = (): void => router.emit('skills.changed', {});

  router.handle('skills.list', async ({ project }) => {
    const current = await settings.get('skills', project);
    const own = store.list(project).map(
      ({ manualOnly, ...skill }): SkillItem => ({
        ...skill,
        use: useOf(current, skill.key, manualOnly),
      }),
    );
    const taken = new Set(own.map((skill) => skill.name.toLowerCase()));
    const builtIn = BUILT_IN_SKILLS.filter(({ name }) => !taken.has(name)).map(
      ({ name, description }): SkillItem => ({
        id: builtInId(name),
        key: name,
        name,
        description,
        scope: 'builtin',
        use: useOf(current, name, current.instructed[name] ?? false),
        origins: ['usagii'],
      }),
    );
    for (const skill of builtIn) taken.add(skill.name);
    const fromPlugins: SkillItem[] = [];
    for (const skill of (await deps.pluginSkills?.(project)) ?? []) {
      if (taken.has(skill.name.toLowerCase())) continue;
      taken.add(skill.name.toLowerCase());
      fromPlugins.push({
        id: sha256(`plugin:${skill.pluginId}:${skill.name}`).slice(0, 24),
        key: `plugin:${skill.pluginId}`,
        name: skill.name,
        description: skill.description,
        scope: 'plugin',
        use: 'ask',
        origins: ['usagii'],
        pluginName: skill.pluginName,
      });
    }
    return { skills: [...builtIn, ...own, ...fromPlugins] };
  });
  router.handle('skills.read', ({ id, project }) => builtInText(id) ?? store.read(id, project));
  router.handle('skills.setUse', async ({ id, use }) => {
    const builtIn = builtInText(id);
    const item = builtIn ? undefined : store.list().find((skill) => skill.id === id);
    const key = builtIn?.name ?? item?.key;
    if (key === undefined) throw new AppError('not_found');
    const { enabled, instructed } = await settings.get('skills');
    // Off marks the file as well, so what it was before is kept in the settings.
    const wasOn = enabled[key] ?? true;
    const waits = item && wasOn ? item.manualOnly : (instructed[key] ?? false);
    const next = use === 'on' ? (waits ? 'ask' : 'auto') : use;
    const text = builtIn ?? store.setManualOnly(id, next !== 'auto');
    await settings.patch('skills', {
      enabled: { ...enabled, [key]: next !== 'off' },
      instructed: { ...instructed, [key]: next === 'off' ? waits : next === 'ask' },
    });
    changed();
    return text;
  });
  router.handle('skills.save', async (fields) => {
    const before = skillKey(store.read(fields.id, fields.project).name);
    const saved = store.save(fields);
    const after = skillKey(saved.name);
    if (after !== before) {
      // A new name keeps the choices made under the old one.
      const { enabled, instructed, groups } = await settings.get('skills');
      const move = <T>(map: Readonly<Record<string, T>>): Record<string, T> =>
        Object.fromEntries(
          Object.entries(map).map(([key, value]) => [key === before ? after : key, value]),
        );
      await settings.patch('skills', {
        enabled: move(enabled),
        instructed: move(instructed),
        groups: move(groups),
      });
    }
    changed();
    return saved;
  });
  router.handle('skills.create', (fields) => {
    const id = store.create(fields);
    changed();
    return { id };
  });
  router.handle('skills.delete', ({ id, project }) => {
    store.delete(id, project);
    changed();
    return {};
  });
  router.handle('skills.openFolder', async () => {
    await deps.openFolder();
    return {};
  });
}

/** A built-in skill by id, in the shape of a skill read from disk. */
function builtInText(id: string): SkillText | undefined {
  const skill = BUILT_IN_SKILLS.find(({ name }) => builtInId(name) === id);
  return skill && { ...skill, id, revision: sha256(builtInSkillFile(skill)), copies: 1 };
}

/** The user's skills: listed from disk, switched on/off here, edited and saved back to their files. */
export function registerSkillsFeature(ctx: AppFeatureContext): AppFeatureHandle {
  const home = homedir();
  const store = new SkillFileStore(home);
  /** A chat in a worktree uses the choices of the project it belongs to. */
  const ownerOf = async (root: string | null) =>
    root ? await ctx.projectOverrides.owner(root) : null;
  const pluginSkills = async (project?: string): Promise<PluginSkillContribution[]> => {
    const plugins = await ctx.settings.get('plugins', await ownerOf(project ?? null));
    return readPluginContributions(home, (id) => isSwitchedOn(plugins, id)).skills;
  };
  // `$name` in a message: the skills shown as on in Settings, plugin ones included.
  const chatSkills = async (root: string | null): Promise<ComposerSkill[]> => {
    const switches = await ctx.settings.get('skills', await ownerOf(root));
    const own = aggregateSkills({ ...(root ? { worktreeRoot: root } : {}), userHomeDir: home });
    const taken = new Set(own.map((skill) => skillKey(skill.name)));
    return firstOfEachName([
      ...BUILT_IN_SKILLS.filter(({ name }) => !taken.has(name) && isSwitchedOn(switches, name)).map(
        (skill) => ({ ...skill, content: skill.instructions }),
      ),
      ...own.filter((skill) => isSwitchedOn(switches, skillKey(skill.name))),
      ...(await pluginSkills(root ?? undefined)).map((skill) => ({
        name: skill.name,
        description: skill.description,
        content: skill.instructions,
      })),
    ]);
  };
  ctx.chat.setComposerSkills(chatSkills);
  const builtInFiles = writeBuiltInSkills(join(dirname(ctx.dbPath), 'built-in-skills'));
  ctx.chat.setAgentSkills(async (root, harnessId) =>
    agentSkillList({
      home,
      root,
      harnessId,
      settings: await ctx.settings.get('skills', await ownerOf(root)),
      builtInFiles,
    }),
  );
  ctx.router.handle('skills.forChat', async ({ chat }) => ({
    skills: (await chatSkills(await ctx.chat.chatRoot(chat))).map(({ name, description }) => ({
      name: name.slice(0, 128),
      description: description.slice(0, 256),
    })),
  }));
  attachSkills({
    router: ctx.router,
    store,
    settings: ctx.settings,
    openFolder: async () => {
      const dir = store.userSkillsDir();
      mkdirSync(dir, { recursive: true });
      await ctx.host.request('folder.open', { path: dir });
    },
    pluginSkills,
  });
  return {
    dispose: watchFolder(store.userSkillsDir(), () => ctx.router.emit('skills.changed', {})),
  };
}
