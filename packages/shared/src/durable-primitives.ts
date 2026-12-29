import { z } from 'zod';

/**
 * @primitive Durable wire primitives (`durableEnvelope`, `utf8Bytes`, `threadId`, `turnId`, `cursor`, ...)
 * @invariants The building blocks every durable v1 frame is made of. Only the files that define such frames import
 * them: they are not exported from the package.
 * @consumers `turn-protocol.ts`, `rewind-protocol.ts`, `message-parts.ts`
 */

/** Mirrors PROTOCOL_VERSION from protocol.ts; kept local to avoid an import cycle. */
export const WIRE_VERSION = 1;

export const REFINE_MSG = { message: 'invalid durable v1 value' } as const;

const MAX_I64 = 9_223_372_036_854_775_807n;
const CURSOR_RE = /^(?:0|[1-9][0-9]{0,18})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const IDENT_RE = /^[A-Za-z0-9._:+-]{1,64}$/;

export function utf8Bytes(min: number, max: number) {
  return z.string().refine((s) => {
    const n = new TextEncoder().encode(s).length;
    return n >= min && n <= max;
  }, REFINE_MSG);
}

export const nonWhitespace = (s: string): boolean => s.trim().length > 0;

export const cursor = z
  .string()
  .regex(CURSOR_RE)
  .refine((s) => BigInt(s) <= MAX_I64, REFINE_MSG);
export const threadId = z.string().regex(UUID_RE);
export const nullableTurnId = z.string().regex(UUID_RE).nullable();
export const turnId = z.string().regex(UUID_RE);
export const itemId = z.string().regex(IDENT_RE);
export const safeNonnegative = z.int().nonnegative();
export const digestHex = z.string().regex(/^[0-9a-f]{64}$/);
export const MAX_BLOB_BYTES = 16 * 1024 * 1024;

/** Envelope shared by every durable frame. Strictness rejects smuggled fields. */
export function durableEnvelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(WIRE_VERSION),
    id: z.string().min(1).max(64),
    type: z.literal(type),
    payload,
  });
}
