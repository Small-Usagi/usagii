import { z } from 'zod';
import { settingsChangeSchema } from './app/settings-change';
import { itemId, turnId, utf8Bytes } from './durable-primitives';

/** Long enough for real commands: the user has to see all of what they approve. */
export const APPROVAL_TITLE_MAX_BYTES = 8_192;

export const pendingApprovalItemSchema = z.strictObject({
  requestId: itemId,
  turnId,
  toolCallId: z.string().min(1).max(128),
  toolKey: z.string().min(1).max(128),
  title: utf8Bytes(1, APPROVAL_TITLE_MAX_BYTES),
  toolKind: z.string().min(1).max(64),
  /** Set when an agent asks to change Usagii's own settings. Always asked for one at a time. */
  change: settingsChangeSchema.optional(),
});
export type PendingApprovalItem = z.infer<typeof pendingApprovalItemSchema>;
