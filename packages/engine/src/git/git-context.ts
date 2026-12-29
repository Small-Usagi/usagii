import { join, normalize } from 'node:path';
import { buildDistroArgv } from '../wsl/cli';
import { toWslUnc } from '../wsl/paths';
import type { GitRoute } from './which-git';

/** One resolved checkout: how to reach its Git and where its files are for this process. */
export interface GitContext {
  readonly route: GitRoute;
  /** Same route with `-C <toplevel>`. */
  readonly topRoute: GitRoute;
  /** Toplevel as git sees it (Linux path for WSL). */
  readonly gitTop: string;
  /** Toplevel as this process's fs sees it (UNC for WSL). */
  readonly fsTop: string;
  /** Absolute git dir as git sees it. */
  readonly gitDir: string;
}

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** The first line of `stdout` when it is a full object id. */
export function firstOid(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
  return OID.test(line) ? line : null;
}

/** argv for `args` on `route`; WSL env rides inside the distro as `env K=V git …`. */
export function gitArgv(
  route: GitRoute,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
): string[] {
  if (route.env === 'wsl') {
    const prefix = env ? ['env', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)] : [];
    return ['wsl.exe', ...buildDistroArgv(route.distro, [...prefix, ...route.command, ...args])];
  }
  return [...route.command, ...args];
}

export function joinGitPath(ctx: GitContext, name: string): string {
  return ctx.route.env === 'wsl'
    ? `${ctx.gitDir.replace(/\/+$/, '')}/${name}`
    : join(ctx.gitDir, name);
}

export function fsGitPath(ctx: GitContext, gitPath: string): string {
  return ctx.route.env === 'wsl' ? toWslUnc(ctx.route.distro, gitPath) : normalize(gitPath);
}

export function normalizeGitPath(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}
