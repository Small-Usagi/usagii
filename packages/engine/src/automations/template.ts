import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';

/** Values a prompt or command can use. One that doesn't apply is left out and becomes empty text. */
export interface TemplateValues {
  readonly 'project.name'?: string;
  readonly 'project.path'?: string;
  readonly 'git.branch'?: string;
  readonly 'git.headSha'?: string;
  readonly 'trigger.type'?: string;
  readonly 'session.id'?: string;
  readonly 'session.title'?: string;
  readonly timestamp?: string;
}

const NAMES: ReadonlySet<string> = new Set([
  'project.name',
  'project.path',
  'git.branch',
  'git.headSha',
  'trigger.type',
  'session.id',
  'session.title',
  'timestamp',
] satisfies (keyof TemplateValues)[]);
const VARIABLE = /\{\{\s*([a-zA-Z.]+)\s*\}\}/g;
const MAX_VALUE_CHARS = 1_024;

/** One line, without secrets: branch names and titles come from outside and must not pose as instructions. */
function clean(value: string): string {
  const line = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return maskSecretsWithPlaceholders(line).text.slice(0, MAX_VALUE_CHARS);
}

/**
 * @primitive fillPrompt
 * @invariants Fills `{{name}}` in one pass, so a value can't bring in another variable. Unknown names stay as
 * written. The result is only ever sent as a user turn, never as part of the system prompt.
 * @consumers `AutomationExecutor`
 */
export function fillPrompt(template: string, values: TemplateValues): string {
  return template.replace(VARIABLE, (whole, name: string) =>
    NAMES.has(name) ? clean(values[name as keyof TemplateValues] ?? '') : whole,
  );
}

/**
 * One value for a `{{name}}` of a command file, cleaned like in {@link fillPrompt}. `undefined` for a name that is
 * none of these.
 */
export function contextValue(values: TemplateValues, name: string): string | undefined {
  return NAMES.has(name) ? clean(values[name as keyof TemplateValues] ?? '') : undefined;
}

const envName = (name: string): string =>
  `USAGII_AUTOMATION_${name.replace(/[A-Z]/g, '_$&').replaceAll('.', '_').toUpperCase()}`;

/** `cmd.exe` puts a variable's value in the line before it reads the line, so these would run as code there. */
const UNSAFE_IN_CMD = /["%&|<>^!()]/;

/**
 * @primitive fillCommand
 * @invariants
 * - A value never becomes code: a branch can be called `$(rm -rf ~)`. For `sh` each `{{name}}` becomes a reference
 *   to an environment variable. For `cmd.exe`, where that isn't enough, the value is filled in only when it has no
 *   special character; otherwise the result is null and nothing may run.
 * - Every value is also in `env` as `USAGII_AUTOMATION_*`.
 * @consumers `AutomationExecutor`
 */
export function fillCommand(
  command: string,
  values: TemplateValues,
  shell: 'cmd' | 'sh',
): { readonly command: string; readonly env: Record<string, string> } | null {
  const env: Record<string, string> = {};
  for (const name of NAMES) {
    env[envName(name)] = clean(values[name as keyof TemplateValues] ?? '');
  }
  let unsafe = false;
  const filled = command.replace(VARIABLE, (whole, name: string) => {
    if (!NAMES.has(name)) return whole;
    if (shell === 'sh') return `\${${envName(name)}}`;
    const value = env[envName(name)] ?? '';
    unsafe ||= UNSAFE_IN_CMD.test(value);
    return value;
  });
  return unsafe ? null : { command: filled, env };
}

/** Whether a text uses one of the `git.*` values, which cost a look at the repository. */
export const usesGitValues = (template: string): boolean => /\{\{\s*git\./.test(template);
