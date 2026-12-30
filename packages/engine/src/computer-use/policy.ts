import {
  type ComputerAppPolicy,
  type ComputerAppRule,
  type ComputerSettings,
  projectScope,
} from '@usagii/shared';
import type { AppSettingsService } from '../app/settings';

/** A program by its file name, and which one of that name it is. */
interface Program {
  readonly app: string;
  readonly path: string;
}

export interface AppPolicy {
  readonly policy: ComputerAppPolicy;
  /** The user allowed a program with this file name, but not this one. */
  readonly lookAlike: boolean;
  /** Allowed by a rule from before Usagii kept paths. */
  readonly unpinned: boolean;
}

/**
 * @primitive computerAppPolicy
 * @invariants
 * - "Never" counts for every program with that file name. "Always allow" counts only for the program it was given
 *   to: any other one with the same file name is treated like an app without a rule.
 * - A rule without a path still allows; `pinComputerRule` then ties it to the program it was used for.
 * @consumers `ComputerTurn`, `packages/engine/test/computer-policy.test.ts`
 */
export function computerAppPolicy(settings: ComputerSettings, { app, path }: Program): AppPolicy {
  const rules = settings.apps.filter((rule) => sameName(rule, app));
  const has = (policy: ComputerAppPolicy) => rules.some((rule) => rule.policy === policy);
  const answer = (policy: ComputerAppPolicy, more: Partial<AppPolicy> = {}): AppPolicy => ({
    policy,
    lookAlike: false,
    unpinned: false,
    ...more,
  });
  if (has('deny')) return answer('deny');
  const allows = rules.filter((rule) => rule.policy === 'allow');
  const pathLower = path.toLowerCase();
  if (allows.some((rule) => rule.path?.toLowerCase() === pathLower)) return answer('allow');
  if (allows.some((rule) => rule.path === undefined)) return answer('allow', { unpinned: true });
  if (has('ask')) return answer('ask');
  return answer(settings.rest, { lookAlike: allows.length > 0 });
}

const sameName = (rule: ComputerAppRule, app: string): boolean =>
  rule.id.toLowerCase() === app.toLowerCase();

/** Ties an "Always allow" from before Usagii kept paths to the program it was just used for. */
export async function pinComputerRule(
  settings: Pick<AppSettingsService, 'stored' | 'get' | 'patch'>,
  project: string | null,
  { app, path }: Program,
): Promise<void> {
  const stored = await settings.stored('computer');
  // The project's own list when it has one, or else the app's: a pin must not turn one into the other.
  const own = project && stored.projects[projectScope(project, stored)]?.apps ? project : null;
  const { apps } = await settings.get('computer', own);
  const isOpen = (rule: ComputerAppRule) =>
    rule.policy === 'allow' && rule.path === undefined && sameName(rule, app);
  if (!apps.some(isOpen)) return;
  await settings.patch(
    'computer',
    { apps: apps.map((rule) => (isOpen(rule) ? { ...rule, path } : rule)) },
    own,
  );
}
