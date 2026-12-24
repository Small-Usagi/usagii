import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const messageId = z.string().min(1).max(64);

/** One request the UI can make over `app.call`. */
export interface AppMethodDef<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  readonly params: P;
  readonly result: R;
}
export type AppMethodMap = Readonly<Record<string, AppMethodDef>>;
/** Topic -> data schema of one push over `app.event`. */
export type AppEventMap = Readonly<Record<string, z.ZodType>>;

/** One settings document: validated as a whole, saved app-wide, and optionally patched per project. */
export interface AppSettingDef<S extends z.ZodType = z.ZodType> {
  readonly schema: S;
  readonly defaults: z.output<S>;
  /** Top-level fields a project may override. Empty means the document is app-wide only. */
  readonly projectFields: readonly string[];
  /** Brings a valid value saved by an older version up to date. Runs on every read, so it must be repeatable. */
  readonly upgrade?: (value: z.output<S>) => z.output<S>;
}
export type AppSettingMap = Readonly<Record<string, AppSettingDef>>;

export function appMethod<P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
): AppMethodDef<P, R> {
  return { params, result };
}

/** `schema` must be an object schema whose fields all have a value in `defaults`. */
export function appSetting<S extends z.ZodType<Record<string, unknown>>>(
  schema: S,
  defaults: z.output<S>,
  projectFields: readonly (keyof z.output<S> & string)[] = [],
  upgrade?: (value: z.output<S>) => z.output<S>,
): AppSettingDef<S> {
  return { schema, defaults, projectFields, ...(upgrade ? { upgrade } : {}) };
}

/** `feature.verb`. `host.*` methods are answered by the desktop host and refused from the webview. */
export const appMethodNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/);

const jsonRecord = z.record(z.string().max(128), z.unknown());

export const appMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal('app.call'),
    payload: z.strictObject({ method: appMethodNameSchema, params: jsonRecord }),
  }),
  z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal('app.result'),
    payload: z.strictObject({ method: appMethodNameSchema, result: z.unknown() }),
  }),
  z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal('app.event'),
    payload: z.strictObject({ topic: appMethodNameSchema, data: jsonRecord }),
  }),
]);

export const APP_MESSAGE_TYPES = ['app.call', 'app.result', 'app.event'] as const;

/** The chat a composer belongs to: its thread, or the project a new one will start in, or neither. */
export const chatPlaceSchema = z.strictObject({
  threadId: z.uuid().optional(),
  project: z.string().min(1).max(1024).optional(),
});
export type ChatPlace = z.infer<typeof chatPlaceSchema>;
