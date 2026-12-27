import { posix } from 'node:path';
import { classifyPath, PathError } from '../wsl/paths';

/** What a lease can cover. */
export type LeaseScopeKind = 'file' | 'worktree' | 'thread';

const WSL_KEY = /^wsl:([^:/\\]+):(\/.*)$/i;
const WSL_MOUNT = /^\/mnt\/([a-z])(?=\/|$)/i;

/** Resolves `.`, `..` and repeated slashes, and drops a trailing slash (never the root's own). */
function cleanAbsolute(path: string): string {
  const normalized = posix.normalize(path);
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

/** `/mnt/c/Repo` -> `c:/repo`; `null` when the Linux path is not on a Windows mount. */
function fromWindowsMount(linuxPath: string): string | null {
  const drive = WSL_MOUNT.exec(linuxPath)?.[1];
  return drive ? `${drive}:${linuxPath.slice(6) || '/'}`.toLowerCase() : null;
}

function linuxKey(path: string, distro?: string): string {
  const clean = cleanAbsolute(path);
  return fromWindowsMount(clean) ?? (distro ? `wsl:${distro.toLowerCase()}:${clean}` : clean);
}

function canonicalPath(rawTarget: string): string {
  // `canonicalWorktreeKey` output is a valid target too, so normalizing twice changes nothing.
  const wslKey = WSL_KEY.exec(rawTarget);
  if (wslKey?.[1] && wslKey[2]) return linuxKey(wslKey[2], wslKey[1]);
  const classified = classifyPath(rawTarget);
  switch (classified.kind) {
    case 'windows': {
      const slashed = classified.path.replaceAll('\\', '/');
      return `${slashed.slice(0, 2)}${cleanAbsolute(slashed.slice(2))}`.toLowerCase();
    }
    case 'unc':
      return `/${cleanAbsolute(classified.path.replaceAll('\\', '/').slice(1))}`.toLowerCase();
    case 'wsl':
      return linuxKey(classified.linuxPath, classified.distro);
    case 'posix':
      return linuxKey(classified.path);
  }
}

/**
 * @primitive normalizeLeaseScope
 * @invariants
 * - One target always maps to one key (`file:<path>`, `worktree:<path>`, `thread:<id>`), and the
 *   function is idempotent and purely lexical (no file system access, so it never boots a WSL distro).
 * - Paths use `/`, with `.`, `..` and repeated slashes resolved. Windows drive and UNC paths are
 *   lowercased and `/mnt/<drive>/...` becomes `<drive>:/...`; other Linux paths keep their case.
 *   `\\wsl$\<distro>\...` and `\\wsl.localhost\<distro>\...` share the key `wsl:<distro>:<linuxPath>`.
 * - Relative paths, device paths and empty ids throw `PathError`.
 * @consumers `claimWorktreeFiles`
 */
export function normalizeLeaseScope(kind: LeaseScopeKind, rawTarget: string): string {
  const target = rawTarget.trim();
  if (!target) throw new PathError('unsupported_path', 'lease target must not be empty');
  return `${kind}:${kind === 'thread' ? target : canonicalPath(target)}`;
}
