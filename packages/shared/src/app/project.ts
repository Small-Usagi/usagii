import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  chatPlaceSchema,
} from './contract';

/** Settings of one project: methods, events and settings on the app channel. */
export const PROJECT_METHODS = {
  /** Best matches for `query` among the files or folders the chat works in, as `/`-separated paths. */
  'project.search': appMethod(
    z.strictObject({
      chat: chatPlaceSchema,
      kind: z.enum(['file', 'folder']),
      query: z.string().max(256),
    }),
    z.strictObject({ paths: z.array(z.string().max(4096)).max(50) }),
  ),
} as const satisfies AppMethodMap;

export const PROJECT_EVENTS = {} as const satisfies AppEventMap;

export const PROJECT_SETTINGS = {} as const satisfies AppSettingMap;
