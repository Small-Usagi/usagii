import type { AutomationConditions, AutomationPredicate, ConditionTrace } from '@usagii/shared';
import { globMatch, matchesPathGlob, matchesToolGlob } from '../orchestrator/agent-hook-runner';

/** What the guards look at. A fact that doesn't apply, such as a branch outside Git, is left out. */
export interface ConditionFacts {
  readonly now: number;
  readonly timezone: string;
  readonly activeTurns: number;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly branch?: string;
  readonly dirty?: boolean;
  readonly harnessId?: string;
  /** Every name the tool goes by. */
  readonly toolNames?: readonly string[];
  readonly files?: readonly string[];
  /** Lowest remaining percentage in the readings already held, or null when there is none. Never asks a vendor. */
  readonly quotaRemainingPct: (accountId?: string) => number | null;
}

function minuteOfDay(now: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return part('hour') * 60 + part('minute');
}

function minutes(time: string): number {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
}

type Verdict = Omit<ConditionTrace, 'type'>;

function known<T>(fact: T | undefined, note: string, test: (value: T) => boolean): Verdict {
  return fact === undefined ? { passed: false, note } : { passed: test(fact) };
}

/** `matcher` holds names or globs separated by `|`. */
export function matchesTool(matcher: string, names: readonly string[]): boolean {
  return matcher
    .split('|')
    .some((glob) => names.some((name) => matchesToolGlob(glob.trim(), name)));
}

function check(predicate: AutomationPredicate, facts: ConditionFacts): Verdict {
  switch (predicate.type) {
    case 'project_name':
      return known(
        facts.projectName,
        'no_project',
        (name) => name.toLowerCase() === predicate.value.toLowerCase(),
      );
    case 'project_id':
      return known(facts.projectId, 'no_project', (id) => id === predicate.value);
    case 'git_branch':
      return known(facts.branch, 'no_branch', (branch) => globMatch(predicate.value, branch));
    case 'git_dirty':
      return known(facts.dirty, 'no_repository', (dirty) => dirty === predicate.value);
    case 'harness_id':
      return known(facts.harnessId, 'no_harness', (id) => id === predicate.value);
    case 'tool_name':
      return known(facts.toolNames, 'no_tool', (names) => matchesTool(predicate.value, names));
    case 'modified_files_glob':
      return known(facts.files, 'no_repository', (files) =>
        files.some((file) => matchesPathGlob(predicate.value, file)),
      );
    case 'min_quota_remaining_pct': {
      const left = facts.quotaRemainingPct(predicate.accountId);
      // Nothing is read yet after a start: a missing number must not silently stop a schedule.
      if (left === null) return { passed: true, note: 'quota_uncached' };
      return { passed: left >= predicate.value, note: `${Math.floor(left)}%` };
    }
    case 'only_when_idle':
      return { passed: facts.activeTurns === 0 };
    case 'time_window': {
      const at = minuteOfDay(facts.now, facts.timezone);
      const start = minutes(predicate.startHHmm);
      const end = minutes(predicate.endHHmm);
      return { passed: start <= end ? at >= start && at < end : at >= start || at < end };
    }
  }
}

/**
 * @primitive evaluateConditions
 * @invariants
 * - Pure and local: no process, model or network call. Every guard is checked, so the trace is complete.
 * - No guards means pass, also for `any`. A guard whose fact is missing fails with a note, except the quota one,
 *   which passes with `quota_uncached`.
 * @consumers `AutomationService`
 */
export function evaluateConditions(
  { matchMode, predicates }: AutomationConditions,
  facts: ConditionFacts,
): { readonly passed: boolean; readonly trace: ConditionTrace[] } {
  const trace = predicates.map((p) => ({ type: p.type, ...check(p, facts) }));
  const passed =
    trace.length === 0 ||
    (matchMode === 'all' ? trace.every((t) => t.passed) : trace.some((t) => t.passed));
  return { passed, trace };
}
