import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AccountUsage, ProviderRecord, UsageWindow } from '@usagii/shared';
import { runCliCommand } from '../acp/probe';
import { buildSafeChildEnv } from '../acp/transport/process-tree';
import type { DurableChatLifecycle } from '../turns/durable-chat';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

/** Minutes a time zone is ahead of UTC at a moment. */
function zoneOffset(at: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute', number>;
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return Math.round((local - at) / 60_000);
}

/** Reads `Dec 24, 6:30am (Asia/Tokyo)` or `6am (Asia/Tokyo)`: the next such moment. */
export function parseResetTime(text: string, now: number): number | undefined {
  const match =
    /^(?:([a-z]{3})[a-z]* (\d{1,2})(?:,| at) )?(\d{1,2})(?::(\d{2}))? ?([ap]m) \(([^)]+)\)$/i.exec(
      text.trim(),
    );
  if (!match) return undefined;
  const [, monthName, day, hour, minute, half, zone = ''] = match;
  const hours = (Number(hour) % 12) + (half?.toLowerCase() === 'pm' ? 12 : 0);
  try {
    const here = new Date(now + zoneOffset(now, zone) * 60_000);
    const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) : here.getUTCMonth();
    if (month < 0) return undefined;
    const moment = (year: number, date: number): number => {
      const wall = Date.UTC(year, month, date, hours, Number(minute ?? 0));
      return wall - zoneOffset(wall - zoneOffset(wall, zone) * 60_000, zone) * 60_000;
    };
    const year = here.getUTCFullYear();
    if (!monthName) {
      const today = moment(year, here.getUTCDate());
      return today > now ? today : moment(year, here.getUTCDate() + 1);
    }
    const at = moment(year, Number(day));
    // Read in December, a date in January is next year's.
    return at < now - 180 * 86_400_000 ? moment(year + 1, Number(day)) : at;
  } catch {
    // Not a time zone this computer knows.
    return undefined;
  }
}

/** Reads the answer of Claude Code's own `/usage`. Null when it names no limits, as with an API key. */
export function parseClaudeUsage(
  text: string,
  now: number,
): { readonly short?: UsageWindow; readonly weekly?: UsageWindow } | null {
  const read = (name: string): UsageWindow | undefined => {
    const line = text.split('\n').find((candidate) => candidate.startsWith(`${name}:`));
    const used = line && /(\d+(?:\.\d+)?)% used/.exec(line);
    if (!line || !used) return undefined;
    const resetsAt = parseResetTime(/resets (.+)$/.exec(line.trim())?.[1] ?? '', now);
    return {
      usedPct: Math.min(100, Number(used[1])),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    };
  };
  const short = read('Current session');
  const weekly = read('Current week (all models)');
  if (!short && !weekly) return null;
  return { ...(short ? { short } : {}), ...(weekly ? { weekly } : {}) };
}

/** An account that can say how much of it is used. */
export interface UsageSource {
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  /** Installed, signed in and switched on. */
  ready(): Promise<boolean>;
  /** Null when the account has no limits; throws when it can't be asked now. */
  read(): Promise<Pick<AccountUsage, 'short' | 'weekly'> | null>;
}

const EVERY_MS = 10 * 60_000;
const AFTER_FAILURE_MS = 2 * 60_000;
const AFTER_REPLY_MS = 60_000;

export interface AttachUsageDeps {
  readonly router: AppRouter;
  readonly sources: readonly UsageSource[];
  readonly chat: { observeLifecycle(observer: DurableChatLifecycle): () => void };
  readonly now?: () => number;
  /** How often to look whether a reading is due. */
  readonly tickMs?: number;
}

/**
 * @primitive attachUsage
 * @invariants
 * - Numbers come only from the vendor's own program; nothing is estimated and no credential file is read.
 * - Reads each ready account every 10 minutes and at most once a minute after replies, one at a time.
 * - A failed reading keeps the last one. A limit that has started over since then is left out until it is read
 *   again, and an account that is signed out, switched off or has no limits disappears.
 * - `usage.refresh` returns at once; `usage.changed` follows, also when nothing changed.
 * @consumers `registerUsageFeature`, `packages/engine/test/app-usage.test.ts`
 */
export function attachUsage(deps: AttachUsageDeps): AppFeatureHandle {
  const { router, sources } = deps;
  const now = deps.now ?? Date.now;
  const known = new Map<string, AccountUsage>();
  const nextAt = new Map<string, number>();
  let sent = '[]';
  let running: Promise<void> | undefined;
  let disposed = false;

  const list = (): AccountUsage[] =>
    sources.flatMap(({ id }) => {
      const usage = known.get(id);
      if (!usage) return [];
      const { short, weekly, ...account } = usage;
      const open = (window?: UsageWindow): boolean =>
        window !== undefined && (window.resetsAt === undefined || window.resetsAt > now());
      if (!open(short) && !open(weekly)) return [];
      return [
        {
          ...account,
          ...(open(short) ? { short } : {}),
          ...(open(weekly) ? { weekly } : {}),
        } as AccountUsage,
      ];
    });

  const send = (always: boolean): void => {
    const accounts = list();
    const key = JSON.stringify(accounts.map(({ readAt: _readAt, ...usage }) => usage));
    if (disposed || (!always && key === sent)) return;
    sent = key;
    router.emit('usage.changed', { accounts });
  };

  const readDue = async (): Promise<void> => {
    for (const source of sources) {
      const { id, providerId, label } = source;
      if (disposed || now() < (nextAt.get(id) ?? 0)) continue;
      if (!(await source.ready().catch(() => false))) {
        known.delete(id);
        continue;
      }
      try {
        const windows = await source.read();
        nextAt.set(id, now() + EVERY_MS);
        if (windows) known.set(id, { id, providerId, label, ...windows, readAt: now() });
        else known.delete(id);
      } catch {
        nextAt.set(id, now() + AFTER_FAILURE_MS);
      }
    }
  };
  const run = (always = false): Promise<void> => {
    running ??= readDue().finally(() => {
      running = undefined;
    });
    return running.then(() => send(always));
  };
  const runQuietly = (always?: boolean): void => {
    void run(always).catch(() => undefined);
  };

  router.handle('usage.list', () => ({ accounts: list() }));
  router.handle('usage.refresh', () => {
    const before = running ?? Promise.resolve();
    void before
      .then(() => {
        nextAt.clear();
        return run(true);
      })
      .catch(() => undefined);
    return {};
  });
  const stop = deps.chat.observeLifecycle({
    onTurnFinished: () => {
      for (const { id } of sources) {
        const usage = known.get(id);
        if (usage) {
          nextAt.set(
            id,
            Math.min(nextAt.get(id) ?? 0, Math.max(now(), usage.readAt + AFTER_REPLY_MS)),
          );
        }
      }
    },
  });
  const timer = setInterval(runQuietly, deps.tickMs ?? 5_000, false);
  timer.unref?.();
  return {
    dispose() {
      disposed = true;
      stop();
      clearInterval(timer);
    },
  };
}

/** Claude's plan, asked through Claude Code itself: `/usage` sends no prompt and uses nothing up. */
function claudeUsage(ctx: AppFeatureContext): UsageSource {
  const cwd = join(dirname(ctx.dbPath), 'usage');
  const providerId = 'claude-subscription';
  const harnessId = 'claude-code';
  return {
    id: 'claude:plan',
    providerId,
    label: 'Claude',
    async ready() {
      if (ctx.registry.getManifest(harnessId)?.certification.state !== 'available') return false;
      const providers = await ctx.worker.providerOp<ProviderRecord[]>('listProviders');
      return providers.find((provider) => provider.providerId === providerId)?.enabled !== false;
    },
    async read() {
      mkdirSync(cwd, { recursive: true });
      const answer = await runCliCommand(
        ctx.registry.resolveLaunchable(harnessId).binaryPath,
        // Without the user's hooks and MCP servers, and without leaving a chat in Claude Code's history.
        [
          '--cli',
          '-p',
          '/usage',
          '--output-format',
          'json',
          '--no-session-persistence',
          '--strict-mcp-config',
          '--setting-sources=',
        ],
        buildSafeChildEnv(process.env, []),
        30_000,
        cwd,
      );
      if (answer?.exitCode !== 0) throw new Error('no_answer');
      const { result } = JSON.parse(answer.stdout) as { result?: unknown };
      if (typeof result !== 'string') throw new Error('no_answer');
      return parseClaudeUsage(result, Date.now());
    },
  };
}

/** Usage of accounts that report it. */
export function registerUsageFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  return attachUsage({ router: ctx.router, chat: ctx.chat, sources: [claudeUsage(ctx)] });
}
