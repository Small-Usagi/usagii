import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import {
  COMMAND_DESCRIPTION_MAX,
  COMMAND_NAME_PATTERN,
  type PluginItem,
  pluginIdSchema,
  RESERVED_COMMAND_NAMES,
  SKILL_NAME_MAX,
  SKILL_NAME_PATTERN,
} from '@usagii/shared';
import { parseCommandFrontmatter } from '../composer/command-loader';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';

export const PLUGIN_MANIFEST_NAME = 'plugin.json';

const DESCRIPTION_MAX = 2_000;
const SKILL_DESCRIPTION_MAX = 4_096;
const INSTRUCTIONS_MAX = 262_144;
const PROMPT_MAX = 12_000;

export interface PluginCommandContribution {
  readonly pluginId: string;
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
}

export interface PluginSkillContribution {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

/** One plugin as the engine reads it from its folder, including what its contributions say. */
export interface LoadedPlugin {
  readonly item: PluginItem;
  readonly commands: readonly PluginCommandContribution[];
  readonly skills: readonly PluginSkillContribution[];
  /** Where it came from; a fetched manifest has no folder to copy. */
  readonly source:
    | { readonly kind: 'folder'; readonly folder: string }
    | { readonly kind: 'manifest' };
  /** The manifest text, written back when a fetched plugin is installed. */
  readonly manifestJson: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function skillFileParts(raw: string): { description: string; body: string } {
  const match = FRONTMATTER.exec(raw);
  let description = '';
  for (const line of (match?.[1] ?? '').split(/\r?\n/)) {
    const kv = /^description\s*:\s*(.*)$/i.exec(line.trim());
    if (kv?.[1]) description = kv[1].trim().replace(/^['"]|['"]$/g, '');
  }
  return { description, body: raw.slice(match?.[0].length ?? 0).trim() };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return undefined;
  return value.length <= max ? value : value.slice(0, max);
}

function contributionEntries(value: unknown): unknown[] | undefined {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : undefined;
}

function readFolderFile(folder: string, ...parts: string[]): string | undefined {
  const path = join(folder, ...parts);
  try {
    if (!statSync(path).isFile() || statSync(path).size > INSTRUCTIONS_MAX) return undefined;
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Reads and checks a plugin manifest. A plugin adds commands and skills only; it never runs code, so anything
 * else in its folder is listed as unused. Invalid contributions fail the whole manifest (`invalid_manifest`).
 */
export function parsePluginManifest(manifestJson: string, folder?: string): LoadedPlugin {
  let raw: unknown;
  try {
    raw = JSON.parse(manifestJson);
  } catch {
    throw new AppError('invalid_manifest');
  }
  const record = asRecord(raw);
  if (!record) throw new AppError('invalid_manifest');
  const idResult = pluginIdSchema.safeParse(record.id);
  if (!idResult.success) throw new AppError('invalid_manifest');
  const name = optionalText(record.name, 80)?.trim();
  if (!name) throw new AppError('invalid_manifest');
  const version = optionalText(record.version, 32)?.trim() || '0.0.0';
  const description = optionalText(record.description, DESCRIPTION_MAX)?.trim() ?? '';

  const commandEntries = contributionEntries(record.commands);
  const skillEntries = contributionEntries(record.skills);
  if (!commandEntries || !skillEntries) throw new AppError('invalid_manifest');

  const commands: PluginCommandContribution[] = [];
  const seenCommands = new Set<string>();
  for (const entry of commandEntries) {
    const entryRecord = typeof entry === 'string' ? { name: entry } : asRecord(entry);
    if (!entryRecord) throw new AppError('invalid_manifest');
    const commandName = optionalText(entryRecord.name, 160)?.trim() ?? '';
    if (
      !COMMAND_NAME_PATTERN.test(commandName) ||
      RESERVED_COMMAND_NAMES.has(commandName) ||
      seenCommands.has(commandName)
    ) {
      throw new AppError('invalid_manifest');
    }
    seenCommands.add(commandName);
    let prompt = optionalText(entryRecord.prompt, 65_536)?.trim() ?? '';
    let entryDescription =
      optionalText(entryRecord.description, COMMAND_DESCRIPTION_MAX)?.trim() ?? '';
    if (prompt === '' && folder) {
      const file = readFolderFile(folder, 'commands', `${commandName}.md`);
      if (file !== undefined) {
        const parsed = parseCommandFrontmatter(file);
        prompt = parsed.body.trim();
        if (entryDescription === '' && parsed.description) {
          entryDescription = parsed.description.slice(0, COMMAND_DESCRIPTION_MAX);
        }
      }
    }
    if (prompt === '' || prompt.length > PROMPT_MAX) throw new AppError('invalid_manifest');
    commands.push({
      pluginId: idResult.data,
      name: commandName,
      description: entryDescription,
      prompt,
    });
  }

  const skills: PluginSkillContribution[] = [];
  const seenSkills = new Set<string>();
  for (const entry of skillEntries) {
    const entryRecord = typeof entry === 'string' ? { name: entry } : asRecord(entry);
    if (!entryRecord) throw new AppError('invalid_manifest');
    const skillName = optionalText(entryRecord.name, 128)?.trim() ?? '';
    if (
      !SKILL_NAME_PATTERN.test(skillName) ||
      skillName.length > SKILL_NAME_MAX ||
      seenSkills.has(skillName)
    ) {
      throw new AppError('invalid_manifest');
    }
    seenSkills.add(skillName);
    let instructions = optionalText(entryRecord.instructions, INSTRUCTIONS_MAX)?.trim() ?? '';
    let skillDescription =
      optionalText(entryRecord.description, SKILL_DESCRIPTION_MAX)?.trim() ?? '';
    if (instructions === '' && folder) {
      const file = readFolderFile(folder, 'skills', skillName, 'SKILL.md');
      if (file !== undefined) {
        const parsed = skillFileParts(file);
        instructions = parsed.body;
        if (skillDescription === '' && parsed.description) {
          skillDescription = parsed.description.slice(0, SKILL_DESCRIPTION_MAX);
        }
      }
    }
    if (instructions === '' || instructions.length > INSTRUCTIONS_MAX) {
      throw new AppError('invalid_manifest');
    }
    skills.push({
      pluginId: idResult.data,
      pluginName: name,
      name: skillName,
      description: skillDescription,
      instructions,
    });
  }

  const unused = new Set<'code' | 'agents' | 'mcp'>();
  if (Array.isArray(record.unused)) {
    for (const entry of record.unused) {
      if (entry === 'code' || entry === 'agents' || entry === 'mcp') unused.add(entry);
    }
  }
  for (const key of ['code', 'agents', 'mcp'] as const) {
    if (record[key] !== undefined) unused.add(key);
  }

  const item: PluginItem = {
    id: idResult.data,
    name,
    version,
    description,
    commands: commands.map(({ name: commandName, description: commandDescription }) => ({
      name: commandName,
      description: commandDescription,
    })),
    skills: skills.map(({ name: skillName, description: skillDescription }) => ({
      name: skillName,
      description: skillDescription,
    })),
    unused: [...unused],
  };
  return {
    item,
    commands,
    skills,
    source: folder ? { kind: 'folder', folder } : { kind: 'manifest' },
    manifestJson,
  };
}

/** The raw manifest URL for a direct link or a GitHub page. */
export function manifestAddress(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '');
  const parts = path.split('/').filter(Boolean);
  if (host === 'github.com') {
    if (parts.length === 2) {
      return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]?.replace(/\.git$/i, '')}/HEAD/${PLUGIN_MANIFEST_NAME}`;
    }
    if (parts.length >= 5 && (parts[2] === 'blob' || parts[2] === 'raw')) {
      const rest = parts.slice(4).join('/');
      return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/${parts[3]}/${rest.endsWith('.json') ? rest : `${rest}/${PLUGIN_MANIFEST_NAME}`}`;
    }
    return null;
  }
  return url.toString();
}

export interface PluginStoreOptions {
  /** Used for web look-ups; tests pass their own. */
  readonly fetchText?: (url: string, signal: AbortSignal) => Promise<string>;
}

interface PendingLookup {
  readonly plugin: LoadedPlugin;
}

/**
 * @primitive PluginStore
 * @invariants
 * - A plugin is a folder with a `plugin.json` manifest in `~/.usagii/plugins`; it adds only commands and skills,
 *   never runs code. Installed folders are addressed by manifest id (validated by `pluginIdSchema`), never a path.
 * - `lookUp` answers at once with a `lookupId`; the result arrives as `plugins.found` with either a plugin, or
 *   `code` (`invalid_manifest`, `not_found`, `invalid_address`, `network`). Install copies the looked-up folder or
 *   writes its fetched manifest, replacing an installed plugin with the same id.
 * - Every change emits `plugins.changed`, `commands.changed` and `skills.changed` so the `/` menu and skills list
 *   follow; a plugin switched off in the `plugins` setting contributes nothing.
 * @consumers `attachPlugins`, `readPluginContributions`, `registerPluginsFeature`
 */
export class PluginStore {
  private readonly pending = new Map<string, PendingLookup>();

  constructor(
    private readonly homeDir: string,
    private readonly options: PluginStoreOptions = {},
  ) {}

  pluginsDir(): string {
    return join(this.homeDir, '.usagii', 'plugins');
  }

  private manifestIn(folder: string): string {
    let target = resolve(folder);
    try {
      if (statSync(target).isFile()) target = dirname(target);
    } catch {
      throw new AppError('not_found');
    }
    const manifest = join(target, PLUGIN_MANIFEST_NAME);
    try {
      if (!statSync(manifest).isFile()) throw new AppError('not_found');
      if (statSync(manifest).size > INSTRUCTIONS_MAX) throw new AppError('invalid_manifest');
      return readFileSync(manifest, 'utf8');
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('not_found');
    }
  }

  private loadFolder(folder: string): LoadedPlugin {
    const manifest = this.manifestIn(folder);
    let target = resolve(folder);
    try {
      if (statSync(target).isFile()) target = dirname(target);
    } catch {
      throw new AppError('not_found');
    }
    try {
      return parsePluginManifest(manifest, target);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('invalid_manifest');
    }
  }

  private async loadAddress(address: string): Promise<LoadedPlugin> {
    const url = manifestAddress(address);
    if (!url) throw new AppError('invalid_address');
    const fetchText =
      this.options.fetchText ??
      (async (target: string, signal: AbortSignal) => {
        const response = await fetch(target, { signal });
        if (response.status === 404) throw new AppError('not_found');
        if (!response.ok) throw new AppError('network');
        const text = await response.text();
        if (text.length > INSTRUCTIONS_MAX) throw new AppError('invalid_manifest');
        return text;
      });
    let text: string;
    try {
      text = await fetchText(url, AbortSignal.timeout(8_000));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('network');
    }
    try {
      return parsePluginManifest(text);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('invalid_manifest');
    }
  }

  /** Installed plugins as loaded, sorted by id; unreadable folders are skipped. */
  loaded(): LoadedPlugin[] {
    let entries: string[];
    try {
      entries = readdirSync(this.pluginsDir());
    } catch {
      return [];
    }
    const plugins: LoadedPlugin[] = [];
    for (const entry of entries.sort()) {
      const folder = join(this.pluginsDir(), entry);
      try {
        if (!statSync(folder).isDirectory()) continue;
        plugins.push(this.loadFolder(folder));
      } catch {
        // A broken plugin folder is left alone and never listed.
      }
    }
    return plugins.sort((a, b) => a.item.name.localeCompare(b.item.name));
  }

  list(): PluginItem[] {
    return this.loaded().map((plugin) => plugin.item);
  }

  installedVersion(id: string): string | undefined {
    return this.loaded().find((plugin) => plugin.item.id === id)?.item.version;
  }

  /** Starts a look-up and returns its id at once; `onFound` is called with the result. */
  lookUp(
    source: { readonly folder: string } | { readonly address: string },
    onFound: (result: {
      readonly plugin?: PluginItem;
      readonly installed?: string;
      readonly code?: string;
    }) => void,
  ): string {
    const lookupId = crypto.randomUUID();
    void (async () => {
      await Promise.resolve();
      try {
        const plugin =
          'folder' in source
            ? this.loadFolder(source.folder)
            : await this.loadAddress(source.address);
        this.pending.set(lookupId, { plugin });
        while (this.pending.size > 32) {
          const oldest = this.pending.keys().next().value;
          if (oldest === undefined) break;
          this.pending.delete(oldest);
        }
        const installed = this.installedVersion(plugin.item.id);
        onFound({
          plugin: plugin.item,
          ...(installed !== undefined ? { installed } : {}),
        });
      } catch (error) {
        onFound({ code: error instanceof AppError ? error.code : 'failed' });
      }
    })();
    return lookupId;
  }

  install(lookupId: string): string {
    const pending = this.pending.get(lookupId);
    if (!pending) throw new AppError('lookup_expired');
    const { plugin } = pending;
    const id = plugin.item.id;
    if (!pluginIdSchema.safeParse(id).success) throw new AppError('invalid_manifest');
    const dir = this.pluginsDir();
    const destination = join(dir, id);
    mkdirSync(dir, { recursive: true });
    if (plugin.source.kind === 'folder') {
      const root = plugin.source.folder;
      if (resolve(root) === resolve(destination)) {
        this.pending.delete(lookupId);
        return id;
      }
      const staging = join(dir, `.${id}.${crypto.randomUUID()}.tmp`);
      try {
        cpSync(root, staging, {
          recursive: true,
          filter: (path) => {
            const rel = relative(root, path);
            if (rel === '') return true;
            const first = rel.split(/[\\/]/)[0];
            return first !== 'node_modules' && first !== '.git';
          },
        });
        rmSync(destination, { recursive: true, force: true });
        renameSync(staging, destination);
      } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw error;
      }
    } else {
      rmSync(destination, { recursive: true, force: true });
      mkdirSync(destination, { recursive: true });
      writeFileSync(join(destination, PLUGIN_MANIFEST_NAME), plugin.manifestJson, 'utf8');
    }
    this.pending.delete(lookupId);
    return id;
  }

  remove(id: string): void {
    if (!pluginIdSchema.safeParse(id).success) throw new AppError('invalid_id');
    const destination = join(this.pluginsDir(), id);
    if (!existsSync(destination)) throw new AppError('not_found');
    rmSync(destination, { recursive: true, force: true });
  }
}

/** The commands and skills of installed plugins that are switched on (app-wide). */
export function readPluginContributions(
  homeDir: string,
  isOn: (pluginId: string) => boolean = () => true,
): { commands: PluginCommandContribution[]; skills: PluginSkillContribution[] } {
  const commands: PluginCommandContribution[] = [];
  const skills: PluginSkillContribution[] = [];
  for (const plugin of new PluginStore(homeDir).loaded()) {
    if (!isOn(plugin.item.id)) continue;
    commands.push(...plugin.commands);
    skills.push(...plugin.skills);
  }
  return { commands, skills };
}

/**
 * @primitive attachPlugins
 * @invariants Registers `plugins.*` on the router; install and remove emit `plugins.changed`,
 * `commands.changed` and `skills.changed`; `plugins.openFolder` asks the host (`folder.open`) for the plugins folder.
 * @consumers `registerPluginsFeature`, `packages/engine/test/app-plugins.test.ts`
 */
export function attachPlugins(deps: {
  readonly router: AppRouter;
  readonly store: PluginStore;
  readonly openFolder: () => Promise<void>;
}): void {
  const { router, store } = deps;
  const changed = (): void => {
    router.emit('plugins.changed', {});
    router.emit('commands.changed', {});
    router.emit('skills.changed', {});
  };
  router.handle('plugins.list', () => ({ plugins: store.list() }));
  router.handle('plugins.lookUp', (source) => {
    let lookupId = '';
    lookupId = store.lookUp(source, (result) => {
      router.emit('plugins.found', { lookupId, ...result });
    });
    return { lookupId };
  });
  router.handle('plugins.install', ({ lookupId }) => {
    const id = store.install(lookupId);
    changed();
    return { id };
  });
  router.handle('plugins.remove', ({ id }) => {
    store.remove(id);
    changed();
    return {};
  });
  router.handle('plugins.openFolder', async () => {
    await deps.openFolder();
    return {};
  });
}

/** Plugins: small add-ons from a folder or web address that add commands and skills, never run code. */
export function registerPluginsFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const store = new PluginStore(homedir());
  attachPlugins({
    router: ctx.router,
    store,
    openFolder: async () => {
      const dir = store.pluginsDir();
      mkdirSync(dir, { recursive: true });
      await ctx.host.request('folder.open', { path: dir });
    },
  });
  return undefined;
}
