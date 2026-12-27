import {
  AUTOMATION_BRIDGE_TOOL_NAMES,
  AUTOMATION_SCHEDULE_ERRORS,
  type AutomationBridgeToolName,
  type AutomationOrigin,
  type AutomationProposal,
  type AutomationProposalAgentEvent,
  type AutomationRule,
  type AutomationRuleDraft,
  type AutomationTrigger,
  type AutomationWarning,
  automationDraftOf,
  automationProposalInputSchema,
  automationRuleDraftSchema,
  automationScheduleSchema,
  checkSchedule,
  MAX_AUTOMATION_PROPOSALS,
  nextRunsOf,
  type ProjectRecord,
} from '@usagii/shared';
import type { z } from 'zod';
import { AppError } from '../app/router';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import {
  completeRule,
  type Doc,
  describeTarget,
  localZone,
  ProposalError,
  TARGET_CHOICES,
} from './rule-draft';
import type { AutomationService } from './service';
import type { AutomationTargets } from './targets';

const EVENT_BATCH_MS = 16;
/** Cards one chat can have open. */
const MAX_PENDING = 10;
const MAX_ISSUES = 5;

/** Who asks. */
export interface AutomationCaller {
  readonly threadId: string;
  readonly turnId: string;
  readonly subagent?: boolean;
}

/** The `automations` namespace of a script. Without `propose` for a caller that may not suggest anything. */
export interface ScriptAutomations {
  list(): Promise<unknown>;
  previewSchedule(schedule: unknown, count?: unknown): unknown;
  propose?(input: unknown): Promise<unknown>;
}

/** What `DurableChatService` needs for the two bridge tools. */
export type AutomationAgentPort = Pick<AutomationAgentService, 'tools' | 'callTool' | 'inherit'>;

export interface AutomationAgentDeps {
  readonly service: Pick<AutomationService, 'list' | 'listRuns' | 'save' | 'remove' | 'originIn'>;
  readonly worker: { automationOp<T>(method: string, input?: unknown): Promise<T> };
  readonly projectOfThread: (threadId: string) => Promise<ProjectRecord | null>;
  readonly projects: () => Promise<readonly ProjectRecord[]>;
  readonly targets: Pick<
    AutomationTargets,
    'agents' | 'resolve' | 'session' | 'sessionsCalled' | 'snapshot'
  >;
  readonly harnessIds: () => readonly string[];
  readonly now: () => number;
  onEvents(events: AutomationProposalAgentEvent[]): void;
}

const CHOICES: readonly (readonly [RegExp, string])[] = [
  [/^trigger\.kind$/, 'schedule, event, hook'],
  [/^trigger\.schedule\.type$/, 'once, interval, daily, weekly, monthly, cron'],
  [/^action\.type$/, 'prompt, shell, script'],
  ...TARGET_CHOICES,
  [
    /^conditions\.predicates\.\d+\.type$/,
    'project_name, project_id, git_branch, git_dirty, harness_id, tool_name, modified_files_glob, min_quota_remaining_pct, only_when_idle, time_window',
  ],
];

function problems(error: z.ZodError): string {
  return error.issues
    .slice(0, MAX_ISSUES)
    .map(({ path, message }) => {
      const at = path.join('.');
      const choices = CHOICES.find(([pattern]) => pattern.test(at))?.[1];
      return `${at || 'proposal'}: ${choices ? `use one of ${choices}` : message}`;
    })
    .join('; ');
}

export function warningsOf(rule: AutomationRuleDraft | null): AutomationWarning[] {
  if (!rule) return [];
  const { action, target } = rule;
  if (action.type === 'shell' || action.type === 'script') return [action.type];
  return action.type === 'prompt' && target.workspaceMode === 'full-access' ? ['full_access'] : [];
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** One line about a trigger, for agents. The UI has its own, in the user's language. */
export function describeTrigger(trigger: AutomationTrigger): string {
  if (trigger.kind === 'event') return trigger.event;
  if (trigger.kind === 'hook') {
    return trigger.toolMatcher ? `${trigger.hook} (${trigger.toolMatcher})` : trigger.hook;
  }
  const { schedule, timezone } = trigger;
  const text = (): string => {
    switch (schedule.type) {
      case 'once':
        return `once at ${schedule.at}`;
      case 'interval':
        return `every ${schedule.every} ${schedule.unit}`;
      case 'daily':
        return `${schedule.weekdaysOnly ? 'weekdays' : 'daily'} at ${schedule.time}`;
      case 'weekly':
        return `${schedule.daysOfWeek.map((day) => DAYS[day]).join(', ')} at ${schedule.time}`;
      case 'monthly': {
        const days = [...schedule.daysOfMonth, ...(schedule.lastDayOfMonth ? ['last day'] : [])];
        return `monthly on ${days.join(', ')} at ${schedule.time}`;
      }
      case 'cron':
        return `cron ${schedule.expression}`;
    }
  };
  return `${text()} (${timezone})`;
}

/**
 * @primitive AutomationAgentService
 * @invariants
 * - The one thing behind both ways an agent reaches automations: the `automations_*` tools of the `usagii-subagents`
 *   bridge, and the `automations` namespace of a script.
 * - `propose` never changes a rule, whatever the chat's permissions are. It checks everything first, saves the
 *   proposals as `pending` and announces them; several in one call are saved together or not at all.
 * - Only `resolve`, which the UI calls for the user, saves or deletes. It refuses when the rule changed since the
 *   agent looked, and a proposal is carried out at most once.
 * - A chat an automation started or is working in, a side chat it opened, and any subagent, can't propose. That is
 *   checked when the tools are listed and again on every call.
 * @consumers `registerAutomationsFeature`, `DurableChatService`, `createScriptHostBindings`
 */
export class AutomationAgentService {
  private readonly pending: AutomationProposalAgentEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: AutomationAgentDeps) {}

  /** The bridge tools for a turn that starts now. */
  async tools(caller: AutomationCaller): Promise<readonly AutomationBridgeToolName[]> {
    return (await this.mayPropose(caller)) ? AUTOMATION_BRIDGE_TOOL_NAMES : ['automations_list'];
  }

  async callTool(
    caller: AutomationCaller,
    tool: AutomationBridgeToolName,
    args: Readonly<Doc>,
  ): Promise<{ readonly ok: boolean; readonly text: string }> {
    try {
      const reply =
        tool === 'automations_list'
          ? await this.list()
          : await this.propose(caller, args.proposals ?? args);
      return { ok: true, text: JSON.stringify(reply) };
    } catch (error) {
      if (error instanceof ProposalError) return { ok: false, text: error.message };
      console.error(
        `automations: ${tool} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { ok: false, text: 'This did not work.' };
    }
  }

  async scriptSurface(caller: AutomationCaller): Promise<ScriptAutomations> {
    return {
      list: () => this.list(),
      previewSchedule: (schedule, count) => this.previewSchedule(schedule, count),
      ...((await this.mayPropose(caller))
        ? { propose: (input: unknown) => this.propose(caller, input) }
        : {}),
    };
  }

  /** A chat opened from another one counts as part of it. */
  async inherit(from: string, to: string): Promise<void> {
    const origin = await this.originOf(from);
    if (origin) await this.deps.worker.automationOp('putOrigin', { threadId: to, ...origin });
  }

  async listProposals(threadId: string): Promise<AutomationProposal[]> {
    const saved = await this.deps.worker.automationOp<AutomationProposal[]>('listProposals', {
      threadId,
    });
    return Promise.all(
      saved.map(async (proposal) => ({ ...proposal, resolved: await this.namesOf(proposal) })),
    );
  }

  /** The user's answer. `rule` is what they made of the proposal in the builder. */
  resolve(
    id: string,
    decision: 'approve' | 'dismiss',
    rule?: AutomationRuleDraft,
  ): Promise<{ proposal: AutomationProposal; automation: AutomationRule | null }> {
    const run = this.queue.then(() => this.resolveNow(id, decision, rule));
    this.queue = run.catch(() => undefined);
    return run;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.pending.length = 0;
  }

  private async list(): Promise<unknown[]> {
    const { automations } = this.deps.service.list();
    const names = await this.deps.targets.resolve(automations.map(({ target }) => target));
    return Promise.all(
      automations.map(async (rule, i) => {
        const { id, name, enabled, trigger, action } = rule;
        const resolved = names[i];
        return {
          id,
          name,
          enabled,
          triggerSummary: describeTrigger(trigger),
          targetSummary: resolved ? describeTarget(rule, resolved) : '',
          assignedAgentName: action.type === 'prompt' ? (resolved?.agentName ?? null) : null,
          actionType: action.type,
          lastRunStatus: (await this.deps.service.listRuns(id, 1))[0]?.status ?? null,
        };
      }),
    );
  }

  /** The names a proposal shows; those it was made with when it is about nothing any more. */
  private async namesOf({
    rule,
    before,
    resolved,
  }: AutomationProposal): Promise<AutomationProposal['resolved']> {
    const shown = rule ?? before;
    return (shown && (await this.deps.targets.resolve([shown.target]))[0]) ?? resolved;
  }

  private previewSchedule(raw: unknown, count: unknown = 3): { nextRuns: string[] } {
    const parsed = automationScheduleSchema.safeParse(raw);
    if (!parsed.success) throw new ProposalError(problems(parsed.error));
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 10) {
      throw new ProposalError('count: use 1 to 10');
    }
    const zone = localZone();
    const problem = checkSchedule(parsed.data, zone);
    if (problem) throw new ProposalError(AUTOMATION_SCHEDULE_ERRORS[problem]);
    return { nextRuns: isoTimes(nextRunsOf(parsed.data, zone, count, this.deps.now())) };
  }

  private propose(caller: AutomationCaller, raw: unknown): Promise<unknown> {
    const next = this.queue.then(() => this.proposeNow(caller, raw));
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async proposeNow(caller: AutomationCaller, raw: unknown): Promise<unknown> {
    if (!(await this.mayPropose(caller))) {
      throw new ProposalError(
        'Automations and subagents can’t propose automations. Tell the user what you would suggest.',
      );
    }
    const many = Array.isArray(raw);
    const inputs: readonly unknown[] = many ? raw : [raw];
    if (inputs.length === 0 || inputs.length > MAX_AUTOMATION_PROPOSALS) {
      throw new ProposalError(`Send 1 to ${MAX_AUTOMATION_PROPOSALS} proposals.`);
    }
    const open = (await this.listProposals(caller.threadId)).filter(
      ({ status }) => status === 'pending',
    );
    if (open.length + inputs.length > MAX_PENDING) {
      throw new ProposalError('Too many proposals wait for the user. Wait for their answer.');
    }
    const proposals: AutomationProposal[] = [];
    for (const [i, input] of inputs.entries()) {
      try {
        proposals.push(await this.check(caller, input));
      } catch (error) {
        if (!many || !(error instanceof ProposalError)) throw error;
        throw new ProposalError(`Nothing was proposed. ${i + 1}. ${error.message}`);
      }
    }
    await this.deps.worker.automationOp('saveProposals', { proposals });
    for (const proposal of proposals) this.announce(proposal);
    const replies = proposals.map(({ id, rule, before, resolved, nextRuns }) => {
      const shown = rule ?? before;
      return {
        status: 'awaiting_user_approval',
        proposalId: id,
        triggerSummary: shown ? describeTrigger(shown.trigger) : '',
        targetSummary: shown ? describeTarget(shown, resolved) : '',
        nextRuns: isoTimes(nextRuns),
      };
    });
    return many ? replies : replies[0];
  }

  private async check(caller: AutomationCaller, raw: unknown): Promise<AutomationProposal> {
    const input = automationProposalInputSchema.safeParse(raw);
    if (!input.success) throw new ProposalError(problems(input.error));
    const { operation, automationId = null, reason } = input.data;
    const current = this.deps.service.list().automations.find(({ id }) => id === automationId);
    if (automationId && !current) {
      throw new ProposalError('automationId: there is no such automation. Use automations_list.');
    }
    const before = current ? automationDraftOf(current) : null;
    let rule: AutomationRuleDraft | null = null;
    if (operation === 'toggle' && before) rule = { ...before, enabled: !before.enabled };
    if (operation === 'create' || operation === 'update') {
      const { targets, projects, projectOfThread } = this.deps;
      const whole = await completeRule(input.data.rule ?? {}, {
        threadId: caller.threadId,
        before,
        targets,
        projects,
        projectOfThread,
      });
      const parsed = automationRuleDraftSchema.safeParse(whole);
      if (!parsed.success) throw new ProposalError(problems(parsed.error));
      rule = await targets.snapshot(parsed.data);
      if (Bun.deepEquals(rule, before))
        throw new ProposalError('The automation is like that already.');
      this.checkNames(rule);
    }
    const now = this.deps.now();
    const nextRuns =
      rule?.enabled && rule.trigger.kind === 'schedule'
        ? nextRunsOf(rule.trigger.schedule, rule.trigger.timezone, 3, now)
        : [];
    if (rule?.enabled && rule.trigger.kind === 'schedule' && nextRuns.length === 0) {
      throw new ProposalError('trigger.schedule: this time has already passed');
    }
    const shown = rule ?? before;
    const [resolved] = shown ? await this.deps.targets.resolve([shown.target]) : [];
    if (!resolved) throw new ProposalError('automationId: Needed for this operation.');
    return {
      id: crypto.randomUUID(),
      threadId: caller.threadId,
      turnId: caller.turnId,
      operation,
      automationId,
      reason: maskSecretsWithPlaceholders(reason).text.slice(0, 600),
      rule,
      before,
      resolved,
      nextRuns,
      warnings: warningsOf(rule),
      status: 'pending',
      createdAt: now,
      resolvedAt: null,
    };
  }

  /** Names an agent can get wrong although their shape is right. */
  private checkNames({ target: { model }, action }: AutomationRuleDraft): void {
    if (action.type === 'workflow') {
      throw new ProposalError('action.type: workflows can’t run yet. Use prompt, shell or script.');
    }
    const known = this.deps.harnessIds();
    if (model && !known.includes(model.harnessId)) {
      throw new ProposalError(`target.model.harnessId: use one of ${known.join(', ')}`);
    }
  }

  private async resolveNow(
    id: string,
    decision: 'approve' | 'dismiss',
    edited?: AutomationRuleDraft,
  ): Promise<{ proposal: AutomationProposal; automation: AutomationRule | null }> {
    const { service } = this.deps;
    const proposal = await this.deps.worker.automationOp<AutomationProposal | null>('getProposal', {
      id,
    });
    if (!proposal) throw new AppError('not_found');
    if (proposal.status !== 'pending') throw new AppError('already_resolved');
    const { operation, automationId, before } = proposal;
    const approved = decision === 'approve';
    const rule = edited ?? proposal.rule;
    if (approved && automationId) {
      const current = service.list().automations.find((known) => known.id === automationId);
      if (!current || !Bun.deepEquals(automationDraftOf(current), before)) {
        throw new AppError('outdated', 'This automation changed after the proposal was made.');
      }
    }
    if (approved && operation === 'delete' && edited) throw new AppError('malformed');

    // Marked first: after a crash in between, asking again is better than doing it twice.
    const now = this.deps.now();
    const nextRuns =
      approved && edited
        ? edited.enabled && edited.trigger.kind === 'schedule'
          ? nextRunsOf(edited.trigger.schedule, edited.trigger.timezone, 3, now)
          : []
        : proposal.nextRuns;
    const settled: AutomationProposal = {
      ...proposal,
      ...(approved
        ? {
            rule,
            resolved: await this.namesOf({ ...proposal, rule }),
            ...(edited ? { warnings: warningsOf(rule), nextRuns } : {}),
          }
        : {}),
      status: approved ? 'approved' : 'dismissed',
      resolvedAt: now,
    };
    await this.deps.worker.automationOp('saveProposals', { proposals: [settled] });
    let automation: AutomationRule | null = null;
    if (approved) {
      try {
        if (rule) automation = await service.save(rule, automationId ?? undefined);
        else if (automationId) await service.remove(automationId);
      } catch (error) {
        await this.deps.worker.automationOp('saveProposals', { proposals: [proposal] });
        throw error;
      }
    }
    this.announce(settled);
    return { proposal: settled, automation };
  }

  private async mayPropose({ threadId, subagent }: AutomationCaller): Promise<boolean> {
    return !subagent && !(await this.originOf(threadId));
  }

  private async originOf(threadId: string): Promise<AutomationOrigin | null> {
    return (
      this.deps.service.originIn(threadId) ??
      this.deps.worker.automationOp<AutomationOrigin | null>('getOrigin', { threadId })
    );
  }

  private announce(proposal: AutomationProposal): void {
    const { turnId, threadId } = proposal;
    this.pending.push({ v: 1, kind: 'automation_proposal', turnId, threadId, proposal });
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.deps.onEvents(this.pending.splice(0));
    }, EVENT_BATCH_MS);
  }
}

const isoTimes = (times: readonly number[]): string[] =>
  times.map((time) => new Date(time).toISOString());
