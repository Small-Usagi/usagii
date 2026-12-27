import type { AutomationRule, ProjectRecord } from '@usagii/shared';
import type { ConditionFacts } from './condition-evaluator';
import type { AutomationServiceDeps } from './service';
import { type TemplateValues, usesGitValues } from './template';

/** What set a rule off. */
export interface TriggerContext {
  /** An event or hook name, `schedule` or `manual`. */
  readonly trigger: string;
  readonly threadId?: string;
  /** Where it happened. */
  readonly project?: ProjectRecord;
  /** An automation caused it. */
  readonly automated?: boolean;
  readonly harnessId?: string;
  readonly toolNames?: readonly string[];
  /** Files the trigger is about. Left out: what is uncommitted in the project. */
  readonly files?: readonly string[];
}

export interface RepositoryState {
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly files: readonly string[];
}

const GIT_PREDICATES: ReadonlySet<string> = new Set([
  'git_branch',
  'git_dirty',
  'modified_files_glob',
]);

export interface Surroundings {
  readonly facts: ConditionFacts;
  readonly values: TemplateValues;
  /** Where the action works. Conditions and values also know the place of a `global` rule. */
  readonly project: ProjectRecord | null;
}

/** What a rule's conditions, variables and action need to know now. Gathers only what the rule asks about. */
export async function lookAround(
  deps: AutomationServiceDeps,
  rule: AutomationRule,
  context: TriggerContext,
): Promise<Surroundings> {
  const { predicates } = rule.conditions;
  const { action } = rule;
  const text =
    action.type === 'prompt' ? action.prompt : action.type === 'shell' ? action.command : '';
  const wantsGit =
    action.type === 'script' ||
    usesGitValues(text) ||
    predicates.some(({ type }) => GIT_PREDICATES.has(type));
  const { projectScope: scope, model } = rule.target;
  // A trigger in the pinned project may come from a worktree of it.
  const pinned = scope.type === 'pinned' && context.project?.projectId !== scope.projectId;
  const place = pinned ? await deps.project(scope.projectId) : (context.project ?? null);
  const [repository, quota, title] = await Promise.all([
    wantsGit && place ? deps.repository(place).catch(() => null) : null,
    predicates.some(({ type }) => type === 'min_quota_remaining_pct')
      ? deps.quotaRemainingPct()
      : () => null,
    context.threadId ? deps.threadTitle(context.threadId).catch(() => undefined) : undefined,
  ]);
  const now = deps.clock.now();
  const files = context.files ?? repository?.files;
  const harnessId = context.harnessId ?? (action.type === 'prompt' ? model?.harnessId : undefined);
  const branch = repository?.branch;
  return {
    project: scope.type === 'global' ? null : place,
    facts: {
      now,
      timezone:
        rule.trigger.kind === 'schedule'
          ? rule.trigger.timezone
          : Intl.DateTimeFormat().resolvedOptions().timeZone,
      activeTurns: deps.activeTurns(),
      quotaRemainingPct: quota,
      ...(place ? { projectId: place.projectId, projectName: place.name } : {}),
      ...(branch ? { branch } : {}),
      ...(repository ? { dirty: repository.files.length > 0 } : {}),
      ...(files ? { files } : {}),
      ...(harnessId ? { harnessId } : {}),
      ...(context.toolNames ? { toolNames: context.toolNames } : {}),
    },
    values: {
      'trigger.type': context.trigger,
      timestamp: new Date(now).toISOString(),
      ...(place ? { 'project.name': place.name, 'project.path': place.rootPath } : {}),
      ...(branch ? { 'git.branch': branch } : {}),
      ...(repository?.headSha ? { 'git.headSha': repository.headSha } : {}),
      ...(context.threadId ? { 'session.id': context.threadId } : {}),
      ...(title ? { 'session.title': title } : {}),
    },
  };
}
