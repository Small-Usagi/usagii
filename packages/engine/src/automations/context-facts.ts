import type { AutomationRule, ProjectRecord } from '@usagii/shared';
import type { ConditionFacts } from './condition-evaluator';
import type { RepositoryState } from './service';
import { type TemplateValues, usesGitValues } from './template';

const GIT_PREDICATES: ReadonlySet<string> = new Set([
  'git_branch',
  'git_dirty',
  'modified_files_glob',
]);

export interface LookDeps {
  readonly clock: { now(): number };
  readonly activeTurns: () => number;
  readonly quotaRemainingPct: () => Promise<ConditionFacts['quotaRemainingPct']>;
  readonly project: (projectId: string) => Promise<ProjectRecord | null>;
  readonly repository: (project: ProjectRecord) => Promise<RepositoryState | null>;
  readonly threadTitle: (threadId: string) => Promise<string | undefined>;
}

export interface LookContext {
  readonly trigger: string;
  readonly threadId?: string | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly harnessId?: string | undefined;
  readonly toolNames?: readonly string[] | undefined;
  readonly files?: readonly string[] | undefined;
}

/** Gathers only the local facts and template values a rule actually asks about. */
export async function gatherAutomationContext(
  deps: LookDeps,
  rule: AutomationRule,
  context: LookContext,
): Promise<{
  readonly facts: ConditionFacts;
  readonly values: TemplateValues;
  readonly project: ProjectRecord | null;
}> {
  const { predicates } = rule.conditions;
  const { action } = rule;
  const text =
    action.type === 'prompt' ? action.prompt : action.type === 'shell' ? action.command : '';
  const wantsGit =
    action.type === 'script' ||
    usesGitValues(text) ||
    predicates.some(({ type }) => GIT_PREDICATES.has(type));
  const project = context.project ?? (rule.projectId ? await deps.project(rule.projectId) : null);
  const [repository, quota, title] = await Promise.all([
    wantsGit && project ? deps.repository(project).catch(() => null) : null,
    predicates.some(({ type }) => type === 'min_quota_remaining_pct')
      ? deps.quotaRemainingPct()
      : () => null,
    context.threadId ? deps.threadTitle(context.threadId).catch(() => undefined) : undefined,
  ]);
  const now = deps.clock.now();
  const files = context.files ?? repository?.files;
  const harnessId = context.harnessId ?? (action.type === 'prompt' ? action.harnessId : undefined);
  const branch = repository?.branch;
  return {
    project,
    facts: {
      now,
      timezone:
        rule.trigger.kind === 'schedule'
          ? rule.trigger.timezone
          : Intl.DateTimeFormat().resolvedOptions().timeZone,
      activeTurns: deps.activeTurns(),
      quotaRemainingPct: quota,
      ...(project ? { projectId: project.projectId, projectName: project.name } : {}),
      ...(branch ? { branch } : {}),
      ...(repository ? { dirty: repository.files.length > 0 } : {}),
      ...(files ? { files } : {}),
      ...(harnessId ? { harnessId } : {}),
      ...(context.toolNames ? { toolNames: context.toolNames } : {}),
    },
    values: {
      'trigger.type': context.trigger,
      timestamp: new Date(now).toISOString(),
      ...(project ? { 'project.name': project.name, 'project.path': project.rootPath } : {}),
      ...(branch ? { 'git.branch': branch } : {}),
      ...(repository?.headSha ? { 'git.headSha': repository.headSha } : {}),
      ...(context.threadId ? { 'session.id': context.threadId } : {}),
      ...(title ? { 'session.title': title } : {}),
    },
  };
}
