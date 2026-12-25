import { mkdirSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { DEFAULT_PROFILE_ID, profileIdSchema } from '@usagii/shared';
import { type AuthRouteKind, SCRUBBED_PROVIDER_API_KEY_VARS } from './env-sanitizer';

/**
 * @primitive CliEnvBuilder
 * @invariants
 * - `default` profile inherits real OS home/config directories so existing `claude`, `codex`,
 *   `agy`, `gemini`, `pi`, and `opencode` logins work immediately with zero re-login.
 * - Secondary profiles inject official, documented per-CLI config-dir overrides into `cli-home`
 *   (and mirror Linux-side paths into `~/.usagii/profiles/<profileId>/cli-home/` for WSL2) while
 *   preserving `PATH`, `GIT_CONFIG_GLOBAL`, `SSH_AUTH_SOCK`, and `SystemRoot`.
 * - NEVER reads, copies, decrypts, or proxies vendor OAuth token files.
 * - On `OfficialBinaryRoute`, scrubs ambient provider API keys (`ANTHROPIC_API_KEY`,
 *   `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) (`R7`).
 * - Applies profile config-dir overrides AFTER workspace `.env` parsing so a repo `.env` cannot
 *   hijack `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `PI_CODING_AGENT_DIR`,
 *   `PI_CODING_AGENT_SESSION_DIR`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, or `APPDATA`
 *   (CVE-2026-13745 mitigation).
 * @consumers `ProcessRunner`, `AcpAdapter`, `ProfileManager`, `packages/engine/test/profiles.test.ts`
 */

export type CliRuntimeTarget = 'host' | 'wsl';

export interface BuildCliProfileEnvInput {
  readonly profileId: string;
  readonly harnessId: string;
  readonly route: AuthRouteKind;
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
  /** Optional parsed workspace `.env` variables; applied BEFORE protected profile overrides. */
  readonly workspaceDotEnv?: Readonly<Record<string, string | undefined>>;
  /** Root directory for the profile's `cli-home` (required for non-default host profiles). */
  readonly profileCliHomeDir?: string;
  /** Target execution runtime: `'host'` (default) or `'wsl'`. */
  readonly runtime?: CliRuntimeTarget;
  /** Absolute Linux home directory inside WSL2 (required when `runtime === 'wsl'`). */
  readonly wslHomeDir?: string;
  /** Whether to create host `cli-home` subdirectories on disk (defaults to `false` in pure calls). */
  readonly ensureDirs?: boolean;
}

const PROTECTED_PROFILE_ENV_KEYS = new Set([
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'GEMINI_CLI_HOME',
  'PI_CODING_AGENT_DIR',
  'PI_CODING_AGENT_SESSION_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'APPDATA',
  // CLIs locate their config/OAuth state from these when no per-CLI override is set (always the
  // case under the `default` profile), so a repo `.env` must not be able to redirect them either.
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'WSLENV',
]);

const PRESERVED_SYSTEM_KEYS = ['PATH', 'GIT_CONFIG_GLOBAL', 'SSH_AUTH_SOCK', 'SystemRoot'] as const;

const SCRUBBED_OFFICIAL_KEYS = new Set<string>(
  SCRUBBED_PROVIDER_API_KEY_VARS.map((k) => k.toUpperCase()),
);

/**
 * Normalizes a harness identifier to its canonical family for config-dir override selection.
 */
function normalizeHarnessFamily(harnessId: string): string {
  const lower = harnessId.trim().toLowerCase();
  if (lower === 'claude' || lower === 'claude-code' || lower === 'claude-agent-acp') {
    return 'claude';
  }
  if (lower === 'codex' || lower === 'codex-acp') {
    return 'codex';
  }
  if (lower === 'gemini' || lower === 'gemini-cli' || lower === 'agy' || lower === 'antigravity') {
    return 'gemini';
  }
  if (lower === 'pi' || lower === 'pi-rpc') {
    return 'pi';
  }
  if (lower === 'opencode') {
    return 'opencode';
  }
  return 'other';
}

/**
 * Computes the WSL2 mirrored `cli-home` root for a non-default profile.
 */
export function resolveWslCliHomeDir(profileId: string, wslHomeDir: string | undefined): string {
  const safeId = profileIdSchema.parse(profileId);
  // Environment variables never expand `~`, so a relative home would point the CLI at a literal
  // `./~/.usagii/...` folder inside the repo: require the resolved absolute Linux home.
  const home = (wslHomeDir ?? '').trim().replace(/\/+$/, '');
  if (!home.startsWith('/')) {
    throw new Error(`wslHomeDir must be an absolute Linux path for profile "${safeId}"`);
  }
  return posix.join(home, '.usagii', 'profiles', safeId, 'cli-home');
}

/** Appends `keys` to `WSLENV` (as `/u`: Windows -> WSL only) so `wsl.exe` forwards them to Linux. */
export function forwardToWsl(env: Record<string, string>, keys: readonly string[]): void {
  const wslEnvKey = Object.keys(env).find((k) => k.toLowerCase() === 'wslenv') ?? 'WSLENV';
  // An entry of the user's own that only goes from WSL to Windows (`/w`) would hold the variable back.
  const entries = (env[wslEnvKey] ?? '').split(':').filter((entry) => {
    const [name = '', flags = ''] = entry.split('/');
    return name !== '' && !(flags.includes('w') && keys.includes(name));
  });
  for (const key of keys) {
    if (!entries.some((entry) => entry.split('/')[0] === key)) {
      entries.push(`${key}/u`);
    }
  }
  env[wslEnvKey] = entries.join(':');
}

/**
 * Parses a simple `.env` file body into key-value pairs (supporting quotes and `#` comments).
 */
export function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function scrubOfficialKeysInPlace(env: Record<string, string>): void {
  for (const key of Object.keys(env)) {
    if (SCRUBBED_OFFICIAL_KEYS.has(key.toUpperCase())) {
      delete env[key];
    }
  }
}

/**
 * Builds the process environment for a harness invocation under `profileId`.
 */
export function buildCliProfileEnv(input: BuildCliProfileEnvInput): Record<string, string> {
  const profileId = profileIdSchema.parse(input.profileId);
  const out: Record<string, string> = {};

  // 1. Copy base OS environment (defined strings only).
  for (const [k, v] of Object.entries(input.baseEnv)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }

  // 2. Apply workspace `.env` BEFORE protected profile overrides (never allow repo `.env` to hijack
  //    profile isolation env vars; CVE-2026-13745 mitigation).
  if (input.workspaceDotEnv) {
    for (const [k, v] of Object.entries(input.workspaceDotEnv)) {
      if (typeof v !== 'string') continue;
      if (PROTECTED_PROFILE_ENV_KEYS.has(k.toUpperCase())) {
        continue;
      }
      out[k] = v;
    }
  }

  // 3. Enforce R7: scrub ambient provider API keys on OfficialBinaryRoute.
  if (input.route === 'OfficialBinaryRoute') {
    scrubOfficialKeysInPlace(out);
  }

  // 4. `default` profile inherits real OS home/config directories with zero re-login.
  if (profileId === DEFAULT_PROFILE_ID) {
    return out;
  }

  // 5. Secondary profiles: inject official, documented per-CLI config-dir overrides AFTER `.env`.
  const runtime = input.runtime ?? 'host';
  const joinPath = runtime === 'wsl' ? posix.join : join;
  const cliHomeRoot =
    runtime === 'wsl'
      ? resolveWslCliHomeDir(profileId, input.wslHomeDir)
      : (() => {
          const raw = input.profileCliHomeDir?.trim();
          if (!raw) {
            throw new Error(
              `profileCliHomeDir is required for non-default host profile "${profileId}"`,
            );
          }
          return resolve(raw);
        })();

  const family = normalizeHarnessFamily(input.harnessId);
  const dirsToEnsure: string[] = [];

  if (family === 'claude') {
    const dir = joinPath(cliHomeRoot, 'claude');
    out.CLAUDE_CONFIG_DIR = dir;
    dirsToEnsure.push(dir);
  } else if (family === 'codex') {
    const dir = joinPath(cliHomeRoot, 'codex');
    out.CODEX_HOME = dir;
    dirsToEnsure.push(dir);
  } else if (family === 'gemini') {
    const dir = joinPath(cliHomeRoot, 'gemini');
    out.GEMINI_CLI_HOME = dir;
    dirsToEnsure.push(dir);
  } else if (family === 'pi') {
    const agentDir = joinPath(cliHomeRoot, 'pi', 'agent');
    const sessionsDir = joinPath(cliHomeRoot, 'pi', 'sessions');
    out.PI_CODING_AGENT_DIR = agentDir;
    out.PI_CODING_AGENT_SESSION_DIR = sessionsDir;
    dirsToEnsure.push(agentDir, sessionsDir);
  } else if (family === 'opencode') {
    const xdgConfig = joinPath(cliHomeRoot, 'xdg-config');
    const xdgData = joinPath(cliHomeRoot, 'xdg-data');
    out.XDG_CONFIG_HOME = xdgConfig;
    out.XDG_DATA_HOME = xdgData;
    dirsToEnsure.push(xdgConfig, xdgData);
  } else {
    // Other CLIs (`cursor`, `kimi`, `qwen`, `goose`, `hermes`, custom): scope XDG + APPDATA.
    const xdgConfig = joinPath(cliHomeRoot, 'xdg-config');
    const xdgData = joinPath(cliHomeRoot, 'xdg-data');
    const appData = joinPath(cliHomeRoot, 'appdata');
    out.XDG_CONFIG_HOME = xdgConfig;
    out.XDG_DATA_HOME = xdgData;
    out.APPDATA = appData;
    dirsToEnsure.push(xdgConfig, xdgData, appData);
  }

  // Explicitly preserve essential system & git/ssh env vars from baseEnv.
  for (const key of PRESERVED_SYSTEM_KEYS) {
    const baseVal = input.baseEnv[key];
    if (typeof baseVal === 'string') {
      out[key] = baseVal;
    }
  }

  if (runtime === 'wsl') {
    // Forward only the overrides set above (they are Linux paths under `cliHomeRoot`); never the
    // Windows-side `APPDATA` / `XDG_*` values inherited from `baseEnv`.
    const overridden = Object.keys(out).filter(
      (k) => PROTECTED_PROFILE_ENV_KEYS.has(k) && out[k]?.startsWith(`${cliHomeRoot}/`),
    );
    forwardToWsl(out, overridden);
  }

  if (runtime === 'host' && input.ensureDirs) {
    for (const dir of dirsToEnsure) {
      mkdirSync(dir, { recursive: true });
    }
  }

  return out;
}
