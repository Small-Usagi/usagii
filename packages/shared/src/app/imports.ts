import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

/** Harnesses whose own chats can be brought in; the names are harness ids. */
export const IMPORT_SOURCES = [
  'claude-code',
  'codex',
  'opencode',
  'antigravity',
  'copilot-cli',
  'deepseek-harness',
  'codebuddy-code',
  'pi',
] as const;
export const importSourceSchema = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof importSourceSchema>;

/** Chats younger than this are the "recent" ones. */
export const IMPORT_RECENT_DAYS = 30;
/** Projects one search shows; the ones used last come first. */
export const IMPORT_PROJECT_MAX = 500;

const count = z.int().min(0);
/** `null` stands for chats that did not run in a project folder. */
const folder = z.string().min(1).max(1024).nullable();

export const importProjectSchema = z.strictObject({
  folder,
  /** Whether the folder is still there. Only then can its chats be imported. */
  exists: z.boolean(),
  sources: z.array(importSourceSchema).min(1),
  /** Chats that are not here yet, and how many of those are recent. */
  chats: count,
  recentChats: count,
  /** Chats an earlier import brought in. */
  imported: count,
  /** Chats whose text the harness did not keep in a readable form. */
  unreadable: count,
});
export type ImportProject = z.infer<typeof importProjectSchema>;

/** Bringing in chats of other agents: methods, events and settings on the app channel. */
export const IMPORT_METHODS = {
  /** Looks for chats on this computer. Answers at once; the result arrives as `import.found`. */
  'import.scan': appMethod(z.strictObject({}), z.strictObject({})),
  /** Imports projects of the last scan. Answers at once and reports as `import.progress` and `import.finished`. */
  'import.start': appMethod(
    z.strictObject({
      folders: z.array(folder).min(1).max(IMPORT_PROJECT_MAX),
      recentOnly: z.boolean(),
    }),
    z.strictObject({ total: count }),
  ),
  /** Stops after the chat being written. What is already in stays. */
  'import.stop': appMethod(z.strictObject({}), z.strictObject({})),
  /** The imported chats of each project, by project id. */
  'import.homes': appMethod(
    z.strictObject({}),
    z.strictObject({
      projects: z
        .record(z.string().min(1).max(128), z.array(z.string().min(1).max(128)).max(10_000))
        .refine((value) => Object.keys(value).length <= 1000, 'too many projects'),
    }),
  ),
} as const satisfies AppMethodMap;

export const IMPORT_EVENTS = {
  'import.found': z.strictObject({
    projects: z.array(importProjectSchema).max(IMPORT_PROJECT_MAX),
    /** Harnesses that are here but could not be read. */
    failedSources: z.array(importSourceSchema).max(IMPORT_SOURCES.length),
  }),
  'import.progress': z.strictObject({
    done: count,
    total: count,
    /** The project of the chat just handled. `added` leaves out chats that were already here, empty or failed. */
    project: z.strictObject({
      folder,
      sources: z.array(importSourceSchema).max(IMPORT_SOURCES.length),
      done: count,
      total: count,
      added: count,
    }),
  }),
  'import.finished': z.strictObject({
    projects: count,
    chats: count,
    /** Already here, or without any message. */
    skipped: count,
    failed: count,
    stopped: z.boolean(),
  }),
} as const satisfies AppEventMap;

export const IMPORT_SETTINGS = {} as const satisfies AppSettingMap;
