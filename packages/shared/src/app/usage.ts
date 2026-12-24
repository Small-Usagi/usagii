import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

/** One limit of a plan, as its vendor reports it. */
export const usageWindowSchema = z.strictObject({
  usedPct: z.number().min(0).max(100),
  /** When the limit starts over, in milliseconds since 1970. */
  resetsAt: z.int().positive().optional(),
});
export type UsageWindow = z.infer<typeof usageWindowSchema>;

/** `short` is a limit of a few hours. */
export const usageLimitKindSchema = z.enum(['short', 'weekly', 'monthly']);
export type UsageLimitKind = z.infer<typeof usageLimitKindSchema>;

/** What is used of one account. A limit the vendor doesn't report is left out, never guessed. */
export const accountUsageSchema = z.strictObject({
  id: z.string().min(1).max(128),
  providerId: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  /** The limit of a few hours. */
  short: usageWindowSchema.optional(),
  weekly: usageWindowSchema.optional(),
  monthly: usageWindowSchema.optional(),
  /** The models the limits above are for, when others have their own. */
  covers: z.string().min(1).max(128).optional(),
  /** Limits of single models or groups of models. */
  models: z
    .array(
      usageWindowSchema.extend({ name: z.string().min(1).max(128), kind: usageLimitKindSchema }),
    )
    .max(16)
    .optional(),
  /** Money left on the account, or of the limit `of` set on its key. */
  balance: z
    .strictObject({
      amount: z.number(),
      of: z.number().positive().optional(),
      currency: z.enum(['USD', 'CNY']),
    })
    .optional(),
  /** When the vendor was asked. */
  readAt: z.int().positive(),
});
export type AccountUsage = z.infer<typeof accountUsageSchema>;

const accounts = z.strictObject({ accounts: z.array(accountUsageSchema).max(32) });

/** Usage of accounts that report it: methods, events and settings on the app channel. */
export const USAGE_METHODS = {
  /** What was read last; empty until the first answer. */
  'usage.list': appMethod(z.strictObject({}), accounts),
  /** Asks the vendors again. The answer comes as `usage.changed`, also when nothing changed. */
  'usage.refresh': appMethod(z.strictObject({}), z.strictObject({})),
} as const satisfies AppMethodMap;

export const USAGE_EVENTS = { 'usage.changed': accounts } as const satisfies AppEventMap;

export const USAGE_SETTINGS = {} as const satisfies AppSettingMap;
