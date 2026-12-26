import { z } from 'zod';
import { browserAnnotationAttachmentSchema } from '../browser-annotation';
import { composerMentionKindSchema, composerTriggerPrefixSchema } from '../composer';
import { blobMediaTypeSchema } from '../turn-protocol';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';
import { GITHUB_KINDS, githubExtraSchema } from './github';

const partId = z.string().min(1).max(256);
const label = z.string().max(4096);

/** One piece of an unsent message. Images are saved once their bytes are stored, by digest. */
export const savedDraftPartSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    id: partId,
    kind: z.literal('text'),
    text: z.string().max(262_144),
    diffReference: z.string().max(262_144).optional(),
  }),
  z.strictObject({
    id: partId,
    kind: z.literal('image'),
    slotId: partId,
    status: z.literal('ready'),
    label,
    digest: z.string().min(1).max(128),
    mediaType: blobMediaTypeSchema,
    width: z.int().positive(),
    height: z.int().positive(),
  }),
  z.strictObject({
    id: partId,
    kind: z.literal('forge_ref'),
    refId: z.string().min(1).max(4096),
    label,
    kindTag: z.enum(['issue', 'pr', 'file', 'session']),
  }),
  z.strictObject({
    id: partId,
    kind: z.literal('mention'),
    prefix: composerTriggerPrefixSchema,
    mentionKind: composerMentionKindSchema,
    ref: z.string().min(1).max(4096),
    label,
    tokenCount: z.int().nonnegative().optional(),
    secretWarnings: z.int().nonnegative().optional(),
    content: z.string().max(1_048_576).optional(),
    preview: z.strictObject({ text: z.string().max(262_144), truncated: z.boolean() }).optional(),
    github: z
      .strictObject({
        repo: z.string().min(1).max(256),
        kind: z.enum(GITHUB_KINDS),
        number: z.int().positive(),
        include: z.array(githubExtraSchema).max(8).readonly(),
        available: z.array(githubExtraSchema).max(8).readonly(),
      })
      .optional(),
  }),
  z.strictObject({
    id: partId,
    kind: z.literal('browser_annotation'),
    annotation: browserAnnotationAttachmentSchema,
  }),
]);
export type SavedDraftPart = z.infer<typeof savedDraftPartSchema>;

/** A new session's unsent message. It has no thread yet; `projectId: null` is the Workspace. */
export const savedDraftSchema = z.strictObject({
  id: z.uuid(),
  projectId: z.string().min(1).max(128).nullable(),
  parts: z.array(savedDraftPartSchema).min(1).max(512),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type SavedDraft = z.infer<typeof savedDraftSchema>;

/** Most drafts the list returns, newest first. */
export const SAVED_DRAFTS_MAX = 200;

/** Unsent new sessions: methods, events and settings on the app channel. */
export const DRAFTS_METHODS = {
  'drafts.list': appMethod(
    z.strictObject({}),
    z.strictObject({ drafts: z.array(savedDraftSchema).max(SAVED_DRAFTS_MAX) }),
  ),
  /** Adds a draft, or replaces the one with the same id. */
  'drafts.save': appMethod(z.strictObject({ draft: savedDraftSchema }), z.strictObject({})),
  /** Deletes a draft; fine when it is already gone. */
  'drafts.delete': appMethod(z.strictObject({ id: z.uuid() }), z.strictObject({})),
} as const satisfies AppMethodMap;

export const DRAFTS_EVENTS = {} as const satisfies AppEventMap;

export const DRAFTS_SETTINGS = {} as const satisfies AppSettingMap;
