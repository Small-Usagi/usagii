import { homedir } from 'node:os';
import { delimiter, resolve } from 'node:path';

/** Runs a package manager and returns what it printed, or `null` when it is missing, fails or hangs. */
export type RunTool = (tool: string, args: readonly string[]) => Promise<string | null>;

const CHECK_TIMEOUT_MS = 4000;

const runTool: RunTool = async (tool, args) => {
  const path = Bun.which(tool);
  if (!path) return null;
  try {
    // From the home folder: pnpm refuses to answer in a project that is set up for another package manager.
    const child = Bun.spawn([path, ...args], {
      cwd: homedir(),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: CHECK_TIMEOUT_MS,
      windowsHide: true,
    });
    const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? output.trim() : null;
  } catch {
    return null;
  }
};

const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);

/** pnpm asks for this flag since 10.4; older ones reject it. */
const pnpmNeedsApproval = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 10 || (major === 10 && minor >= 4);
};

/**
 * @primitive packageInstallCommand
 * @invariants
 * - Bun first, then pnpm, then npm. Bun and pnpm count only when the folder they put programs in is on `PATH`;
 *   otherwise the install would work but neither the terminal nor the harness check would find the program.
 * - The named packages (and only those) may run their setup scripts. All three block them by default now, which
 *   leaves for example Claude Code installed but unable to start.
 * - Flags with `@` and `,` are quoted, so PowerShell, cmd and bash all pass them on unchanged.
 * @consumers `providers.installCommand`
 */
export async function packageInstallCommand(
  packages: readonly string[],
  run: RunTool = runTool,
  path: string = process.env.PATH ?? '',
): Promise<string | null> {
  const names = packages.join(' ');
  const onPath = (dir: string | null): boolean =>
    Boolean(dir) && path.split(delimiter).some((entry) => entry && samePath(entry, dir ?? ''));

  if (onPath(await run('bun', ['pm', 'bin', '-g']))) return `bun add -g --trust ${names}`;
  const [pnpmBin, pnpmVersion] = await Promise.all([
    run('pnpm', ['bin', '-g']),
    run('pnpm', ['--version']),
  ]);
  if (onPath(pnpmBin)) {
    const allow = pnpmNeedsApproval(pnpmVersion ?? '')
      ? packages.map((name) => `"--allow-build=${name}" `).join('')
      : '';
    return `pnpm add -g ${allow}${names}`;
  }
  if ((await run('npm', ['--version'])) === null) return null;
  return `npm install -g "--allow-scripts=${packages.join(',')}" ${names}`;
}
