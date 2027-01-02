/**
 * @primitive windowsCmdExe & windowsPowerShellExe (trusted Windows command interpreter paths)
 * @invariants Returns `<system directory>\cmd.exe` or `<system directory>\WindowsPowerShell\v1.0\powershell.exe`,
 * where the system directory comes from `GetSystemDirectoryW` (kernel32), never from `ComSpec`,
 * `SystemRoot`, `windir`, `PATH` or the working directory: an environment value would let whoever
 * sets it choose the program that runs every `.cmd`/`.bat` shim or shell command, and a bare
 * `cmd.exe` / `powershell.exe` is searched in the spawn cwd (an untrusted worktree) first. Falls
 * back to `C:\Windows\System32` off Windows (never spawned there) or if the call fails. Resolved
 * once and cached.
 * @consumers `ProcessRunner.spawnManaged` (`.cmd`/`.bat` shims), `createProcessRunnerExec`
 * (Auto-Verify on Windows roots), `InlineShellRunner` (Windows PowerShell target), `acp/probe.ts`
 * (`runCliCommand` shims), `defaultHookCommandExecutor` (agent hooks), `packages/engine/test/windows-cmd.test.ts`
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';

const FALLBACK_SYSTEM_DIR = 'C:\\Windows\\System32';

let cachedSystemDir: string | null | undefined;

/** Reads the system directory through kernel32; `null` when unavailable. */
function querySystemDirectory(): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const k32 = dlopen('kernel32.dll', {
      GetSystemDirectoryW: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
    });
    try {
      const buf = new Uint16Array(520);
      const len = k32.symbols.GetSystemDirectoryW(ptr(buf), buf.length);
      if (len === 0 || len >= buf.length) return null;
      const dir = String.fromCharCode(...buf.subarray(0, len));
      return /^[A-Za-z]:\\/.test(dir) ? dir : null;
    } finally {
      k32.close();
    }
  } catch {
    return null;
  }
}

function resolvedSystemDir(query?: () => string | null): string {
  let raw: string | null;
  if (query) {
    raw = query();
  } else {
    if (cachedSystemDir === undefined) {
      cachedSystemDir = querySystemDirectory();
    }
    raw = cachedSystemDir;
  }
  return (raw ?? FALLBACK_SYSTEM_DIR).replace(/\\+$/, '');
}

/**
 * `<system directory>\cmd.exe`, independent of the environment. `query` replaces the kernel32
 * lookup (tests only) and bypasses the cache.
 */
export function windowsCmdExe(query?: () => string | null): string {
  return `${resolvedSystemDir(query)}\\cmd.exe`;
}

/**
 * `<system directory>\WindowsPowerShell\v1.0\powershell.exe`, independent of the environment and
 * spawn cwd. `query` replaces the kernel32 lookup (tests only) and bypasses the cache.
 */
export function windowsPowerShellExe(query?: () => string | null): string {
  return `${resolvedSystemDir(query)}\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

const UNSAFE_CMD_ARG_RE = /[\0\r\n;&|`$<>%^!()"]/;

/** True when any argument contains Windows `cmd.exe` metacharacters unsafe for `.cmd`/`.bat` shims. */
export function hasUnsafeCmdArgs(args: readonly string[]): boolean {
  return args.some((arg) => UNSAFE_CMD_ARG_RE.test(arg));
}
