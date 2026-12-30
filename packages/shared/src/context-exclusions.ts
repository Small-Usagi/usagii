import { z } from 'zod';

/** Most items `context.items.list.result` carries (the newest are kept). */
export const CONTEXT_ITEM_LIST_CAP = 5_000;

/** Most characters of an item `context.item.preview.result` carries. */
export const CONTEXT_ITEM_PREVIEW_CHARS = 600;

const threadId = z.uuid();
const count = z.int().nonnegative();
/** Permanent text id of the event an item comes from. */
const eventId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
/** One part of an event with several, such as `part:1`; empty for the whole item. */
const partKey = z.string().regex(/^(?:|[a-z]{1,16}:[A-Za-z0-9._-]{1,64})$/);

export const contextRecallPolicySchema = z.enum(['allow_recall', 'block_recall']);
export type ContextRecallPolicy = z.infer<typeof contextRecallPolicySchema>;

/** `staged` waits for a moment when taking the item out costs no cached context. */
export const contextExclusionStateSchema = z.enum(['active', 'staged']);
export type ContextExclusionState = z.infer<typeof contextExclusionStateSchema>;

/**
 * When a change reaches the agent: with the next message, or only once its session is started again
 * (`pending_reseed`), because the running agent keeps its own copy of the conversation.
 */
export const contextAppliedModeSchema = z.enum(['next_turn', 'pending_reseed']);
export type ContextAppliedMode = z.infer<typeof contextAppliedModeSchema>;

export const pruneCacheImpactSchema = z.strictObject({
  recommendation: z.enum(['prune_now', 'stage_for_cold']),
  /** Tokens saved over the expected remaining turns, at full input price; negative is a loss. */
  netDeltaTokens: z.number().refine(Number.isFinite),
  /** Tokens the provider would have to read again uncached. */
  cacheBustSuffixTokens: count,
});
export type PruneCacheImpact = z.infer<typeof pruneCacheImpactSchema>;

export const contextItemSchema = z.strictObject({
  eventId,
  partKey,
  turnId: threadId.nullable(),
  kind: z.enum(['prompt', 'attachment', 'reply', 'thinking', 'tool', 'plan']),
  label: z.string().max(512),
  tokens: count,
  pinned: z.boolean(),
  /** The first message, which states what the chat is for: pruning it needs `confirmRootGoal`. */
  rootGoal: z.boolean(),
  /** Already replaced by a compaction summary, so there is nothing left to prune. */
  compacted: z.boolean(),
  exclusion: z
    .strictObject({
      id: z.string().min(1).max(64),
      state: contextExclusionStateSchema,
      recallPolicy: contextRecallPolicySchema,
      tokensSaved: count,
    })
    .nullable(),
});
export type ContextItem = z.infer<typeof contextItemSchema>;

export const contextItemsListSchema = z.strictObject({ threadId });

export const contextItemsListResultSchema = z.strictObject({
  threadId,
  items: z.array(contextItemSchema).max(CONTEXT_ITEM_LIST_CAP),
  /** Older items were left out of `items`; the totals still count them. */
  truncated: z.boolean(),
  totalTokens: count,
  /** The part of what the next message sends that is attachments. */
  fileTokens: count,
  prunedTokens: count,
  stagedTokens: count,
  /** `pending_reseed` while the running agent still remembers something that was pruned. */
  appliedMode: contextAppliedModeSchema,
  /** Most a restarted session is given back of the conversation. */
  reseedTokens: count,
});
export type ContextItemsListResult = z.infer<typeof contextItemsListResultSchema>;

export const contextItemPreviewSchema = z.strictObject({
  threadId,
  eventId,
  partKey: partKey.default(''),
});

export const contextItemPreviewResultSchema = z.strictObject({
  threadId,
  eventId,
  partKey,
  /** The start of the item's text; empty for a picture. */
  text: z.string().max(CONTEXT_ITEM_PREVIEW_CHARS),
  /** Characters of the whole text. */
  length: count,
});
export type ContextItemPreview = z.infer<typeof contextItemPreviewResultSchema>;

export const contextItemExcludeSchema = z.strictObject({
  threadId,
  eventId,
  partKey: partKey.default(''),
  recallPolicy: contextRecallPolicySchema.default('allow_recall'),
  reason: z.string().max(256).optional(),
  /** Prunes a pinned item, which is refused otherwise. */
  forceUnpin: z.boolean().default(false),
  /** Prunes the first message, which is refused otherwise. */
  confirmRootGoal: z.boolean().default(false),
  /** "Prune now anyway": active at once, even where waiting is cheaper. */
  applyNow: z.boolean().default(false),
});

export const contextItemRestoreSchema = z.strictObject({
  threadId,
  eventId,
  partKey: partKey.default(''),
});

/** Why an exclusion was refused; nothing changed. */
export const contextExclusionRefusalSchema = z.enum([
  'not_found',
  'pinned',
  'root_goal',
  'compacted',
  'not_excluded',
]);
export type ContextExclusionRefusal = z.infer<typeof contextExclusionRefusalSchema>;

export const contextExclusionResultSchema = z.strictObject({
  threadId,
  eventId,
  partKey,
  outcome: z.enum(['excluded', 'restored', 'refused']),
  refusalReason: contextExclusionRefusalSchema.optional(),
  state: contextExclusionStateSchema.optional(),
  appliedMode: contextAppliedModeSchema.optional(),
  tokensSaved: count.optional(),
  impact: pruneCacheImpactSchema.optional(),
});
export type ContextExclusionResult = z.infer<typeof contextExclusionResultSchema>;

export const contextReseedSchema = z.strictObject({ threadId });

export const contextReseedResultSchema = z.strictObject({
  threadId,
  /** The next message starts a new agent session from the conversation as it is shown. */
  reseeded: z.boolean(),
  /** Staged items this made active. */
  activated: count,
});
export type ContextReseedResult = z.infer<typeof contextReseedResultSchema>;

/**
 * @primitive Context exclusion messages (`context.items.list`, `context.item.preview`,
 * `context.item.exclude`,
 * `context.item.restore`, `context.reseed` and their results)
 * @invariants An item is named by its event's text id and an optional part. A list carries only a
 *   short label of each item, and a preview at most `CONTEXT_ITEM_PREVIEW_CHARS` of one. Pruning never changes an event: `context.item.restore` ends it.
 * @consumers `contextMessageSchema`, `ContextService`, the Context Inspector pane
 */
export const CONTEXT_EXCLUSION_MESSAGES = {
  'context.items.list': contextItemsListSchema,
  'context.items.list.result': contextItemsListResultSchema,
  'context.item.preview': contextItemPreviewSchema,
  'context.item.preview.result': contextItemPreviewResultSchema,
  'context.item.exclude': contextItemExcludeSchema,
  'context.item.restore': contextItemRestoreSchema,
  'context.exclusion.result': contextExclusionResultSchema,
  'context.reseed': contextReseedSchema,
  'context.reseed.result': contextReseedResultSchema,
} as const;
