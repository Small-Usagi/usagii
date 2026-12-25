import { existsSync } from 'node:fs';
import { join } from 'node:path';

const TIMEOUT_MS = 8000;
const SIGN_IN_TIMEOUT_MS = 15 * 60_000;

/** One answer of GitHub's program. `code` 4 means nobody is signed in. */
export interface GhAnswer {
  readonly ok: boolean;
  readonly code: number;
  readonly out: string;
}
/** Runs `gh`; `null` when it is not installed. */
export type GhRunner = (
  args: readonly string[],
  options?: { readonly timeoutMs?: number },
) => Promise<GhAnswer | null>;

function findGh(): string | null {
  const found = Bun.which('gh', { PATH: process.env.PATH ?? '' });
  if (found) return found;
  // Installed while Usagii was open: the search path of this process is older than the program.
  const usual = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI', 'gh.exe');
  return process.platform === 'win32' && existsSync(usual) ? usual : null;
}

function ghEnv(): Record<string, string | undefined> {
  // A token in the environment would hide who is signed in.
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper === 'GH_TOKEN' || upper === 'GITHUB_TOKEN') continue;
    env[key] = value;
  }
  return { ...env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' };
}

export const runGh: GhRunner = async (args, { timeoutMs = TIMEOUT_MS } = {}) => {
  const program = findGh();
  if (!program) return null;
  const child = Bun.spawn([program, ...args], {
    env: ghEnv(),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    windowsHide: true,
    timeout: timeoutMs,
  });
  const out = await new Response(child.stdout).text();
  const code = await child.exited;
  return { ok: code === 0, code, out };
};

/** Accounts the GitHub CLI is signed in to on github.com, the one in use first. */
export async function githubLogins(): Promise<{ installed: boolean; logins: string[] }> {
  const answer = await runGh(['auth', 'status', '--hostname', 'github.com', '--json', 'hosts']);
  if (!answer) return { installed: false, logins: [] };
  try {
    const { hosts } = JSON.parse(answer.out) as {
      hosts?: Record<string, { state?: string; active?: boolean; login?: string }[]>;
    };
    const accounts = (hosts?.['github.com'] ?? []).filter((a) => a.state === 'success' && a.login);
    accounts.sort((a, b) => Number(b.active ?? false) - Number(a.active ?? false));
    return { installed: true, logins: accounts.map((a) => a.login as string) };
  } catch {
    return { installed: true, logins: [] };
  }
}

/** The CLI's own token, read each time it is needed and never stored. */
export async function githubToken(login: string): Promise<string | null> {
  const answer = await runGh(['auth', 'token', '--hostname', 'github.com', '--user', login]);
  return answer?.ok ? answer.out.trim() || null : null;
}

/** A sign-in in progress. `finished` answers whether it worked. */
export interface GhSignIn {
  readonly finished: Promise<boolean>;
  stop(): void;
}
/** Starts `gh`'s browser sign-in; `null` when it is not installed. */
export type GhSignInStarter = (onCode: (code: string) => void) => GhSignIn | null;

/**
 * `gh` shows a one-time code, waits for the user to type it on github.com and keeps the login itself, in the
 * system's own store. Usagii only passes the code on.
 */
export const startGhSignIn: GhSignInStarter = (onCode) => {
  const program = findGh();
  if (!program) return null;
  const args = ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https'];
  const child = Bun.spawn([program, ...args, '--skip-ssh-key', '--web'], {
    env: ghEnv(),
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    windowsHide: true,
    timeout: SIGN_IN_TIMEOUT_MS,
  });
  const read = async (): Promise<void> => {
    let text = '';
    let told = false;
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr) {
      if (told) continue;
      text += decoder.decode(chunk, { stream: true });
      const code = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/.exec(text)?.[0];
      if (!code) continue;
      told = true;
      onCode(code);
    }
  };
  return {
    finished: read()
      .then(() => child.exited)
      .then((code) => code === 0),
    stop: () => child.kill(),
  };
};
