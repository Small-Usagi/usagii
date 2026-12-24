const TIMEOUT_MS = 8000;

async function gh(args: readonly string[]): Promise<{ ok: boolean; out: string } | null> {
  const program = Bun.which('gh', { PATH: process.env.PATH ?? '' });
  if (!program) return null;
  // A token in the environment would hide who is signed in.
  const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...env } = process.env;
  const child = Bun.spawn([program, ...args], {
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    windowsHide: true,
    timeout: TIMEOUT_MS,
  });
  const out = await new Response(child.stdout).text();
  return { ok: (await child.exited) === 0, out };
}

/** Accounts the GitHub CLI is signed in to on github.com, the one in use first. */
export async function githubLogins(): Promise<{ installed: boolean; logins: string[] }> {
  const answer = await gh(['auth', 'status', '--hostname', 'github.com', '--json', 'hosts']);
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
  const answer = await gh(['auth', 'token', '--hostname', 'github.com', '--user', login]);
  return answer?.ok ? answer.out.trim() || null : null;
}
