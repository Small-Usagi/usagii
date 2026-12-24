import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

export const NOTIFICATION_WHEN = ['always', 'away', 'never'] as const;
export const NOTIFICATION_CONTENT = ['message', 'chat', 'project'] as const;
export const NOTIFICATION_EVENT_IDS = [
  'done',
  'permission',
  'question',
  'problem',
  'checks',
  'limits',
  'update',
] as const;
export const NOTIFICATION_SOUNDS = ['none', 'chime', 'bell', 'pop', 'knock', 'rise'] as const;

const whenSchema = z.enum(NOTIFICATION_WHEN);
const contentSchema = z.enum(NOTIFICATION_CONTENT);
const soundSchema = z.enum(NOTIFICATION_SOUNDS);

/** Notifications: when to show one, about what, and which sounds play. */
export const notificationSettingsSchema = z.strictObject({
  when: whenSchema.default('away'),
  /** Uses the computer's own notifications while Usagii is minimized or behind another window. */
  system: z.boolean().default(true),
  content: contentSchema.default('message'),
  badge: z.boolean().default(true),
  flash: z.boolean().default(true),
  events: z
    .strictObject({
      done: z.boolean().default(true),
      permission: z.boolean().default(true),
      question: z.boolean().default(true),
      problem: z.boolean().default(true),
      checks: z.boolean().default(true),
      limits: z.boolean().default(false),
      update: z.boolean().default(true),
    })
    .default({
      done: true,
      permission: true,
      question: true,
      problem: true,
      checks: true,
      limits: false,
      update: true,
    }),
  /** Shortest reply that notifies when "Agent is done" is on. */
  minSeconds: z.enum(['0', '30', '60', '300']).default('30'),
  /** Percent left of a plan when "A plan runs low" notifies. */
  lowAt: z.enum(['25', '10', '5']).default('10'),
  doneSound: soundSchema.default('chime'),
  waitingSound: soundSchema.default('knock'),
  volume: z.int().min(0).max(100).default(60),
});
export type NotificationSettings = z.output<typeof notificationSettingsSchema>;
export type NotificationWhen = NotificationSettings['when'];
export type NotificationContent = NotificationSettings['content'];
export type NotificationEventId =
  NotificationSettings['events'] extends Record<infer K, boolean> ? K : never;
export type NotificationSound = NotificationSettings['doneSound'];

export const NOTIFICATION_SETTINGS_DEFAULTS: NotificationSettings =
  notificationSettingsSchema.parse({});

/** Notifications: methods, events and settings on the app channel. */
export const NOTIFICATIONS_METHODS = {
  /** The chats on screen and the app's language; sent whenever either changes. */
  'notifications.viewing': appMethod(
    z.strictObject({
      threadIds: z.array(z.uuid()).max(16),
      locale: z.enum(['en', 'ja', 'zh-Hans', 'zh-Hant']),
    }),
    z.strictObject({}),
  ),
  /** Sends the text as a real notification, the way the current settings would. */
  'notifications.test': appMethod(
    z.strictObject({ title: z.string().min(1).max(200), body: z.string().max(500) }),
    z.strictObject({ shown: z.enum(['system', 'app']) }),
  ),
} as const satisfies AppMethodMap;

export const NOTIFICATIONS_EVENTS = {
  /** One thing that happened: `toast` shows it inside the app, `sound` says which sound to play. */
  'notifications.show': z.strictObject({
    kind: z.enum(NOTIFICATION_EVENT_IDS),
    threadId: z.uuid().optional(),
    title: z.string().max(200),
    body: z.string().max(500),
    toast: z.boolean(),
    sound: z.enum(['done', 'waiting']).optional(),
  }),
  /** The user clicked a system notification about this chat. */
  'notifications.open': z.strictObject({ threadId: z.uuid() }),
} as const satisfies AppEventMap;

export const NOTIFICATIONS_SETTINGS = {
  notifications: appSetting(notificationSettingsSchema, NOTIFICATION_SETTINGS_DEFAULTS),
} as const satisfies AppSettingMap;
