import { classifyPath } from '../wsl/paths';
import { forwardToWsl } from './cli-env';

/**
 * @primitive addProjectEnv
 * @invariants Puts a project's own environment variables into `env` for a program that starts in `root`. They are the
 * user's explicit choice, so secret-looking names are kept; an inherited name that differs only in case is replaced,
 * because Windows has one variable for both. Programs inside WSL get them through `WSLENV`.
 * @consumers `AcpAdapter`, `WorktreeBroker`, `PtyTerminalManager`, `createProcessRunnerExec`, `InlineShellRunner`
 */
export function addProjectEnv(
  env: Record<string, string>,
  vars: Readonly<Record<string, string>> | undefined,
  root: string | undefined,
  distro?: string | null,
): void {
  const names = Object.keys(vars ?? {});
  if (!vars || names.length === 0) return;
  for (const name of names) {
    for (const key of Object.keys(env)) {
      if (key !== name && key.toUpperCase() === name.toUpperCase()) delete env[key];
    }
    env[name] = vars[name] ?? '';
  }
  if (distro || (root && classifyPath(root).kind === 'wsl')) forwardToWsl(env, names);
}
