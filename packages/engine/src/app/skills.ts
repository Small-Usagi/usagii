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
  isSwitchedOn,
  SKILL_NAME_MAX,
  SKILL_NAME_PATTERN,
  type SkillItem,
  type SkillText,
  skillKey,
} from '@usagii/shared';
import type { ComposerSkill } from '../composer/mention-resolver';
import { type AggregatedSkill, aggregateSkills } from '../skills/skill-aggregator';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { type PluginSkillContribution, readPluginContributions } from './plugins';
import { AppError, type AppRouter } from './router';

const DESCRIPTION_MAX = 4096;
const INSTRUCTIONS_MAX = 262_144;
const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/;
/** A value that is safe on one frontmatter line; everything else becomes a `|` block. */
const PLAIN_VALUE = /^[A-Za-z0-9][^\r\n]*$/;

const sha256 = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex');

/** Stable 24-hex id of a skill, taken from the file it is read from first. */
function skillId(primaryPath: string): string {
  return sha256(primaryPath).slice(0, 24);
}

/** What a `SKILL.md` says below its frontmatter. */
function skillBody(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  const match = FRONTMATTER.exec(normalized);
  return (match ? normalized.slice(match[0].length) : normalized).trim();
}

function frontmatterValue(key: string, value: string): string[] {
  if (PLAIN_VALUE.test(value) && !value.endsWith(' ')) return [`${key}: ${value}`];
  return [`${key}: |`, ...value.split('\n').map((line) => (line === '' ? '' : `  ${line}`))];
}

/** A new skill file: name and description in frontmatter, instructions below. */
export function serializeSkill(name: string, description: string, instructions: string): string {
  const front = [
    ...frontmatterValue('name', name),
    ...frontmatterValue('description', description),
  ];
  return `---\n${front.join('\n')}\n---\n${instructions.trim()}\n`;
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
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = FRONTMATTER.exec(normalized);
  const kept: string[] = [];
  if (match) {
    let skipBlock = false;
    for (const line of (match[1] ?? '').split('\n')) {
      if (skipBlock) {
        if (line.trim() === '' || /^[ \t]+/.test(line)) continue;
        skipBlock = false;
      }
      const top = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (top) {
        const key = (top[1] ?? '').toLowerCase();
        if (key === 'name') continue;
        if (key === 'description') {
          const marker = (top[2] ?? '').trim();
          if (marker === '|' || marker === '>') skipBlock = true;
          continue;
        }
      }
      kept.push(line);
    }
  }
  const front = [
    ...frontmatterValue('name', name),
    ...frontmatterValue('description', description),
    ...kept,
  ];
  return `---\n${front.join('\n')}\n---\n${instructions.trim()}\n`;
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

  list(project?: string): SkillItem[] {
    return this.aggregate(project).map((skill) => {
      const fromRepo = project !== undefined && skill.sources.some((s) => s.scope === 'worktree');
      return {
        id: skillId(skill.primaryPath),
        key: skillKey(skill.name),
        name: skill.name,
        description: skill.description,
        scope: fromRepo ? 'project' : 'user',
        origins: [...new Set(skill.harnessOrigins)],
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
    writeFileSync(path, serializeSkill(name, description, fields.instructions), 'utf8');
    const created = this.list().find((skill) => skill.name.toLowerCase() === name.toLowerCase());
    return created?.id ?? skillId(realpathSync(path));
  }

  delete(id: string, project?: string): void {
    const skill = this.find(id, project);
    const scope = project ? 'worktree' : 'user';
    const sources = skill.sources.filter((source) => source.scope === scope);
    if (sources.length === 0) throw new AppError('not_found');
    for (const source of sources) {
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

/**
 * @primitive attachSkills
 * @invariants Registers `skills.*` on the router; every change emits `skills.changed`.
 * @consumers `registerSkillsFeature`, `packages/engine/test/app-skills.test.ts`
 */
export function attachSkills(deps: {
  readonly router: AppRouter;
  readonly store: SkillFileStore;
  readonly openFolder: () => Promise<void>;
  readonly pluginSkills?: (
    project?: string,
  ) => Promise<PluginSkillContribution[]> | PluginSkillContribution[];
}): void {
  const { router, store } = deps;
  const changed = (): void => router.emit('skills.changed', {});

  router.handle('skills.list', async ({ project }) => {
    const own = store.list(project);
    const taken = new Set(own.map((skill) => skill.name.toLowerCase()));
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
        origins: ['usagii'],
        pluginName: skill.pluginName,
      });
    }
    return { skills: [...own, ...fromPlugins] };
  });
  router.handle('skills.read', ({ id, project }) => store.read(id, project));
  router.handle('skills.save', (fields) => {
    const saved = store.save(fields);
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

/** The user's skills: listed from disk, switched on/off here, edited and saved back to their files. */
export function registerSkillsFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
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
    return [
      ...own.filter((skill) => isSwitchedOn(switches, skillKey(skill.name))),
      ...(await pluginSkills(root ?? undefined)).map((skill) => ({
        name: skill.name,
        description: skill.description,
        content: skill.instructions,
      })),
    ];
  };
  ctx.chat.setComposerSkills(chatSkills);
  ctx.router.handle('skills.forChat', async ({ chat }) => ({
    skills: (await chatSkills(await ctx.chat.chatRoot(chat))).map(({ name, description }) => ({
      name: name.slice(0, 128),
      description: description.slice(0, 256),
    })),
  }));
  attachSkills({
    router: ctx.router,
    store,
    openFolder: async () => {
      const dir = store.userSkillsDir();
      mkdirSync(dir, { recursive: true });
      await ctx.host.request('folder.open', { path: dir });
    },
    pluginSkills,
  });
  return undefined;
}
