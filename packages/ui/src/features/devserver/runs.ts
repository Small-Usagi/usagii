import type { DevTarget } from '@usagii/shared';

/** One time a dev server was started from a chat, shown there as a card. */
export interface DevServerRun {
  readonly id: string;
  readonly path: string;
  readonly targetId: string;
  readonly label: string;
  readonly threadId: string;
  /** When the server was first started here; places the card. A restart does not move it. */
  readonly anchorAt: number;
  readonly startedAt: number;
  /** Set once the server stopped. A crashed one stays open until it is started again. */
  readonly endedAt?: number;
}

export function serverKey(path: string, targetId: string): string {
  return `${path}::${targetId}`;
}

export function isLive(target: DevTarget | undefined): boolean {
  return target?.status === 'running' || target?.status === 'starting';
}

/** The runs after one checkout's servers changed: stopped ones end, new ones are added. */
export function latestRuns(
  runs: readonly DevServerRun[],
  path: string,
  targets: readonly DevTarget[],
  restarting: ReadonlySet<string>,
  now: number,
): readonly DevServerRun[] {
  const byId = new Map(targets.map((target) => [target.id, target]));
  const next: DevServerRun[] = [];
  for (const run of runs) {
    const target = run.path === path && run.endedAt === undefined && byId.get(run.targetId);
    if (!target || restarting.has(serverKey(path, target.id))) next.push(run);
    else if (target.status === 'idle') next.push({ ...run, endedAt: now });
    // Started again from another chat: this one's crash is dealt with.
    else if (isLive(target) && target.threadId !== run.threadId) continue;
    else next.push({ ...run, startedAt: target.startedAt ?? run.startedAt });
  }
  for (const target of targets) {
    const { threadId, startedAt } = target;
    if (!isLive(target) || !threadId || startedAt === undefined) continue;
    const known = next.some(
      (run) => run.path === path && run.targetId === target.id && run.endedAt === undefined,
    );
    if (known) continue;
    next.push({
      id: `${serverKey(path, target.id)}::${startedAt}`,
      path,
      targetId: target.id,
      label: target.label,
      threadId,
      anchorAt: startedAt,
      startedAt,
    });
  }
  return next;
}

/** The turn a run's card follows: the last one sent before the server started. */
export function anchorTurnId(
  anchorAt: number,
  turns: readonly { readonly turnId: string; readonly startedAt?: number }[],
): string | undefined {
  const sent = turns.filter((turn) => turn.startedAt !== undefined);
  if (sent.length === 0) return turns.at(-1)?.turnId;
  return (sent.findLast((turn) => (turn.startedAt ?? 0) <= anchorAt) ?? sent[0])?.turnId;
}
