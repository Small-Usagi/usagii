import { z } from 'zod';

/**
 * @primitive DevServerContract (`packages/shared/src/devserver.ts`)
 * @invariants
 * - Single source of truth for project runtime classification (`RuntimeTargetKindSchema`),
 *   per-worktree dev target descriptors (`DevTargetSchema`), optional `.uraura/launch.json`
 *   overrides (`LaunchConfigSchema`), `AgentEvent` dev-server variants (`dev_server_detected`,
 *   `dev_server_ready`, `dev_server_stopped`), and v1 IPC wire frames (`devserver:list`,
 *   `devserver:launch`, `devserver:stop`).
 * - Pure shared Zod module with zero engine, Node, or UI imports; strict objects everywhere so
 *   unknown or credential keys are rejected at runtime.
 * - Commands reject NUL, CR, and LF characters to prevent newline command injection.
 * @consumers `project-detector.ts`, `dev-server-manager.ts`, `EnginePipeServer`, `engine-ipc.ts`,
 *   `useDevServerStore.ts`, `DevServerPill.tsx`, `AutoVerifyRunner` (future), Browser Error Radar (future)
 */

const PROTOCOL_VERSION = 1 as const;
const DEVSERVER_EVENT_VERSION = 1 as const;

const messageId = z.string().min(1).max(64);
const nonEmptyId = z.string().min(1).max(128);
const singleLineCommand = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => !/[\r\n\0]/.test(v), { message: 'command must be a single line without NUL' });
const safePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !v.includes('\0'), { message: 'path must not contain NUL' });
const safeDistro = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !v.includes('\0'), { message: 'distro must not contain NUL' });

/** Project runtime classification kinds. */
export const RuntimeTargetKindSchema = z.enum([
  'web',
  'desktop-tauri',
  'desktop-electron',
  'desktop-native',
  'api-backend',
]);
export type RuntimeTargetKind = z.infer<typeof RuntimeTargetKindSchema>;

/** Managed / observed dev server lifecycle status. */
export const DevTargetStatusSchema = z.enum(['idle', 'starting', 'running', 'error']);
export type DevTargetStatus = z.infer<typeof DevTargetStatusSchema>;

/** Detected or inferred package manager / toolchain. */
export const PackageManagerSchema = z.enum([
  'bun',
  'pnpm',
  'yarn',
  'npm',
  'cargo',
  'flutter',
  'python',
  'go',
  'unknown',
]);
export type PackageManager = z.infer<typeof PackageManagerSchema>;

/** Valid TCP port range. */
export const DevServerPortSchema = z.int().min(1).max(65535);

/** Canonical descriptor for a single detected or configured workspace dev target. */
export const DevTargetSchema = z.strictObject({
  id: nonEmptyId,
  label: z.string().min(1).max(128),
  kind: RuntimeTargetKindSchema,
  command: singleLineCommand,
  cwd: safePath,
  packageManager: PackageManagerSchema,
  detectedPort: DevServerPortSchema.optional(),
  suppressedRendererPort: DevServerPortSchema.optional(),
  autoOpenPreview: z.boolean(),
  status: DevTargetStatusSchema,
  ptyId: nonEmptyId.optional(),
  url: z.string().min(1).max(2048).optional(),
  errorMessage: z.string().max(512).optional(),
  /** The chat it was started from. */
  threadId: nonEmptyId.optional(),
  /** When it was started (epoch ms); gone once it stopped. */
  startedAt: z.int().nonnegative().optional(),
});
export type DevTarget = z.infer<typeof DevTargetSchema>;

/** Single target entry inside optional `.uraura/launch.json`. */
export const LaunchConfigTargetSchema = z.strictObject({
  id: nonEmptyId,
  label: z.string().min(1).max(128),
  kind: RuntimeTargetKindSchema,
  command: singleLineCommand,
  cwd: safePath.optional(),
  port: DevServerPortSchema.optional(),
  autoOpenPreview: z.boolean().optional(),
});
export type LaunchConfigTarget = z.infer<typeof LaunchConfigTargetSchema>;

/** Optional workspace override file `.uraura/launch.json`. */
export const LaunchConfigSchema = z.strictObject({
  targets: z.array(LaunchConfigTargetSchema).max(32),
});
export type LaunchConfig = z.infer<typeof LaunchConfigSchema>;

/** Wire payload for `dev_server_detected` (project targets classified / refreshed). */
export const DevServerDetectedPayloadSchema = z.strictObject({
  worktreePath: safePath,
  threadId: nonEmptyId.optional(),
  targets: z.array(DevTargetSchema).max(32),
});
export type DevServerDetectedPayload = z.infer<typeof DevServerDetectedPayloadSchema>;

/** Wire payload for `dev_server_ready` (loopback port verified accepting connections). */
export const DevServerReadyPayloadSchema = z.strictObject({
  worktreePath: safePath,
  threadId: nonEmptyId.optional(),
  target: DevTargetSchema,
  port: DevServerPortSchema,
  url: z.string().min(1).max(2048),
});
export type DevServerReadyPayload = z.infer<typeof DevServerReadyPayloadSchema>;

/** Wire payload for `dev_server_stopped` (managed PTY exited or port stopped accepting). */
export const DevServerStoppedPayloadSchema = z.strictObject({
  worktreePath: safePath,
  threadId: nonEmptyId.optional(),
  targetId: nonEmptyId,
  status: z.enum(['idle', 'error']).default('idle'),
  exitCode: z.int().nullable().optional(),
  errorMessage: z.string().max(512).optional(),
});
export type DevServerStoppedPayload = z.infer<typeof DevServerStoppedPayloadSchema>;

/** Normalized `AgentEvent` variants for dev-server lifecycle (`v: 1`). */
export const DevServerDetectedAgentEventSchema = z.strictObject({
  v: z.literal(DEVSERVER_EVENT_VERSION),
  kind: z.literal('dev_server_detected'),
  ...DevServerDetectedPayloadSchema.shape,
});
export type DevServerDetectedAgentEvent = z.infer<typeof DevServerDetectedAgentEventSchema>;

export const DevServerReadyAgentEventSchema = z.strictObject({
  v: z.literal(DEVSERVER_EVENT_VERSION),
  kind: z.literal('dev_server_ready'),
  ...DevServerReadyPayloadSchema.shape,
});
export type DevServerReadyAgentEvent = z.infer<typeof DevServerReadyAgentEventSchema>;

export const DevServerStoppedAgentEventSchema = z.strictObject({
  v: z.literal(DEVSERVER_EVENT_VERSION),
  kind: z.literal('dev_server_stopped'),
  ...DevServerStoppedPayloadSchema.shape,
});
export type DevServerStoppedAgentEvent = z.infer<typeof DevServerStoppedAgentEventSchema>;

export type DevServerAgentEvent =
  | DevServerDetectedAgentEvent
  | DevServerReadyAgentEvent
  | DevServerStoppedAgentEvent;

function devServerEnvelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

/** Dev-server v1 IPC wire messages (commands, replies, and unsolicited server events). */
export const devServerMessageSchema = z.discriminatedUnion('type', [
  devServerEnvelope(
    'devserver:list',
    z.strictObject({
      worktreePath: safePath,
      threadId: nonEmptyId.optional(),
      distro: safeDistro.optional(),
    }),
  ),
  devServerEnvelope(
    'devserver:list.result',
    z.strictObject({
      worktreePath: safePath,
      targets: z.array(DevTargetSchema).max(32),
    }),
  ),
  devServerEnvelope(
    'devserver:launch',
    z.strictObject({
      worktreePath: safePath,
      targetId: nonEmptyId,
      threadId: nonEmptyId.optional(),
      distro: safeDistro.optional(),
    }),
  ),
  devServerEnvelope(
    'devserver:launch.result',
    z.strictObject({
      worktreePath: safePath,
      target: DevTargetSchema,
    }),
  ),
  devServerEnvelope(
    'devserver:stop',
    z.strictObject({
      worktreePath: safePath,
      targetId: nonEmptyId,
    }),
  ),
  devServerEnvelope(
    'devserver:stop.result',
    z.strictObject({
      worktreePath: safePath,
      target: DevTargetSchema,
    }),
  ),
  devServerEnvelope('dev_server_detected', DevServerDetectedPayloadSchema),
  devServerEnvelope('dev_server_ready', DevServerReadyPayloadSchema),
  devServerEnvelope('dev_server_stopped', DevServerStoppedPayloadSchema),
]);

export type DevServerMessage = z.infer<typeof devServerMessageSchema>;

export const DEVSERVER_MESSAGE_TYPES = [
  'devserver:list',
  'devserver:list.result',
  'devserver:launch',
  'devserver:launch.result',
  'devserver:stop',
  'devserver:stop.result',
  'dev_server_detected',
  'dev_server_ready',
  'dev_server_stopped',
] as const satisfies readonly DevServerMessage['type'][];
