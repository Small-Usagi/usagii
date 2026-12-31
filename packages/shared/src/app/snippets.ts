import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

/** Snippets one list holds; the rest are left out. */
export const SNIPPET_LIST_MAX = 512;
/** Characters of one snippet; a longer file is left out. */
export const SNIPPET_BODY_MAX = 65_536;

/** What a `#name` looks like. A file in a folder is `folder-name`, since a `#name` holds no `:`. */
export const SNIPPET_NAME_PATTERN = /^[a-zA-Z][\w-]{0,127}$/;

/** One saved text of the `#` menu, from `.usagii/snippets/<name>.md`. */
export const snippetSchema = z.strictObject({
  name: z.string().regex(SNIPPET_NAME_PATTERN),
  description: z.string().max(2_000),
  /** The text; its `{{variable}}` places become the fields to fill in. */
  body: z.string().min(1).max(SNIPPET_BODY_MAX),
  /** `own`: in the user's home folder. `project`: comes with the repo. */
  origin: z.enum(['own', 'project']),
});
export type Snippet = z.infer<typeof snippetSchema>;

export const SNIPPETS_METHODS = {
  /** The user's own snippets; with `project` also that repo's, which win a name clash. */
  'snippets.list': appMethod(
    z.strictObject({ project: z.string().min(1).max(1024).optional() }),
    z.strictObject({ snippets: z.array(snippetSchema).max(SNIPPET_LIST_MAX) }),
  ),
} as const satisfies AppMethodMap;

export const SNIPPETS_EVENTS = {
  /** One of the user's own snippets changed on disk: read the list again. */
  'snippets.changed': z.strictObject({}),
} as const satisfies AppEventMap;

export const SNIPPETS_SETTINGS = {} as const satisfies AppSettingMap;
