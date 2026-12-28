import { type AutomationRule, missedRunPolicyOf, nextRunsOf } from '@usagii/shared';
import type { AutomationRow } from '../db/automation-store';

/** Later than this and a run counts as missed: the app was closed or the computer slept. */
export const MISSED_AFTER_MS = 60_000;
/**
 * Longest single wait. `setTimeout` can't count further than 24 days, and it may stand still while the computer
 * sleeps, so a far-away run is armed again in steps.
 */
const MAX_WAIT_MS = 15 * 60_000;
const JITTER_MIN_MS = 500;
const JITTER_MAX_MS = 2_000;

export interface ScheduleClock {
  now(): number;
  /** Returns a function that cancels it. */
  after(ms: number, run: () => void): () => void;
  random(): number;
}

export const systemClock: ScheduleClock = {
  now: Date.now,
  after(ms, run) {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
  random: Math.random,
};

export interface ScheduleRunnerDeps {
  readonly clock: ScheduleClock;
  rows(): readonly AutomationRow[];
  /** Moves the plan on in the database. False when it had already moved. */
  claim(
    rule: AutomationRule,
    due: number,
    nextRunAt: number | null,
    disable: boolean,
  ): Promise<boolean>;
  fire(automationId: string): void;
}

/** When a rule runs next, or null for events, hooks and rules that are off. */
export function planNext(
  rule: Pick<AutomationRule, 'enabled' | 'trigger'>,
  after: number,
  anchorAt: number,
): number | null {
  if (!rule.enabled || rule.trigger.kind !== 'schedule') return null;
  const { schedule, timezone } = rule.trigger;
  return nextRunsOf(schedule, timezone, 1, after, anchorAt)[0] ?? null;
}

/**
 * @primitive AutomationScheduleRunner
 * @invariants
 * - One timer, armed for the next due run. No polling and no operating system scheduler.
 * - The plan is moved past now, in the database, before anything starts. However many runs were missed, at most
 *   one starts, 0.5 to 2 seconds later, and none when the policy is `skip`.
 * - A `once` rule switches itself off. Stopped, it keeps plans as they are, so resuming applies the same policy.
 * @consumers `AutomationService`
 */
export class AutomationScheduleRunner {
  private cancelTimer: (() => void) | undefined;
  private readonly delayed = new Set<() => void>();
  private running = false;
  private checking: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ScheduleRunnerDeps) {}

  start(): Promise<void> {
    this.running = true;
    return this.check();
  }

  stop(): void {
    this.running = false;
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    for (const cancel of this.delayed) cancel();
    this.delayed.clear();
  }

  /** Starts what is due and arms the timer again. Also called when the window gets focus, after a sleep. */
  check(): Promise<void> {
    this.checking = this.checking
      .then(() => this.checkNow())
      .catch((error: unknown) => {
        console.error(
          `automations: schedule check failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return this.checking;
  }

  private async checkNow(): Promise<void> {
    if (!this.running) return;
    const { clock } = this.deps;
    const now = clock.now();
    for (const { rule, anchorAt } of this.deps.rows()) {
      const due = rule.nextRunAt;
      if (due === null || due > now || rule.trigger.kind !== 'schedule') continue;
      const missed = now - due > MISSED_AFTER_MS;
      const runs = !missed || missedRunPolicyOf(rule.trigger) === 'run_once';
      const once = rule.trigger.schedule.type === 'once';
      if (!(await this.deps.claim(rule, due, planNext(rule, now, anchorAt), once))) continue;
      if (!this.running || !runs) continue;
      if (missed) {
        const wait = JITTER_MIN_MS + clock.random() * (JITTER_MAX_MS - JITTER_MIN_MS);
        const cancel = clock.after(wait, () => {
          this.delayed.delete(cancel);
          this.deps.fire(rule.id);
        });
        this.delayed.add(cancel);
      } else this.deps.fire(rule.id);
    }
    this.arm();
  }

  private arm(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    if (!this.running) return;
    const plans = this.deps.rows().flatMap(({ rule }) => rule.nextRunAt ?? []);
    if (plans.length === 0) return;
    const wait = Math.max(0, Math.min(...plans) - this.deps.clock.now());
    this.cancelTimer = this.deps.clock.after(Math.min(wait, MAX_WAIT_MS), () => void this.check());
  }
}
