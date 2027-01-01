import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  type AppCommand,
  type AppMethodArgs,
  COMMAND_SHELL_MAX,
  type EnvelopePillInput,
  fitEnvelopeToBytes,
  type ProjectRecord,
  parseTemplate,
  type Snippet,
  serializeUserTurnEnvelope,
  type ToolPermissionRule,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import { contextValue, type TemplateValues, usesGitValues } from '../automations/template';
import { loadSnippets } from '../composer/command-loader';
import {
  type CommandOutput,
  type RenderedCommand,
  renderCommand,
  templateShellCommands,
} from '../composer/command-renderer';
import { TokenCounter } from '../context/tokenizer';
import { defaultGitExec } from '../git/service';
import { gitArgvFor } from '../git/which-git';
import { evaluatePermissionRules, loadPermissionRules } from '../security/permission-rules';
import { InlineShellRunner, type InlineShellRunnerOptions } from '../shell/inline-shell-runner';
import type { AppFeatureContext } from './features';
import { projectFolder } from './project-overrides';
import { AppError, type AppRouter } from './router';

type RenderCall = AppMethodArgs<'commands.render'>;
type ChatOf = RenderCall['chat'];

/** The folder a chat works in and what applies there. */
export interface CommandPlace {
  readonly root: string;
  readonly distro?: string | undefined;
  readonly rules: readonly ToolPermissionRule[];
  readonly env: Readonly<Record<string, string>>;
}

export interface CommandRenderingDeps {
  readonly router: AppRouter;
  /** What the `/` menu offers in a project. */
  readonly list: (project?: string) => Promise<readonly AppCommand[]>;
  readonly place: (chat: ChatOf) => Promise<CommandPlace | null>;
  readonly values: (
    chat: ChatOf,
    place: CommandPlace | null,
    withGit: boolean,
  ) => Promise<TemplateValues>;
  readonly attachment: (chat: ChatOf, ref: string) => Promise<EnvelopePillInput | null>;
  readonly snippets: (place: CommandPlace | null) => readonly Snippet[];
  /** What every run shares; it holds no event sink, so these runs never show up as chat cards. */
  readonly shell: Pick<InlineShellRunnerOptions, 'processRunner' | 'artifactStore' | 'platform'>;
}

/** One command of a file may take this long. */
const SHELL_TIMEOUT_MS = 60_000;

/** Runs the commands of one call in the chat's folder, under its permission rules. */
function createShell(
  deps: CommandRenderingDeps,
  chat: ChatOf,
  place: CommandPlace,
  approved: boolean,
): (command: string) => Promise<CommandOutput> {
  const tokens = new TokenCounter();
  const threadId = chat.threadId ?? '';
  const runner = new InlineShellRunner({
    ...deps.shell,
    tokenCounter: tokens,
    getWorktreePath: () => place.root,
    getWslDistro: () => place.distro,
    getProfileEnv: () => place.env,
    getPermissionRules: () => place.rules,
    defaultTimeoutMs: SHELL_TIMEOUT_MS,
  });
  return async (command) => {
    const run = { threadId, runId: `cmd_${randomUUID()}`, command };
    let done = await runner.runInline(run);
    if (done.status === 'pending_approval' && approved) {
      done = await runner.runInline({ ...run, approved: true });
    }
    if (done.status === 'denied' || done.status === 'pending_approval') {
      throw new AppError('command_denied');
    }
    const output = done.llmExcerpt ?? done.output;
    const text = [
      // A chat that doesn't exist yet can't look the rest up later.
      chat.threadId
        ? output
        : output.replace(/Full masked output stored in artifact .*?\.{3}$/m, '...'),
      ...(done.exitCode === 0 || done.llmExcerpt ? [] : [`[exit_code=${done.exitCode ?? 'null'}]`]),
      ...(done.errorMessage ? [done.errorMessage] : []),
    ]
      .filter(Boolean)
      .join('\n');
    return { text, tokenCount: tokens.countTokens(text) };
  };
}

/** The user turn of a rendered message, with its attachments cut so that it can be sent. */
function toUserTurn({ prompt, pills }: RenderedCommand): string {
  if (!prompt) throw new AppError('empty_prompt');
  const turn = serializeUserTurnEnvelope({
    prompt,
    pills: fitEnvelopeToBytes(prompt, pills, USER_TURN_PROMPT_MAX_BYTES),
  });
  if (Buffer.byteLength(turn) > USER_TURN_PROMPT_MAX_BYTES) throw new AppError('prompt_too_long');
  return turn;
}

const sameCommands = (a: readonly string[], b: readonly string[] | undefined): boolean =>
  a.length === b?.length && a.every((command, i) => command === b[i]);

/**
 * @primitive attachCommandRendering (`commands.render`)
 * @invariants
 * - The file is read again for every call, so what runs is what is on disk now, and an approval counts only for
 *   exactly those shell commands.
 * - Shell commands of the user's own files run at once. A file that came with a repo or a plugin asks first, and so
 *   does any command a permission rule says to ask about. A denied command stops the whole message.
 * - Commands run through `InlineShellRunner`: masked output, long output kept as an artifact, one at a time.
 * - Without shell commands the message is the answer; with them it follows as `commands.rendered`.
 * @consumers `registerCommandsFeature`, `packages/engine/test/command-renderer.integration.test.ts`
 */
export function attachCommandRendering(deps: CommandRenderingDeps): void {
  const { router } = deps;
  router.handle('commands.render', async (call) => {
    const { chat, id, approved } = call;
    const command = (await deps.list(call.project)).find(({ name }) => name === call.name);
    if (!command?.template) throw new AppError('not_found');
    const place = await deps.place(chat);
    const nodes = parseTemplate(
      command.template,
      (command.argumentsSchema ?? []).map(({ name }) => name),
    );
    const shellCommands = templateShellCommands(nodes);
    if (shellCommands.length > 0) {
      if (!place) throw new AppError('no_project');
      if (shellCommands.length > COMMAND_SHELL_MAX) throw new AppError('too_many_commands');
      const decisions = shellCommands.map(
        (argument) =>
          evaluatePermissionRules(place.rules, {
            toolName: 'Bash',
            argument,
            worktreeRoot: place.root,
          }).decision,
      );
      if (decisions.includes('deny')) throw new AppError('command_denied');
      const asks = command.origin !== 'own' || decisions.includes('ask');
      if (asks && !sameCommands(shellCommands, approved)) {
        const { origin, file } = command;
        return { state: 'ask', commands: shellCommands, origin, ...(file ? { file } : {}) };
      }
    }
    const snippets = deps.snippets(place);
    const snippetOf = (name: string) =>
      snippets.find((snippet) => snippet.name.toLowerCase() === name.toLowerCase());
    // A snippet the file names can hold `{{git.branch}}` too.
    const bodies = nodes.flatMap((node) =>
      node.type === 'snippet' ? [snippetOf(node.token.name)?.body ?? ''] : [],
    );
    const values = await deps.values(
      chat,
      place,
      [command.template, ...bodies].some(usesGitValues),
    );
    const render = async (): Promise<string> =>
      toUserTurn(
        await renderCommand(command, call, {
          contextValue: (name) => contextValue(values, name),
          runShell: place
            ? createShell(deps, chat, place, approved !== undefined)
            : () => Promise.reject(new AppError('no_project')),
          attachment: (ref) => deps.attachment(chat, ref),
          snippet: snippetOf,
        }),
      );
    if (shellCommands.length === 0) return { state: 'done', prompt: await render() };
    void render().then(
      (prompt) => router.emit('commands.rendered', { id, prompt }),
      (error: unknown) => {
        if (!(error instanceof AppError)) {
          console.error(
            `commands.render: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        router.emit('commands.rendered', {
          id,
          error: error instanceof AppError ? error.code : 'failed',
        });
      },
    );
    return { state: 'running' };
  });
}

/** Where commands run and what they can name, from the running engine. */
export function commandPlaces(
  ctx: AppFeatureContext,
  home: string,
): Omit<CommandRenderingDeps, 'router' | 'list'> {
  const projectOf = async (root: string): Promise<ProjectRecord | undefined> => {
    const owner = await ctx.projectOverrides.owner(root);
    const projects = await ctx.worker.projectOp<ProjectRecord[]>('listProjects', undefined);
    return projects.find((project) => project.rootPath === owner);
  };
  return {
    place: async ({ threadId, project }) => {
      if (threadId) {
        const found = await ctx.chat.resolveInlineShellContext(threadId);
        return found.worktreePath
          ? {
              root: found.worktreePath,
              distro: found.wslDistro,
              rules: found.permissionRules,
              env: found.projectEnv,
            }
          : null;
      }
      if (!project) return null;
      return {
        root: project,
        distro: (await projectOf(project))?.distro ?? undefined,
        rules: loadPermissionRules({ worktreeRoot: project }),
        env: await ctx.projectOverrides.env(project),
      };
    },
    values: async ({ threadId }, place, withGit) => {
      const git = async (...args: string[]): Promise<string | undefined> => {
        if (!place || !withGit) return undefined;
        const result = await defaultGitExec([
          ...gitArgvFor(place.root, place.distro),
          ...args,
        ]).catch(() => null);
        return result?.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
      };
      const [branch, headSha, title, project] = await Promise.all([
        git('branch', '--show-current'),
        git('rev-parse', 'HEAD'),
        threadId
          ? ctx.chat.describeThread(threadId).then(
              (thread) => thread.title,
              () => undefined,
            )
          : undefined,
        place ? projectOf(place.root).catch(() => undefined) : undefined,
      ]);
      return {
        'trigger.type': 'manual',
        timestamp: new Date().toISOString(),
        ...(place
          ? { 'project.name': project?.name ?? basename(place.root), 'project.path': place.root }
          : {}),
        ...(branch ? { 'git.branch': branch } : {}),
        ...(headSha ? { 'git.headSha': headSha } : {}),
        ...(threadId ? { 'session.id': threadId } : {}),
        ...(title ? { 'session.title': title } : {}),
      };
    },
    attachment: async (chat, ref) => {
      const pill = await (await ctx.chat.composerResolver(chat)).resolve(ref);
      // The send reads it again, so the message only names it.
      return pill && { prefix: pill.prefix, kind: pill.kind, ref: pill.ref, label: pill.label };
    },
    snippets: (place) =>
      loadSnippets({
        ...(place ? { worktreeRoot: projectFolder(place.root, place.distro) } : {}),
        userHomeDir: home,
      }),
    shell: {
      processRunner: ctx.processRunner,
      artifactStore: ctx.inlineShell.getArtifactStore(),
    },
  };
}
