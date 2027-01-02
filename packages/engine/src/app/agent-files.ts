import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import {
  DEFAULT_SUBAGENT_PROFILES,
  SUBAGENT_MAX_DESCRIPTION_CHARS,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  type SubagentProfile,
} from '@usagii/shared';
import {
  normalizeRepoAgent,
  parseAgentMarkdown,
  REPO_AGENT_MAX_FILE_BYTES,
} from '../orchestrator/repo-agents';
import { editFrontmatter, textField } from './frontmatter';
import { AppError } from './router';
import { watchFolder } from './watch-folder';

const AGENT_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
const sha256 = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex');

export type AgentFileScope = 'builtin' | 'user' | 'project';

export interface AgentFileRecord {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly scope: AgentFileScope;
  /** Absolute file path for `user` / `project` agents; `null` for built-in defaults. */
  readonly filePath: string | null;
  /** SHA-256 of normalized file text; `null` for built-in defaults. */
  readonly revision: string | null;
  readonly profile: SubagentProfile;
  readonly warnings: readonly string[];
}

export interface AgentFileError {
  readonly filePath: string;
  readonly scope: Exclude<AgentFileScope, 'builtin'>;
  /** Plain-language explanation of why the file could not be loaded. */
  readonly reason: string;
}

export interface AgentFileListResult {
  readonly agents: readonly AgentFileRecord[];
  readonly errors: readonly AgentFileError[];
}

export interface AgentFileEditableFields {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly harnessId?: string;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly reasoningEffort?: SubagentProfile['reasoningEffort'];
  readonly workspaceMode?: SubagentProfile['workspaceMode'];
  readonly maxTurns?: number;
}

function normalizeText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n');
}

function writeAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, content, 'utf8');
  renameSync(tempPath, filePath);
}

function validateAgentFields(fields: AgentFileEditableFields): void {
  const id = fields.id.trim();
  if (!AGENT_ID_PATTERN.test(id)) {
    throw new AppError('invalid_name');
  }
  if (fields.name.trim() === '') {
    throw new AppError('invalid_name');
  }
  if (fields.description.length > SUBAGENT_MAX_DESCRIPTION_CHARS) {
    throw new AppError('description_too_long');
  }
  if (fields.instructions.length > SUBAGENT_MAX_INSTRUCTIONS_CHARS) {
    throw new AppError('instructions_too_long');
  }
}

/**
 * Rewrites editable agent fields in a Markdown file while keeping any other frontmatter keys
 * intact (so metadata written by other tools survives an edit in Usagii).
 */
export function updateAgentFile(raw: string, fields: AgentFileEditableFields): string {
  const front: Record<string, readonly string[]> = {
    id: textField('id', fields.id.trim()),
    name: textField('name', fields.name.trim()),
    description: textField('description', fields.description.trim()),
  };
  if (fields.harnessId !== undefined) front.harnessId = textField('harnessId', fields.harnessId);
  if (fields.providerId !== undefined)
    front.providerId = textField('providerId', fields.providerId);
  if (fields.modelId !== undefined) front.modelId = textField('modelId', fields.modelId);
  if (fields.reasoningEffort !== undefined) {
    front.reasoningEffort = textField('reasoningEffort', fields.reasoningEffort);
  }
  if (fields.workspaceMode !== undefined) {
    front.workspaceMode = textField('workspaceMode', fields.workspaceMode);
  }
  if (fields.maxTurns !== undefined) {
    front.maxTurns = [`maxTurns: ${String(fields.maxTurns)}`];
  }
  return editFrontmatter(raw, front, fields.instructions);
}

export function serializeAgentFile(fields: AgentFileEditableFields): string {
  return updateAgentFile('', fields);
}

function isInsideDir(rootReal: string, targetPath: string): boolean {
  try {
    const targetReal = realpathSync(targetPath);
    return targetReal === rootReal || targetReal.startsWith(`${rootReal}${sep}`);
  } catch {
    return false;
  }
}

function listMarkdownFiles(dir: string, rootReal?: string): string[] {
  let resolvedRoot = rootReal;
  if (!resolvedRoot) {
    try {
      resolvedRoot = realpathSync(dir);
    } catch {
      return [];
    }
  }
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries.sort()) {
    const fullPath = join(dir, entry);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stats.isSymbolicLink() || !isInsideDir(resolvedRoot, fullPath)) {
      continue;
    }
    if (stats.isDirectory()) {
      files.push(...listMarkdownFiles(fullPath, resolvedRoot));
    } else if (stats.isFile() && entry.toLowerCase().endsWith('.md')) {
      files.push(fullPath);
    }
  }
  return files;
}

/**
 * @primitive AgentFileStore
 * @invariants
 * - Reads Markdown agent files lazily on demand (never scans eagerly at startup).
 * - Precedence: `project` (`<project>/.usagii/agents/**\/*.md`) overrides `user`
 *   (`~/.usagii/agents/**\/*.md`), which overrides built-in defaults (`DEFAULT_SUBAGENT_PROFILES`).
 * - Reuses `parseAgentMarkdown`, `normalizeRepoAgent`, `editFrontmatter`, and `watchFolder`.
 * - Saves check the SHA-256 `revision` before writing atomically via temp-file rename and refuse
 *   stale writes with `AppError('conflict')`.
 * - Malformed or oversized files are returned in `errors` with plain-language reasons rather than
 *   throwing or silently disappearing.
 * @consumers `packages/engine/test/agent-files.test.ts` (ready to wire into Settings & orchestrator)
 */
export class AgentFileStore {
  constructor(
    private readonly homeDir: string,
    private readonly builtIns: readonly SubagentProfile[] = DEFAULT_SUBAGENT_PROFILES,
  ) {}

  userAgentsDir(): string {
    return join(this.homeDir, '.usagii', 'agents');
  }

  projectAgentsDir(projectRoot: string): string {
    return join(projectRoot, '.usagii', 'agents');
  }

  private readDir(
    dir: string,
    scope: Exclude<AgentFileScope, 'builtin'>,
    containerRoot?: string,
  ): { readonly records: AgentFileRecord[]; readonly errors: AgentFileError[] } {
    const records: AgentFileRecord[] = [];
    const errors: AgentFileError[] = [];
    try {
      const dirStats = lstatSync(dir);
      if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
        return { records, errors };
      }
      if (containerRoot && !isInsideDir(realpathSync(containerRoot), dir)) {
        return { records, errors };
      }
    } catch {
      return { records, errors };
    }
    for (const filePath of listMarkdownFiles(dir)) {
      let stats: ReturnType<typeof lstatSync>;
      try {
        stats = lstatSync(filePath);
      } catch (err) {
        errors.push({
          filePath,
          scope,
          reason: `Could not read file metadata: ${err instanceof Error ? err.message : String(err)}.`,
        });
        continue;
      }
      if (stats.size > REPO_AGENT_MAX_FILE_BYTES) {
        errors.push({
          filePath,
          scope,
          reason: `File is ${String(stats.size)} bytes, which exceeds the ${String(REPO_AGENT_MAX_FILE_BYTES)}-byte limit.`,
        });
        continue;
      }
      let raw: string;
      try {
        raw = readFileSync(filePath, 'utf8');
      } catch (err) {
        errors.push({
          filePath,
          scope,
          reason: `Could not read file: ${err instanceof Error ? err.message : String(err)}.`,
        });
        continue;
      }
      const normalized = normalizeText(raw);
      let parsed: ReturnType<typeof parseAgentMarkdown>;
      try {
        parsed = parseAgentMarkdown(normalized);
      } catch (err) {
        errors.push({
          filePath,
          scope,
          reason: `Invalid YAML frontmatter: ${err instanceof Error ? err.message : String(err)}.`,
        });
        continue;
      }
      const relPath = relative(dir, filePath).split(sep).join('/');
      let candidate: ReturnType<typeof normalizeRepoAgent>;
      try {
        candidate = normalizeRepoAgent({
          sourceKind: 'usagii',
          sourcePath: `.usagii/agents/${relPath}`,
          frontmatter: parsed.frontmatter,
          body: parsed.body,
        });
      } catch (err) {
        errors.push({
          filePath,
          scope,
          reason: `Invalid agent definition: ${err instanceof Error ? err.message : String(err)}.`,
        });
        continue;
      }
      records.push({
        id: candidate.profile.id,
        name: candidate.profile.name,
        role: candidate.profile.role,
        scope,
        filePath,
        revision: sha256(normalized.trim()),
        profile: candidate.profile,
        warnings: candidate.warnings,
      });
    }
    return { records, errors };
  }

  /**
   * Lists effective agents with `project > user > builtin` precedence, alongside any file errors.
   */
  list(projectRoot?: string): AgentFileListResult {
    const byId = new Map<string, AgentFileRecord>();
    const errors: AgentFileError[] = [];

    for (const profile of this.builtIns) {
      byId.set(profile.id, {
        id: profile.id,
        name: profile.name,
        role: profile.role,
        scope: 'builtin',
        filePath: null,
        revision: null,
        profile,
        warnings: [],
      });
    }

    const user = this.readDir(this.userAgentsDir(), 'user');
    errors.push(...user.errors);
    for (const rec of user.records) byId.set(rec.id, rec);

    if (projectRoot) {
      const project = this.readDir(this.projectAgentsDir(projectRoot), 'project', projectRoot);
      errors.push(...project.errors);
      for (const rec of project.records) byId.set(rec.id, rec);
    }

    return { agents: [...byId.values()], errors };
  }

  read(id: string, projectRoot?: string): AgentFileRecord {
    const found = this.list(projectRoot).agents.find((entry) => entry.id === id);
    if (!found) throw new AppError('not_found');
    return found;
  }

  /** Creates a new Markdown agent file under user scope (or project scope when `projectRoot` is given). */
  create(fields: AgentFileEditableFields, projectRoot?: string): AgentFileRecord {
    validateAgentFields(fields);
    const id = fields.id.trim();
    const scopeDir = projectRoot ? this.projectAgentsDir(projectRoot) : this.userAgentsDir();
    const targetPath = join(scopeDir, `${id}.md`);
    try {
      statSync(targetPath);
      throw new AppError('already_exists');
    } catch (err) {
      if (err instanceof AppError) throw err;
    }
    writeAtomic(targetPath, serializeAgentFile(fields));
    return this.read(id, projectRoot);
  }

  /** Updates an existing Markdown agent file if its SHA-256 `revision` still matches disk. */
  save(
    fields: AgentFileEditableFields & { readonly revision: string },
    projectRoot?: string,
  ): AgentFileRecord {
    validateAgentFields(fields);
    const existing = this.read(fields.id.trim(), projectRoot);
    if (!existing.filePath || existing.scope === 'builtin') {
      throw new AppError('not_found');
    }
    const scopeDir =
      existing.scope === 'project' && projectRoot
        ? this.projectAgentsDir(projectRoot)
        : this.userAgentsDir();
    try {
      const scopeReal = realpathSync(scopeDir);
      if (
        lstatSync(existing.filePath).isSymbolicLink() ||
        !isInsideDir(scopeReal, existing.filePath)
      ) {
        throw new AppError('not_found');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('conflict');
    }
    let raw: string;
    try {
      raw = readFileSync(existing.filePath, 'utf8');
    } catch {
      throw new AppError('conflict');
    }
    if (sha256(normalizeText(raw).trim()) !== fields.revision) {
      throw new AppError('conflict');
    }
    writeAtomic(existing.filePath, updateAgentFile(raw, fields));
    return this.read(fields.id.trim(), projectRoot);
  }

  /** Removes a user or project agent Markdown file. Refuses to delete built-in defaults. */
  delete(id: string, projectRoot?: string): void {
    const existing = this.read(id, projectRoot);
    if (!existing.filePath || existing.scope === 'builtin') {
      throw new AppError('not_found');
    }
    const scopeDir =
      existing.scope === 'project' && projectRoot
        ? this.projectAgentsDir(projectRoot)
        : this.userAgentsDir();
    try {
      const scopeReal = realpathSync(scopeDir);
      if (
        lstatSync(existing.filePath).isSymbolicLink() ||
        !isInsideDir(scopeReal, existing.filePath)
      ) {
        throw new AppError('not_found');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('not_found');
    }
    rmSync(existing.filePath, { force: true });
  }

  /**
   * One-way migration helper: writes custom profiles that do not yet have a `.md` file into
   * `~/.usagii/agents/<id>.md` without overwriting existing files.
   */
  exportMissingProfiles(profiles: readonly SubagentProfile[]): {
    readonly exported: readonly string[];
    readonly skipped: readonly string[];
  } {
    const builtInIds = new Set(this.builtIns.map((p) => p.id));
    const existingIds = new Set(
      this.list()
        .agents.filter((a) => a.scope !== 'builtin')
        .map((a) => a.id),
    );
    const exported: string[] = [];
    const skipped: string[] = [];
    for (const profile of profiles) {
      const id = profile.id.trim();
      if (builtInIds.has(id) || existingIds.has(id) || !AGENT_ID_PATTERN.test(id)) {
        skipped.push(profile.id);
        continue;
      }
      try {
        this.create({
          id,
          name: profile.name,
          description: profile.role,
          instructions: profile.instructions ?? '',
          harnessId: profile.harnessId,
          providerId: profile.providerId,
          modelId: profile.modelId,
          reasoningEffort: profile.reasoningEffort,
          workspaceMode: profile.workspaceMode,
          maxTurns: profile.maxTurns,
        });
        exported.push(id);
      } catch {
        skipped.push(profile.id);
      }
    }
    return { exported, skipped };
  }

  /** Watches the user agents folder (and optional project folder) for external edits. */
  watch(onChange: () => void, projectRoot?: string): () => void {
    const stops = [watchFolder(this.userAgentsDir(), onChange)];
    if (projectRoot) {
      stops.push(watchFolder(this.projectAgentsDir(projectRoot), onChange));
    }
    return () => {
      for (const stop of stops) stop();
    };
  }
}
