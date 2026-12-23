import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appSetting } from './contract';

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
export const NOTIFICATIONS_METHODS = {} as const satisfies AppMethodMap;

export const NOTIFICATIONS_EVENTS = {} as const satisfies AppEventMap;

export const NOTIFICATIONS_SETTINGS = {
  notifications: appSetting(notificationSettingsSchema, NOTIFICATION_SETTINGS_DEFAULTS),
} as const satisfies AppSettingMap;
