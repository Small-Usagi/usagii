import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AccountUsage, ProviderRecord, UsageWindow } from '@usagii/shared';
import { runCliCommand } from '../acp/probe';
import { buildSafeChildEnv } from '../acp/transport/process-tree';
import type { DurableChatLifecycle } from '../turns/durable-chat';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';
import {
  askProgram,
  balanceVendor,
  parseAntigravityUsage,
  parseCodexUsage,
  parseCopilotUsage,
  readBalance,
  type UsageAnswer,
} from './usage-readers';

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
export function parseClaudeUsage(text: string, now: number): UsageAnswer {
  const lines = text.split('\n');
  const read = (name: string): UsageWindow | undefined => {
    const line = lines.find((candidate) => candidate.startsWith(`${name}:`));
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
  const models = lines.flatMap((line) => {
    const name = /^Current week \(([^)]+)\):/.exec(line)?.[1];
    const window = name && name !== 'all models' ? read(`Current week (${name})`) : undefined;
    return name && window ? [{ name: name.slice(0, 128), kind: 'weekly' as const, ...window }] : [];
  });
  if (!short && !weekly && models.length === 0) return null;
  return {
    ...(short ? { short } : {}),
    ...(weekly ? { weekly } : {}),
    ...(models.length > 0 ? { models } : {}),
  };
}

/** An account that can say how much of it is used. */
export interface UsageSource {
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  /** Installed, signed in and switched on. */
  ready(): Promise<boolean>;
  /** Null when the account has no limits; throws when it can't be asked now. */
  read(): Promise<UsageAnswer>;
  /** How soon after a reply it may be asked again. Longer when asking starts a program. */
  readonly afterReplyMs?: number;
}

const EVERY_MS = 10 * 60_000;
const AFTER_FAILURE_MS = 2 * 60_000;
const AFTER_FAILURE_MAX_MS = 60 * 60_000;
const AFTER_REPLY_MS = 60_000;
const LOOK_FOR_ACCOUNTS_MS = 60_000;

export interface AttachUsageDeps {
  readonly router: AppRouter;
  readonly sources: readonly UsageSource[];
  /** Accounts that come and go with the user's providers; they follow `sources`. */
  readonly moreSources?: () => Promise<readonly UsageSource[]>;
  readonly chat: { observeLifecycle(observer: DurableChatLifecycle): () => void };
  readonly now?: () => number;
  /** How often to look whether a reading is due. */
  readonly tickMs?: number;
}

/**
 * @primitive attachUsage
 * @invariants
 * - Numbers come only from the vendor's own program, or for an API key from the vendor's own address; nothing is
 *   estimated and no credential file is read.
 * - Reads each ready account every 10 minutes and at most once a minute after replies, one at a time. One that
 *   keeps failing is asked less and less, down to once an hour.
 * - A failed reading keeps the last one. A limit that has started over since then is left out until it is read
 *   again, and an account that is signed out, switched off or has no limits disappears.
 * - `usage.refresh` returns at once; `usage.changed` follows, also when nothing changed.
 * @consumers `registerUsageFeature`, `packages/engine/test/app-usage.test.ts`
 */
export function attachUsage(deps: AttachUsageDeps): AppFeatureHandle {
  const { router } = deps;
  const now = deps.now ?? Date.now;
  const known = new Map<string, AccountUsage>();
  const nextAt = new Map<string, number>();
  const failures = new Map<string, number>();
  let sources = deps.sources;
  let lookAt = 0;
  let sent = '[]';
  let running: Promise<void> | undefined;
  let disposed = false;

  const list = (): AccountUsage[] =>
    sources.flatMap(({ id }) => {
      const usage = known.get(id);
      if (!usage) return [];
      const { short, weekly, monthly, models, ...account } = usage;
      const open = (window?: UsageWindow): boolean =>
        window !== undefined && (window.resetsAt === undefined || window.resetsAt > now());
      const openModels = models?.filter(open).slice(0, 16) ?? [];
      const limits = {
        ...(open(short) ? { short } : {}),
        ...(open(weekly) ? { weekly } : {}),
        ...(open(monthly) ? { monthly } : {}),
        ...(openModels.length > 0 ? { models: openModels } : {}),
      };
      if (Object.keys(limits).length === 0 && !account.balance) return [];
      return [{ ...account, ...limits }];
    });

  const send = (always: boolean): void => {
    const accounts = list();
    const key = JSON.stringify(accounts.map(({ readAt: _readAt, ...usage }) => usage));
    if (disposed || (!always && key === sent)) return;
    sent = key;
    router.emit('usage.changed', { accounts });
  };

  const lookForAccounts = async (): Promise<void> => {
    if (!deps.moreSources || now() < lookAt) return;
    lookAt = now() + LOOK_FOR_ACCOUNTS_MS;
    const more = await deps.moreSources().catch(() => undefined);
    if (!more) return;
    sources = [...deps.sources, ...more];
    for (const id of known.keys()) {
      if (sources.some((source) => source.id === id)) continue;
      known.delete(id);
      nextAt.delete(id);
    }
  };

  const readDue = async (): Promise<void> => {
    await lookForAccounts();
    for (const source of sources) {
      const { id, providerId, label } = source;
      if (disposed || now() < (nextAt.get(id) ?? 0)) continue;
      if (!(await source.ready().catch(() => false))) {
        known.delete(id);
        continue;
      }
      try {
        const answer = await source.read();
        failures.delete(id);
        nextAt.set(id, now() + EVERY_MS);
        if (answer) known.set(id, { id, providerId, label, ...answer, readAt: now() });
        else known.delete(id);
      } catch {
        const failed = failures.get(id) ?? 0;
        failures.set(id, failed + 1);
        nextAt.set(id, now() + Math.min(AFTER_FAILURE_MAX_MS, AFTER_FAILURE_MS * 2 ** failed));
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
        failures.clear();
        lookAt = 0;
        return run(true);
      })
      .catch(() => undefined);
    return {};
  });
  const stop = deps.chat.observeLifecycle({
    onTurnFinished: () => {
      for (const { id, afterReplyMs } of sources) {
        if (failures.has(id)) continue;
        const usage = known.get(id);
        if (usage) {
          nextAt.set(
            id,
            Math.min(
              nextAt.get(id) ?? 0,
              Math.max(now(), usage.readAt + (afterReplyMs ?? AFTER_REPLY_MS)),
            ),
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

/** A subscription, asked through the vendor's own program and only while that is installed and signed in. */
function planUsage(
  ctx: AppFeatureContext,
  plan: {
    readonly id: string;
    readonly providerId: string;
    readonly label: string;
    readonly harnessId: string;
    readonly afterReplyMs?: number;
    ask(program: {
      readonly binaryPath: string;
      readonly env: Readonly<Record<string, string>>;
      /** An empty folder, so no project's files are read. */
      readonly cwd: string;
    }): Promise<UsageAnswer>;
  },
): UsageSource {
  const { harnessId, ask, ...source } = plan;
  const cwd = join(dirname(ctx.dbPath), 'usage');
  return {
    ...source,
    async ready() {
      await ctx.registry.checked();
      if (ctx.registry.getManifest(harnessId)?.certification.state !== 'available') return false;
      const providers = await ctx.worker.providerOp<ProviderRecord[]>('listProviders');
      return (
        providers.find((provider) => provider.providerId === source.providerId)?.enabled !== false
      );
    },
    async read() {
      mkdirSync(cwd, { recursive: true });
      return ask({
        binaryPath: ctx.registry.resolveLaunchable(harnessId).binaryPath,
        env: buildSafeChildEnv(process.env, []),
        cwd,
      });
    },
  };
}

const PROGRAM_AFTER_REPLY_MS = 5 * 60_000;

/** The subscriptions whose own program tells what is used, without sending a prompt or using anything up. */
function planSources(ctx: AppFeatureContext): UsageSource[] {
  return [
    planUsage(ctx, {
      id: 'claude:plan',
      providerId: 'claude-subscription',
      label: 'Claude',
      harnessId: 'claude-code',
      async ask({ binaryPath, env, cwd }) {
        const answer = await runCliCommand(
          binaryPath,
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
          env,
          30_000,
          cwd,
        );
        if (answer?.exitCode !== 0) throw new Error('no_answer');
        const { result } = JSON.parse(answer.stdout) as { result?: unknown };
        if (typeof result !== 'string') throw new Error('no_answer');
        return parseClaudeUsage(result, Date.now());
      },
    }),
    planUsage(ctx, {
      id: 'chatgpt:plan',
      providerId: 'chatgpt-subscription',
      label: 'ChatGPT',
      harnessId: 'codex',
      afterReplyMs: PROGRAM_AFTER_REPLY_MS,
      ask: async (program) =>
        parseCodexUsage(
          await askProgram({
            ...program,
            // The adapter hands everything after `cli` to the Codex it brings along.
            args: ['cli', 'app-server'],
            framing: 'lines',
            messages: [
              {
                id: 1,
                method: 'initialize',
                params: { clientInfo: { name: 'usagii', title: 'Usagii', version: '1' } },
              },
              { method: 'initialized' },
              { id: 2, method: 'account/rateLimits/read' },
            ],
          }),
        ),
    }),
    planUsage(ctx, {
      id: 'antigravity:plan',
      providerId: 'gemini-subscription',
      label: 'Antigravity',
      harnessId: 'antigravity',
      afterReplyMs: PROGRAM_AFTER_REPLY_MS,
      async ask({ binaryPath, env, cwd }) {
        // Not `-p /usage`: signed out, that opens the browser, and an old version sends it as a prompt.
        const answer = await runCliCommand(binaryPath, ['usage', '--json'], env, 30_000, cwd);
        if (answer?.exitCode !== 0) throw new Error('no_answer');
        return parseAntigravityUsage(answer.stdout);
      },
    }),
    planUsage(ctx, {
      id: 'copilot:plan',
      providerId: 'github-copilot',
      label: 'GitHub Copilot',
      harnessId: 'copilot-cli',
      afterReplyMs: PROGRAM_AFTER_REPLY_MS,
      ask: async (program) =>
        parseCopilotUsage(
          await askProgram({
            ...program,
            args: ['--headless', '--no-auto-update', '--log-level', 'error', '--stdio'],
            framing: 'headers',
            messages: [
              // Older versions don't know `connect` and don't need it.
              { id: 1, method: 'connect', params: {} },
              { id: 2, method: 'account.getQuota', params: {} },
            ],
          }),
        ),
    }),
  ];
}

/** API keys whose vendor tells what is left, for built-in providers and the user's own endpoints. */
async function balanceSources(ctx: AppFeatureContext): Promise<UsageSource[]> {
  const providers = await ctx.worker.providerOp<ProviderRecord[]>('listProviders');
  return providers.flatMap(({ providerId, displayName, baseUrl, enabled }) => {
    const vendor = enabled ? balanceVendor(baseUrl) : undefined;
    if (!vendor || !ctx.keyStore.has(providerId)) return [];
    return [
      {
        id: `balance:${providerId}`,
        providerId: vendor.iconId,
        label: displayName.slice(0, 64),
        ready: async () => ctx.keyStore.has(providerId),
        async read() {
          const key = ctx.keyStore.get(providerId);
          return key ? readBalance(vendor, key) : null;
        },
      },
    ];
  });
}

/** Usage of accounts that report it. */
export function registerUsageFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  return attachUsage({
    router: ctx.router,
    chat: ctx.chat,
    sources: planSources(ctx),
    moreSources: () => balanceSources(ctx),
  });
}
