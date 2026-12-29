import { z } from 'zod';
import { digestHex, itemId, safeNonnegative, utf8Bytes } from './durable-primitives';
import { USER_TURN_PROMPT_MAX_BYTES } from './shell';

export const blobMediaTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export type BlobMediaType = z.infer<typeof blobMediaTypeSchema>;

export const messagePartDescriptorSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('text'),
    text: utf8Bytes(1, USER_TURN_PROMPT_MAX_BYTES),
  }),
  z.strictObject({
    kind: z.literal('image'),
    digest: digestHex,
    mediaType: blobMediaTypeSchema,
    width: z.int().min(1).max(16_384),
    height: z.int().min(1).max(16_384),
    label: utf8Bytes(1, 256),
  }),
  z.strictObject({
    kind: z.literal('forge_ref'),
    refId: itemId,
    label: utf8Bytes(1, 256),
    resourceKind: z.enum(['issue', 'pr']),
    caret: safeNonnegative,
  }),
]);
export type MessagePartDescriptor = z.infer<typeof messagePartDescriptorSchema>;
