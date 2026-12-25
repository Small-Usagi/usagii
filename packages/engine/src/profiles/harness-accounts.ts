import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { BUILTIN_HARNESS_MANIFESTS, DEFAULT_PROFILE_ID } from '@usagii/shared';
import { buildSafeChildEnv } from '../acp/transport/process-tree';

type Env = Record<string, string>;
type BaseEnv = Readonly<Record<string, string | undefined>>;

interface AccountPlace {
  /** The harness's own folder in the profile. */
  readonly dir: string;
  /** The user's real home folder. */
  readonly home: string;
  readonly profileId: string;
}

/** A home folder of its own. Git keeps the user's name, and `HOME` keeps their SSH keys where that is known to be safe. */
function privateHome({ dir, home }: AccountPlace, keepHome = false): Env {
  const own = join(dir, 'home');
  const gitConfig = join(home, '.gitconfig');
  return {
    USERPROFILE: own,
    HOME: keepHome ? home : own,
    APPDATA: join(own, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(own, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(own, '.config'),
    XDG_DATA_HOME: join(own, '.local', 'share'),
    XDG_STATE_HOME: join(own, '.local', 'state'),
    ...(existsSync(gitConfig) ? { GIT_CONFIG_GLOBAL: gitConfig } : {}),
  };
}

/** Stable per profile, and away from OpenCode's own port, which the Default profile uses. */
function servicePort(profileId: string): number {
  return 29_000 + (Bun.hash.crc32(profileId) % 1_000);
}

/**
 * How a harness is given a sign-in of its own. "Signed out here" means it was started in an empty folder on Windows and
 * asked for a sign-in. The others get a private home as well, because a folder setting alone can miss the place that
 * holds the sign-in: CodeBuddy opened a session with the Default profile's account until its home was private too.
 */
const ACCOUNT_ENV: Readonly<Record<string, (place: AccountPlace) => Env>> = {
  // Signed out here.
  'claude-code': ({ dir }) => ({ CLAUDE_CONFIG_DIR: dir }),
  opencode: ({ dir }) => ({
    XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_DATA_HOME: join(dir, 'data'),
    XDG_STATE_HOME: join(dir, 'state'),
  }),
  pi: ({ dir }) => ({ PI_CODING_AGENT_DIR: dir }),
  antigravity: (place) => ({
    ...privateHome(place, true),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
  }),
  'codebuddy-code': (place) => ({
    ...privateHome(place, true),
    CODEBUDDY_CONFIG_DIR: join(place.dir, 'config'),
  }),
  // Codex keeps its sign-in in this folder, or in the keychain under a name made from this folder.
  codex: ({ dir }) => ({ CODEX_HOME: dir }),
  // From their documentation or program files.
  'gemini-cli': (place) => ({
    ...privateHome(place),
    GEMINI_CLI_HOME: join(place.dir, 'gemini'),
    GEMINI_FORCE_FILE_STORAGE: 'true',
  }),
  'grok-build': (place) => ({ ...privateHome(place), GROK_HOME: join(place.dir, 'grok') }),
  'kimi-code': (place) => ({ ...privateHome(place), KIMI_CODE_HOME: join(place.dir, 'kimi') }),
  junie: (place) => ({ ...privateHome(place), JUNIE_HOME: join(place.dir, 'junie') }),
  hermes: (place) => ({ ...privateHome(place), HERMES_HOME: join(place.dir, 'hermes') }),
  'oh-my-pi': (place) => ({ ...privateHome(place), PI_CODING_AGENT_DIR: join(place.dir, 'omp') }),
  cline: (place) => ({
    ...privateHome(place),
    CLINE_DIR: join(place.dir, 'cline'),
    CLINE_DATA_DIR: join(place.dir, 'cline', 'data'),
  }),
  'deepseek-harness': (place) => ({ ...privateHome(place), DSH_HOME: join(place.dir, 'dsh') }),
  goose: (place) => ({
    ...privateHome(place),
    GOOSE_PATH_ROOT: join(place.dir, 'goose'),
    GOOSE_DISABLE_KEYRING: '1',
  }),
  'factory-droid': (place) => ({
    ...privateHome(place),
    FACTORY_HOME_OVERRIDE: join(place.dir, 'factory'),
    FACTORY_DISABLE_KEYRING: '1',
  }),
  'cursor-agent': (place) => ({ ...privateHome(place), AGENT_CLI_CREDENTIAL_STORE: 'file' }),
  qoder: (place) => ({ ...privateHome(place), QODER_CONFIG_DIR: join(place.dir, 'qoder') }),
  'mimo-code': (place) => ({ ...privateHome(place), MIMOCODE_HOME: join(place.dir, 'mimo') }),
  'mistral-vibe': (place) => ({ ...privateHome(place), VIBE_HOME: join(place.dir, 'vibe') }),
  'copilot-cli': (place) => ({
    ...privateHome(place),
    COPILOT_HOME: join(place.dir, 'copilot'),
    // Without its own sign-in Copilot uses the GitHub CLI's.
    GH_CONFIG_DIR: join(place.dir, 'gh'),
  }),
};

/** Programs the user signs in with that aren't the one Usagii starts. */
const SIGN_IN_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  'claude-code': ['claude'],
  codex: ['codex'],
  pi: ['pi'],
  'mistral-vibe': ['vibe'],
  amp: ['amp'],
};

interface OpenAccounts {
  readonly profileId: string;
  readonly dir: string;
  readonly home: string;
  readonly ghConfig: string;
}

let open: OpenAccounts | undefined;

function accountPlace(accounts: OpenAccounts, harnessId: string): AccountPlace {
  // `custom:name` can't be a folder name on Windows.
  return { ...accounts, dir: join(accounts.dir, harnessId.replace(/[^a-z0-9-]/gi, '_')) };
}

function accountEnv(accounts: OpenAccounts, harnessId: string): Env {
  const place = accountPlace(accounts, harnessId);
  const own = Object.hasOwn(ACCOUNT_ENV, harnessId) ? ACCOUNT_ENV[harnessId] : undefined;
  // GitHub CLI logins belong to the Windows user, like Git and SSH.
  return { GH_CONFIG_DIR: accounts.ghConfig, ...(own ?? privateHome)(place) };
}

/** Two profiles would otherwise ask for the same port, and the second OpenCode would not start. */
function setServicePort(configDir: string, profileId: string): void {
  const file = join(configDir, 'opencode', 'service.json');
  let saved: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return;
    }
    if (saved.port !== undefined) return;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...saved, port: servicePort(profileId) }));
}

function setVariables(env: Env, vars: Env): void {
  const names = new Set(Object.keys(vars).map((name) => name.toUpperCase()));
  // Windows has one variable for both spellings.
  for (const key of Object.keys(env)) if (names.has(key.toUpperCase())) delete env[key];
  Object.assign(env, vars);
}

const isWindowsPath = (value: string) => /^(?:[A-Za-z]:|\\\\)/.test(value) || value.startsWith('/');

/**
 * Makes `env` use the open profile's sign-in for one harness; does nothing in the Default profile. Call it last, so a
 * project's own variables can't point the harness at another account.
 */
export function addHarnessAccount(env: Env, harnessId: string): void {
  if (!open) return;
  const vars = accountEnv(open, harnessId);
  const { dir } = accountPlace(open, harnessId);
  for (const value of [dir, ...Object.values(vars)]) {
    if (isWindowsPath(value) && value.startsWith(dir)) mkdirSync(value, { recursive: true });
  }
  if (harnessId === 'opencode' && vars.XDG_CONFIG_HOME) {
    setServicePort(vars.XDG_CONFIG_HOME, open.profileId);
  }
  setVariables(env, vars);
}

/** The environment for asking a harness something outside a chat: no keys or tokens, and the open profile's sign-in. */
export function harnessEnv(baseEnv: BaseEnv, harnessId: string): Env {
  const env = buildSafeChildEnv(baseEnv, []);
  addHarnessAccount(env, harnessId);
  return env;
}

/** Linux programs don't use the profile's folders yet, so a harness there would run on the user's own WSL sign-in. */
export function requireSeparateAccount(isWsl: boolean): void {
  if (open && isWsl) {
    throw new Error(
      'Harnesses inside WSL have no separate sign-in per profile yet. Use the Default profile for this project.',
    );
  }
}

const cmdValue = (value: string) => value.replace(/[\r\n"]/g, '').replaceAll('%', '%%');
const shValue = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** A command file that sets the account and then runs the real program, which the rest of the PATH finds. */
function cmdFile(name: string, vars: Env, binDir: string): string {
  return [
    '@echo off',
    'setlocal',
    // Never a program that happens to lie in the project folder.
    'set "NoDefaultCurrentDirectoryInExePath=1"',
    `set "PATH=%PATH:${cmdValue(binDir)};=%"`,
    ...Object.entries(vars).map(([key, value]) => `set "${key}=${cmdValue(value)}"`),
    `${name} %*`,
    '',
  ].join('\r\n');
}

function shFile(name: string, vars: Env): string {
  return [
    '#!/bin/sh',
    'here=$(cd "$(dirname "$0")" && pwd)',
    'rest=',
    'IFS=:',
    'for part in $PATH; do [ "$part" = "$here" ] || rest="${rest:+$rest:}$part"; done',
    'unset IFS',
    'export PATH="$rest"',
    ...Object.entries(vars).map(([key, value]) => `export ${key}=${shValue(value)}`),
    `exec ${name} "$@"`,
    '',
  ].join('\n');
}

const commandDir = (accounts: OpenAccounts) => join(accounts.dir, '.bin');

function writeCommands(accounts: OpenAccounts): void {
  const binDir = commandDir(accounts);
  mkdirSync(binDir, { recursive: true });
  for (const { harnessId, executableCandidates } of BUILTIN_HARNESS_MANIFESTS) {
    const vars = accountEnv(accounts, harnessId);
    const names = new Set([
      ...executableCandidates.win32.map((file) => file.replace(/\.(?:cmd|exe|bat)$/i, '')),
      ...(SIGN_IN_COMMANDS[harnessId] ?? []),
    ]);
    // Cursor's second name is too common a word to take over in the user's terminal.
    names.delete('agent');
    for (const name of names) {
      writeFileSync(join(binDir, `${name}.cmd`), cmdFile(name, vars, binDir));
      writeFileSync(join(binDir, name), shFile(name, vars), { mode: 0o755 });
    }
    // The command files don't make folders themselves.
    addHarnessAccount({}, harnessId);
  }
}

/**
 * Puts the profile's command files first on the PATH of a terminal, so `claude auth login` typed there signs in this
 * profile and not Default. Does nothing in the Default profile.
 */
export function addHarnessCommands(env: Env): void {
  if (!open) return;
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  // Both `PATH` and `Path` can be there, and Windows may pick either.
  setVariables(env, { [key]: `${commandDir(open)}${delimiter}${env[key] ?? ''}` });
}

/**
 * @primitive HarnessAccounts
 * @invariants
 * - Every harness has one sign-in per profile. Default uses the folders the harnesses always use and changes nothing;
 *   any other profile gives each harness its own folder under `<profile>/accounts/<harness>`.
 * - One engine has one profile open, so this is chosen once at start, before any harness is started or checked.
 * - Everything that starts a harness goes through `addHarnessAccount` or `harnessEnv`: chats, sign-in and version
 *   checks, model lists, usage, headless prompts. Terminals get `addHarnessCommands` instead.
 * - Folders and settings only. Usagii never opens, copies or moves a sign-in.
 * - Git, SSH and GitHub CLI logins stay those of the Windows user. Copilot is the exception: it would sign itself in
 *   with the GitHub CLI's login.
 * @consumers `main.ts`, `AcpAdapter`, `probe.ts`, `HarnessModels`, `PlanAccessService`, `registerUsageFeature`,
 *   `runHeadlessPrompt`, `PtyTerminalManager`, `InlineShellRunner`, `packages/engine/test/harness-accounts.test.ts`
 */
export function useHarnessAccounts(
  profileId: string,
  profileDir: string,
  baseEnv: BaseEnv = process.env,
): void {
  if (profileId === DEFAULT_PROFILE_ID) {
    open = undefined;
    return;
  }
  const home = baseEnv.USERPROFILE ?? baseEnv.HOME ?? homedir();
  open = {
    profileId,
    dir: harnessAccountsDir(profileDir),
    home,
    ghConfig:
      baseEnv.GH_CONFIG_DIR ??
      (baseEnv.APPDATA || baseEnv.USERPROFILE || process.platform === 'win32'
        ? join(baseEnv.APPDATA ?? join(home, 'AppData', 'Roaming'), 'GitHub CLI')
        : join(baseEnv.XDG_CONFIG_HOME ?? join(home, '.config'), 'gh')),
  };
  writeCommands(open);
}

export function harnessAccountsDir(profileDir: string): string {
  return join(profileDir, 'accounts');
}

/** OpenCode leaves a program running that keeps the profile's folder in use. Call before deleting the profile. */
export async function stopAccountPrograms(profileDir: string): Promise<void> {
  const dir = join(harnessAccountsDir(profileDir), 'opencode');
  if (!existsSync(join(dir, 'state', 'opencode', 'service.json'))) return;
  const program = Bun.which('opencode', { PATH: process.env.PATH ?? '' });
  if (!program) return;
  const env = buildSafeChildEnv(process.env, []);
  setVariables(env, {
    XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_DATA_HOME: join(dir, 'data'),
    XDG_STATE_HOME: join(dir, 'state'),
  });
  const child = Bun.spawn([program, 'service', 'stop'], {
    env,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    windowsHide: true,
    timeout: 10_000,
  });
  await child.exited;
}
