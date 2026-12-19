import { z } from 'zod';

/** Current persisted shape version of {@link hotkeySettingsSchema}. */
export const HOTKEY_SETTINGS_VERSION = 1 as const;

/** Maximum number of user keybinding overrides persisted in one settings record. */
export const HOTKEY_SETTINGS_MAX_OVERRIDES = 128;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Stable app hotkey identifier (e.g. `palette.toggle`, `layout.toggleTerminal`). */
export const hotkeyIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !v.includes('\0') && !FORBIDDEN_KEYS.has(v), {
    message: 'Invalid hotkey id',
  });

/** One chord string (e.g. `Mod+K`, `Alt+ArrowLeft`). */
export const hotkeyChordStringSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => !/[\0\r\n]/.test(v), {
    message: 'Hotkey chord must not contain control characters',
  });

/**
 * One persisted override value matching TanStack Hotkeys `CustomHotkeys`:
 * - chord string (`"Mod+K"`),
 * - multi-step sequence (`["G", "G"]`, up to 4 steps), or
 * - `null` (explicitly unbound).
 */
export const hotkeyOverrideValueSchema = z.union([
  hotkeyChordStringSchema,
  z.array(hotkeyChordStringSchema).min(1).max(4),
  z.null(),
]);

export type HotkeyOverrideValue = z.infer<typeof hotkeyOverrideValueSchema>;

/**
 * @primitive hotkeySettingsSchema
 * @invariants
 * - Strict `{ version: 1, overrides: Record<string, string | string[] | null> }`; unknown keys
 *   and prototype-pollution keys are rejected.
 * - Bounded to at most `HOTKEY_SETTINGS_MAX_OVERRIDES` (128) entries, each key ≤128 chars and each
 *   chord ≤64 chars with zero NUL/CR/LF bytes.
 * - Pure shared Zod schema (zero engine/UI imports); carries only user shortcut overrides, never secrets.
 * @consumers `hotkeys.settings.get|set|result` durable frames, `HotkeySettingsStore`,
 *   `createHotkeySettings`, `KeybindingsSettingsPanel`, `src-tauri/src/protocol.rs`
 */
export const hotkeySettingsSchema = z.strictObject({
  version: z.literal(HOTKEY_SETTINGS_VERSION).default(HOTKEY_SETTINGS_VERSION),
  overrides: z
    .record(hotkeyIdSchema, hotkeyOverrideValueSchema)
    .refine((map) => Object.keys(map).length <= HOTKEY_SETTINGS_MAX_OVERRIDES, {
      message: `At most ${HOTKEY_SETTINGS_MAX_OVERRIDES} hotkey overrides allowed`,
    })
    .default({}),
});

export type HotkeySettings = z.infer<typeof hotkeySettingsSchema>;
export type HotkeySettingsInput = z.input<typeof hotkeySettingsSchema>;

export const DEFAULT_HOTKEY_SETTINGS: HotkeySettings = {
  version: HOTKEY_SETTINGS_VERSION,
  overrides: {},
};
