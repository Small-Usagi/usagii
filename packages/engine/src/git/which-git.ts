import { buildDistroArgv } from '../wsl/cli';
import { classifyPath, PathError } from '../wsl/paths';

/** A WSL path never yields `git.exe` (blueprint §9 rule 6). */
export type GitRoute =
  | { env: 'windows'; command: string[] }
  | { env: 'wsl'; distro: string; command: string[] };

export function resolveGit(repoPath: string, defaultDistro?: string): GitRoute {
  const path = classifyPath(repoPath);
  switch (path.kind) {
    case 'wsl':
      return { env: 'wsl', distro: path.distro, command: ['git', '-C', path.linuxPath] };
    case 'posix':
      if (defaultDistro === undefined) {
        throw new PathError('needs_distro', 'a Linux path needs a distro');
      }
      return { env: 'wsl', distro: defaultDistro, command: ['git', '-C', path.path] };
    case 'windows':
    case 'unc':
      return { env: 'windows', command: ['git.exe', '-C', path.path] };
  }
}

export function toProcessArgv(route: GitRoute): string[] {
  return route.env === 'wsl'
    ? ['wsl.exe', ...buildDistroArgv(route.distro, route.command)]
    : route.command;
}

/**
 * {@link resolveGit}, except that a Linux path without a distro is routable on a non-Windows host
 * (development and CI), where plain `git` is used.
 */
export function gitRouteFor(repoPath: string, distro?: string): GitRoute {
  try {
    return resolveGit(repoPath, distro);
  } catch (err) {
    if (process.platform !== 'win32' && distro === undefined && repoPath.startsWith('/')) {
      return { env: 'windows', command: ['git', '-C', repoPath] };
    }
    throw err;
  }
}

/** Full argv prefix for Git in `repoPath`, routed like {@link gitRouteFor}. */
export function gitArgvFor(repoPath: string, distro?: string): string[] {
  return toProcessArgv(gitRouteFor(repoPath, distro));
}
