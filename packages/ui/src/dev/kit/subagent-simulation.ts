import type { SubagentStepStatus } from '@usagii/shared';
import { createSignal, onCleanup } from 'solid-js';

/** One step of a kit sample run, with the times the engine would stamp on it. */
export interface KitTimedStep {
  readonly status: SubagentStepStatus;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

/** A kit sample run's progress at one moment. */
export interface KitRunProgress {
  readonly status: 'running' | 'completed';
  readonly currentStep: number;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly steps: readonly KitTimedStep[];
  /** The tool the running step is using; it changes every so often, like a real run's tool calls. */
  readonly activeToolActivity?: string;
}

/** Tool calls the kit cycles through while a step runs. */
export const KIT_TOOL_CALLS = [
  'read composer.tsx',
  'grep planDock',
  'read chat-session.ts',
  'list features/',
];
/** How long each kit tool call lasts, in ms (varied a little so the notches are not evenly spaced). */
const KIT_TOOL_CALL_MS = [700, 1100, 850, 1300];

/**
 * Steps that ran back to back for the given seconds and finished at `endMs`, so finished kit
 * samples show bars sized by how long each step took.
 */
export function kitFinishedSteps(durationsSec: readonly number[], endMs: number): KitTimedStep[] {
  const total = durationsSec.reduce((sum, sec) => sum + sec, 0);
  let at = endMs - total * 1000;
  return durationsSec.map((sec) => {
    const startedAt = Math.round(at);
    at += sec * 1000;
    return { status: 'completed', startedAt, finishedAt: Math.round(at) };
  });
}

/**
 * A kit run that keeps going: each step runs for its own number of seconds, then the next starts,
 * and after the last one the run shows as finished for `holdSec` before starting again. The card
 * animates between these updates on its own, so a few updates a second is enough here.
 */
export function createKitRunSimulation(
  durationsSec: readonly number[],
  holdSec = 2.5,
): () => KitRunProgress {
  const loopMs = (durationsSec.reduce((sum, sec) => sum + sec, 0) + holdSec) * 1000;
  let loopStart = Date.now();
  const [now, setNow] = createSignal(loopStart);
  const id = setInterval(() => {
    const at = Date.now();
    if (at - loopStart >= loopMs) loopStart = at;
    setNow(at);
  }, 200);
  onCleanup(() => clearInterval(id));

  return () => {
    const at = now();
    const base = loopStart;
    const steps: KitTimedStep[] = [];
    let cursor = base;
    let currentStep = durationsSec.length;
    let running = false;
    let activeToolActivity: string | undefined;
    durationsSec.forEach((sec, i) => {
      const end = cursor + sec * 1000;
      if (at >= end) {
        steps.push({ status: 'completed', startedAt: cursor, finishedAt: end });
      } else if (at >= cursor) {
        steps.push({ status: 'running', startedAt: cursor });
        currentStep = i + 1;
        running = true;
        let callAt = cursor;
        let call = 0;
        while (callAt + (KIT_TOOL_CALL_MS[call % KIT_TOOL_CALL_MS.length] ?? 900) <= at) {
          callAt += KIT_TOOL_CALL_MS[call % KIT_TOOL_CALL_MS.length] ?? 900;
          call += 1;
        }
        activeToolActivity = KIT_TOOL_CALLS[(call + i) % KIT_TOOL_CALLS.length];
      } else {
        steps.push({ status: 'pending' });
      }
      cursor = end;
    });
    return {
      status: running ? 'running' : 'completed',
      currentStep,
      startedAt: base,
      ...(running ? { activeToolActivity } : { finishedAt: cursor }),
      steps,
    };
  };
}
