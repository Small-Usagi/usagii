import {
  type AppCommand,
  COMMAND_NAME_PATTERN,
  COMMAND_PROMPT_MAX,
  RESERVED_COMMAND_NAMES,
} from '@usagii/shared';
import type { CatalogKey } from '../../../i18n/types';
import { AppCallError } from '../../../lib/app-rpc';

export interface CommandValues {
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
}

export const EMPTY_COMMAND: CommandValues = { name: '', description: '', prompt: '' };

/** What the user types after the slash, without a leading slash and in lower case. */
export const cleanName = (value: string): string => value.trim().replace(/^\//, '').toLowerCase();

const ERROR_KEYS: Record<string, CatalogKey> = {
  invalid_name: 'commands.error.invalid_name',
  reserved_name: 'commands.error.reserved_name',
  reserved_group: 'commands.error.reserved_group',
  already_exists: 'commands.error.already_exists',
  empty_prompt: 'commands.error.empty_prompt',
  prompt_too_long: 'commands.error.prompt_too_long',
  description_too_long: 'commands.error.description_too_long',
  conflict: 'commands.error.conflict',
  not_found: 'commands.error.not_found',
};

export const errorKey = (code: string): CatalogKey => ERROR_KEYS[code] ?? 'commands.error.failed';

export const codeOf = (error: unknown): string =>
  error instanceof AppCallError ? error.code : 'failed';

/** Whether `value` can be the name of a new command; `except` is the command being renamed. */
export function nameProblem(
  t: (key: CatalogKey) => string,
  commands: readonly AppCommand[],
  value: string,
  except?: string,
): string | undefined {
  const name = cleanName(value);
  if (!COMMAND_NAME_PATTERN.test(name)) return t('commands.error.invalid_name');
  if (RESERVED_COMMAND_NAMES.has(name)) return t('commands.error.reserved_name');
  if (commands.some((command) => command.name === name && command.name !== except)) {
    return t('commands.error.already_exists');
  }
  return undefined;
}

/** What is wrong with each field; empty when it can be saved. `except` is the command being edited. */
export function fieldProblems(
  t: (key: CatalogKey) => string,
  values: CommandValues,
  commands: readonly AppCommand[],
  except?: string,
): Partial<Record<'name' | 'prompt', string>> {
  const name = nameProblem(t, commands, values.name, except);
  const prompt =
    values.prompt.trim() === ''
      ? t('commands.error.empty_prompt')
      : values.prompt.length > COMMAND_PROMPT_MAX
        ? t('commands.error.prompt_too_long')
        : undefined;
  return { ...(name ? { name } : {}), ...(prompt ? { prompt } : {}) };
}
