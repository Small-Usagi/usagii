import type { AccountUsage, UsageLimitKind, UsageWindow } from '@usagii/shared';
import { z } from 'zod';
import { terminateProcessTree } from '../acp/transport/process-tree';
import { windowsCmdExe } from '../process/windows-cmd';

/** What one account answered. Null means it has no limits to show. */
export type UsageAnswer = Omit<AccountUsage, 'id' | 'providerId' | 'label' | 'readAt'> | null;

const MAX_ANSWER_BYTES = 8 * 1024 * 1024;

const percent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;

const usageWindow = (usedPct: number, resetsAt?: number): UsageWindow => ({
  usedPct: percent(usedPct),
  ...(resetsAt !== undefined && Number.isFinite(resetsAt) && resetsAt > 0
    ? { resetsAt: Math.round(resetsAt) }
    : {}),
});

const codexWindow = z
  .object({
    usedPercent: z.number(),
    windowDurationMins: z.number().positive().nullish(),
    resetsAt: z.number().nullish(),
  })
  .nullish();
const codexLimits = z.object({
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  primary: codexWindow,
  secondary: codexWindow,
});
const codexAnswer = z.object({
  rateLimits: codexLimits,
  rateLimitsByLimitId: z.record(z.string(), codexLimits.nullish()).nullish(),
});

const kindOf = (minutes: number): UsageLimitKind =>
  minutes <= 24 * 60 ? 'short' : minutes <= 8 * 24 * 60 ? 'weekly' : 'monthly';

/** Reads Codex's `account/rateLimits/read`. A limit that doesn't say how long it runs is left out. */
export function parseCodexUsage(answer: unknown): UsageAnswer {
  const { rateLimits, rateLimitsByLimitId } = codexAnswer.parse(answer);
  const read = ({ primary, secondary }: z.infer<typeof codexLimits>) =>
    [primary, secondary].flatMap((window) =>
      window?.windowDurationMins
        ? [
            {
              kind: kindOf(window.windowDurationMins),
              // Reported in seconds.
              ...usageWindow(window.usedPercent, (window.resetsAt ?? 0) * 1_000),
            },
          ]
        : [],
    );
  const main = Object.fromEntries(read(rateLimits).map(({ kind, ...window }) => [kind, window]));
  const models = Object.entries(rateLimitsByLimitId ?? {}).flatMap(([id, limits]) =>
    limits?.limitName && id !== rateLimits.limitId
      ? read(limits).map((window) => ({
          name: (limits.limitName as string).slice(0, 128),
          ...window,
        }))
      : [],
  );
  if (Object.keys(main).length === 0 && models.length === 0) return null;
  return { ...main, ...(models.length > 0 ? { models } : {}) };
}

const antigravityAnswer = z.object({
  command: z.object({
    name: z.literal('usage'),
    data: z.object({
      groups: z.array(
        z.object({
          name: z.string().min(1),
          buckets: z.array(
            z.object({
              window: z.string(),
              remaining_fraction: z.number(),
              reset_time: z.string().nullish(),
            }),
          ),
        }),
      ),
    }),
  }),
});

/** Reads `agy usage --json`. Models share limits in groups: the first is the main one, the others are named. */
export function parseAntigravityUsage(stdout: string): UsageAnswer {
  const { groups } = antigravityAnswer.parse(JSON.parse(stdout)).command.data;
  const read = groups.map(({ name, buckets }) => ({
    name,
    windows: buckets.flatMap(({ window, remaining_fraction, reset_time }) => {
      const kind = window === '5h' ? 'short' : window === 'weekly' ? 'weekly' : undefined;
      return kind
        ? [
            {
              kind: kind as UsageLimitKind,
              ...usageWindow(100 - remaining_fraction * 100, Date.parse(reset_time ?? '')),
            },
          ]
        : [];
    }),
  }));
  const [main, ...others] = read.filter(({ windows }) => windows.length > 0);
  if (!main) return null;
  return {
    ...Object.fromEntries(main.windows.map(({ kind, ...window }) => [kind, window])),
    ...(others.length > 0
      ? {
          covers: main.name.slice(0, 128),
          models: others.flatMap(({ name, windows }) =>
            windows.map((window) => ({ name: name.slice(0, 128), ...window })),
          ),
        }
      : {}),
  };
}

const copilotAnswer = z.object({
  quotaSnapshots: z.object({
    premium_interactions: z
      .object({ entitlementRequests: z.number(), usedRequests: z.number() })
      .nullish(),
  }),
});

/**
 * Reads Copilot's `account.getQuota`: the month's premium requests. An unlimited plan has no limit to show, and
 * the reset date is left out because Copilot reports a wrong one.
 */
export function parseCopilotUsage(answer: unknown): UsageAnswer {
  const quota = copilotAnswer.parse(answer).quotaSnapshots.premium_interactions;
  if (!quota || quota.entitlementRequests <= 0) return null;
  return { monthly: usageWindow((quota.usedRequests / quota.entitlementRequests) * 100) };
}

/** Where a vendor tells what is left on an API key. The key is only ever sent to this address. */
export interface BalanceVendor {
  readonly iconId: string;
  readonly url: string;
  parse(answer: unknown): UsageAnswer;
}

const amount = z.coerce.number().refine(Number.isFinite);

const deepseek: BalanceVendor['parse'] = (answer) => {
  const { balance_infos: infos } = z
    .object({
      balance_infos: z.array(z.object({ currency: z.enum(['USD', 'CNY']), total_balance: amount })),
    })
    .parse(answer);
  const info = infos.find(({ total_balance }) => total_balance > 0) ?? infos[0];
  return info ? { balance: { amount: info.total_balance, currency: info.currency } } : null;
};

const kimi =
  (currency: 'USD' | 'CNY'): BalanceVendor['parse'] =>
  (answer) => {
    const { data } = z.object({ data: z.object({ available_balance: amount }) }).parse(answer);
    return { balance: { amount: data.available_balance, currency } };
  };

/** What is left of the limit set on the key. A key without a limit says nothing about the credit. */
const openrouter: BalanceVendor['parse'] = (answer) => {
  const { data } = z
    .object({
      data: z.object({ limit: z.number().nullish(), limit_remaining: z.number().nullish() }),
    })
    .parse(answer);
  if (!data.limit || data.limit <= 0 || data.limit_remaining == null) return null;
  return {
    balance: { amount: Math.max(0, data.limit_remaining), of: data.limit, currency: 'USD' },
  };
};

const BALANCE_VENDORS: ReadonlyMap<string, BalanceVendor> = new Map([
  [
    'api.deepseek.com',
    { iconId: 'deepseek', url: 'https://api.deepseek.com/user/balance', parse: deepseek },
  ],
  [
    'openrouter.ai',
    { iconId: 'openrouter', url: 'https://openrouter.ai/api/v1/key', parse: openrouter },
  ],
  // The two Kimi sites have separate accounts and keys.
  [
    'api.moonshot.ai',
    {
      iconId: 'kimi-code',
      url: 'https://api.moonshot.ai/v1/users/me/balance',
      parse: kimi('USD'),
    },
  ],
  [
    'api.moonshot.cn',
    {
      iconId: 'kimi-code',
      url: 'https://api.moonshot.cn/v1/users/me/balance',
      parse: kimi('CNY'),
    },
  ],
]);

/** The vendor behind a provider's address, when it can say what is left on a key. */
export function balanceVendor(baseUrl: string): BalanceVendor | undefined {
  try {
    const { protocol, host } = new URL(baseUrl);
    return protocol === 'https:' ? BALANCE_VENDORS.get(host) : undefined;
  } catch {
    return undefined;
  }
}

export async function readBalance(
  vendor: BalanceVendor,
  key: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<UsageAnswer> {
  const response = await request(vendor.url, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    // A redirect would carry the key somewhere else.
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('no_answer');
  return vendor.parse(await response.json());
}

/** One message to a vendor's program. Without `id` it is a notification and gets no answer. */
interface ProgramMessage {
  readonly id?: number;
  readonly method: string;
  readonly params?: unknown;
}

export interface AskProgramInput {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  /** One JSON message per line, or each behind a `Content-Length` header. */
  readonly framing: 'lines' | 'headers';
  readonly messages: readonly ProgramMessage[];
  readonly timeoutMs?: number;
}

/** Takes the first whole message off `buffer`; undefined until all of it is there. */
function takeMessage(
  buffer: Buffer,
  framing: AskProgramInput['framing'],
): { readonly text: string; readonly rest: Buffer } | undefined {
  if (framing === 'lines') {
    const end = buffer.indexOf('\n');
    if (end < 0) return undefined;
    return { text: buffer.toString('utf8', 0, end), rest: buffer.subarray(end + 1) };
  }
  const head = buffer.indexOf('\r\n\r\n');
  if (head < 0) return undefined;
  const length = Number(/content-length: *(\d+)/i.exec(buffer.toString('latin1', 0, head))?.[1]);
  if (!Number.isSafeInteger(length)) throw new Error('no_answer');
  const start = head + 4;
  if (buffer.length < start + length) return undefined;
  return {
    text: buffer.toString('utf8', start, start + length),
    rest: buffer.subarray(start + length),
  };
}

/**
 * Starts a vendor's program, sends the messages one after the other, waiting for the answer to each, and returns
 * the last answer. An error counts only for the last message. The program is always stopped again.
 */
export async function askProgram(input: AskProgramInput): Promise<unknown> {
  const { binaryPath, args, framing } = input;
  const isScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
  const command = isScript
    ? [windowsCmdExe(), '/d', '/c', binaryPath, ...args]
    : [binaryPath, ...args];
  const program = Bun.spawn(command, {
    env: { ...input.env },
    cwd: input.cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
    windowsHide: true,
  });
  const reader = program.stdout.getReader();
  let buffer: Buffer = Buffer.alloc(0);

  const answerTo = async (id: number): Promise<{ result?: unknown; error?: unknown }> => {
    for (;;) {
      const message = takeMessage(buffer, framing);
      if (message) {
        buffer = message.rest;
        let body: { id?: unknown; method?: unknown; result?: unknown; error?: unknown } | null;
        try {
          body = JSON.parse(message.text);
        } catch {
          continue; // A log line.
        }
        if (body?.id === id && body.method === undefined) return body;
        continue;
      }
      const { done, value } = await reader.read();
      if (done || buffer.length + value.length > MAX_ANSWER_BYTES) throw new Error('no_answer');
      buffer = Buffer.concat([buffer, value]);
    }
  };
  const talk = async (): Promise<unknown> => {
    let last: { result?: unknown; error?: unknown } = {};
    for (const message of input.messages) {
      const text = JSON.stringify({ jsonrpc: '2.0', ...message });
      await program.stdin.write(
        framing === 'lines'
          ? `${text}\n`
          : `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
      );
      await program.stdin.flush();
      if (message.id !== undefined) last = await answerTo(message.id);
    }
    if (last.error !== undefined || last.result === undefined) throw new Error('no_answer');
    return last.result;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      talk(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no_answer')), input.timeoutMs ?? 30_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await terminateProcessTree(program.pid).catch(() => undefined);
    program.kill();
    await reader.cancel().catch(() => undefined);
  }
}
