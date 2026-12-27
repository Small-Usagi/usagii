import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

/** Output lines sent for one command, and how much of each. */
export const BACKGROUND_OUTPUT_LINES = 40;
export const BACKGROUND_TEXT_CHARS = 400;
/** Commands one chat keeps in its list. */
export const BACKGROUND_COMMANDS_MAX = 12;

/** A shell command an agent started that has been running for a while, or did before it ended. */
const backgroundCommandSchema = z.strictObject({
  id: z.string().min(1).max(64),
  command: z.string().min(1).max(BACKGROUND_TEXT_CHARS),
  status: z.enum(['running', 'done', 'failed', 'stopped']),
  /** Epoch ms. */
  startedAt: z.int().positive(),
  finishedAt: z.int().positive().optional(),
  exitCode: z.int().optional(),
  /** The end of the output, newest line last. */
  output: z.array(z.string().max(BACKGROUND_TEXT_CHARS)).max(BACKGROUND_OUTPUT_LINES),
});
export type BackgroundCommandState = z.infer<typeof backgroundCommandSchema>;

const threadId = z.string().min(1).max(128);
const commands = z.array(backgroundCommandSchema).max(BACKGROUND_COMMANDS_MAX);

export const BACKGROUND_METHODS = {
  'background.list': appMethod(z.strictObject({ threadId }), z.strictObject({ commands })),
  /** `stopped: false` when the command had already ended. */
  'background.stop': appMethod(
    z.strictObject({ threadId, id: z.string().min(1).max(64) }),
    z.strictObject({ stopped: z.boolean() }),
  ),
} as const satisfies AppMethodMap;

export const BACKGROUND_EVENTS = {
  /** A chat's whole list, whenever a command joins it, prints or ends. */
  'background.changed': z.strictObject({ threadId, commands }),
} as const satisfies AppEventMap;

export const BACKGROUND_SETTINGS = {} as const satisfies AppSettingMap;
