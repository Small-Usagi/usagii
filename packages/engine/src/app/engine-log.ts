import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';
import { maskSecretsWithPlaceholders, redactSensitiveText } from '../preview/trace-redaction';

const MAX_BYTES = 1024 * 1024;
const LOG_FILE = 'engine.log';

/**
 * @primitive installEngineLog
 * @invariants Copies `console.warn` and `console.error` to `<dir>/engine.log`, with keys and tokens redacted via
 * `maskSecretsWithPlaceholders` + `redactSensitiveText`. The file moves to `engine.old.log` at 1 MB, so logs never
 * take more than 2 MB. A log that can't be written never throws. `readEngineLog` applies the same composition to
 * the full text before splitting lines so reports never leak quoted or multi-line credentials.
 * @consumers `main.ts`, `packages/engine/test/engine-log.test.ts`
 */
export function installEngineLog(dir: string): () => void {
  const file = join(dir, LOG_FILE);
  const write = (level: string, args: readonly unknown[]): void => {
    try {
      mkdirSync(dir, { recursive: true });
      const text = redactSensitiveText(maskSecretsWithPlaceholders(format(...args)).text);
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size > MAX_BYTES) renameSync(file, join(dir, 'engine.old.log'));
      appendFileSync(file, `${new Date().toISOString()} ${level} ${text}\n`, 'utf8');
    } catch {
      // Logging is best effort; the console still has the line.
    }
  };
  const { warn, error } = console;
  console.warn = (...args: unknown[]) => {
    warn(...args);
    write('warn', args);
  };
  console.error = (...args: unknown[]) => {
    error(...args);
    write('error', args);
  };
  return () => {
    console.warn = warn;
    console.error = error;
  };
}

/** The newest lines of the log, redacted on full text before splitting, for the problem report. */
export function readEngineLog(dir: string, lines: number): string[] {
  try {
    const text = readFileSync(join(dir, LOG_FILE), 'utf8').trimEnd();
    return redactSensitiveText(maskSecretsWithPlaceholders(text).text).split('\n').slice(-lines);
  } catch {
    return [];
  }
}
