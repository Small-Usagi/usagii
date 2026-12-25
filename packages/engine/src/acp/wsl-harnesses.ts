import type { HarnessSummary, ProviderApiStyle } from '@usagii/shared';
import { buildDistroArgv } from '../wsl/cli';
import { acpHandshake } from './handshake';
import {
  type CliCommandResult,
  createCheckAuth,
  type ProbeHarnessesOptions,
  probeInstalledHarnesses,
  runCliCommand,
} from './probe';
import { HarnessRegistry, type LaunchResolution } from './registry';
import { buildSafeChildEnv } from './transport/process-tree';

/** Starting a distro that was off takes longer than the command itself. */
const COMMAND_TIMEOUT_MS = 30_000;

/**
 * Prints the PATH of the user's own shell, then a line with name and path for every program found on it. Only that
 * shell knows where nvm, npm and vendor installers put things. Windows' folders under /mnt are skipped, because a
 * Windows copy of a harness is not one of this distro.
 */
export const WSL_LOOKUP_SCRIPT = [
  'shell=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)',
  '[ -x "$shell" ] || shell="$SHELL"; [ -x "$shell" ] || shell=/bin/sh',
  'paths=$("$shell" -lic \'printf "\\n=usagii=%s\\n" "$PATH"\' </dev/null 2>/dev/null | sed -n \'s/^=usagii=//p\' | tail -n 1)',
  '[ -n "$paths" ] || paths=$PATH',
  'printf \'%s\\n\' "$paths"',
  'set -f',
  'IFS=:',
  'for name in "$@"; do',
  '  case $name in',
  '    /*) [ -f "$name" ] && [ -x "$name" ] && printf \'%s\\t%s\\n\' "$name" "$name"; continue ;;',
  '  esac',
  '  for dir in $paths; do',
  '    case $dir in /mnt/[a-z]/*) continue ;; esac',
  '    if [ -f "$dir/$name" ] && [ -x "$dir/$name" ]; then',
  '      printf \'%s\\t%s\\n\' "$name" "$dir/$name"',
  '      break',
  '    fi',
  '  done',
  'done',
  'exit 0',
].join('\n');

/** What the check needs from a distro. Replaced in tests. */
export interface DistroCommands {
  readonly run: (distro: string, command: readonly string[]) => Promise<CliCommandResult | null>;
  /** The version a program reports over ACP; `null` when it doesn't speak ACP. */
  readonly handshake: (
    distro: string,
    command: readonly string[],
  ) => Promise<{ readonly version: string | null } | null>;
}

const distroArgs = (distro: string, command: readonly string[]): string[] => {
  const [flag = '-d', name = distro, ...rest] = buildDistroArgv(distro, command);
  return [flag, name, '--cd', '~', ...rest];
};

const realCommands: DistroCommands = {
  run: (distro, command) =>
    runCliCommand(
      'wsl.exe',
      distroArgs(distro, command),
      buildSafeChildEnv(process.env, []),
      COMMAND_TIMEOUT_MS,
    ),
  handshake: (distro, command) =>
    acpHandshake(
      'wsl.exe',
      distroArgs(distro, command),
      buildSafeChildEnv(process.env, []),
      COMMAND_TIMEOUT_MS,
    ),
};

interface CheckedDistro {
  readonly name: string;
  /** PATH of the user's shell there; a harness started without it doesn't find Node.js, for example. */
  readonly path: string;
  readonly registry: HarnessRegistry;
}

/** `env` sets the PATH, so no shell runs whose start-up output would mix with the harness's own. */
const withPath = (path: string, program: string, args: readonly string[]): string[] => [
  '/usr/bin/env',
  `PATH=${path}`,
  program,
  ...args,
];

/**
 * @primitive WslHarnesses
 * @invariants
 * - Only looks in distros that a project (or the chat being started) lives in; no other distro is ever started.
 * - A chat in a distro runs that distro's own copy, never the Windows one. The same check as on Windows decides
 *   whether it is usable: version, ACP answer and sign-in, in a `HarnessRegistry` of its own per distro.
 * - Nothing is installed or changed inside a distro.
 * @consumers `DurableChatService` (launch, `harness.list`), `ProviderRegistryService` (check again), engine startup
 */
export class WslHarnesses {
  /** Runs when a check finished, so the harnesses can be read again. */
  onChange: () => void = () => undefined;
  private readonly checks = new Map<string, Promise<CheckedDistro>>();
  private readonly checked = new Map<string, CheckedDistro>();
  /** Programs that answered over ACP. Asking starts them, so once is enough. */
  private readonly answered = new Set<string>();

  constructor(
    private readonly options: {
      /** The harnesses of this computer, including the user's own ones. */
      readonly registry: HarnessRegistry;
      readonly projects: () => Promise<readonly { readonly distro: string | null }[]>;
      readonly commands?: DistroCommands;
    },
  ) {}

  /** Checks the distros projects live in. Without `again`, only those not checked before. */
  async check(again = false): Promise<void> {
    const projects = await this.options.projects().catch(() => []);
    const distros = new Map<string, string>();
    for (const { distro } of projects) if (distro) distros.set(distro.toLowerCase(), distro);
    if (again) {
      for (const key of this.checks.keys()) {
        if (!distros.has(key)) {
          this.checks.delete(key);
          this.checked.delete(key);
        }
      }
    }
    // A distro that can't be checked is tried again later; nobody waits for the reason.
    await Promise.allSettled(
      [...distros]
        .filter(([key]) => again || !this.checks.has(key))
        .map(([, distro]) => this.start(distro)),
    );
  }

  /** What each checked distro has of this harness. */
  status(harnessId: string): NonNullable<HarnessSummary['wsl']> {
    return [...this.checked.values()].flatMap(({ name, registry }) => {
      const manifest = registry.getManifest(harnessId);
      if (!manifest) return [];
      return [
        {
          distro: name,
          availability: manifest.certification.state,
          ...(registry.isEndpointOnly(harnessId) ? { endpointOnly: true as const } : {}),
          blocker: manifest.certification.blocker,
          verifiedVersion: manifest.certification.verifiedVersion,
        },
      ];
    });
  }

  /** How to start the distro's own copy. Throws `AcpUnavailableError` when it can't be used there. */
  async launch(
    distro: string,
    harnessId: string,
    endpointStyle?: ProviderApiStyle,
  ): Promise<LaunchResolution> {
    const { path, registry } = await (this.checks.get(distro.toLowerCase()) ?? this.start(distro));
    const launch = registry.resolveLaunchable(harnessId, undefined, endpointStyle);
    const [binaryPath = '', ...args] = withPath(path, launch.binaryPath, launch.args);
    return { ...launch, binaryPath, args };
  }

  private start(distro: string): Promise<CheckedDistro> {
    const key = distro.toLowerCase();
    const check = this.look(distro);
    this.checks.set(key, check);
    check.then(
      (result) => {
        if (this.checks.get(key) !== check) return;
        this.checked.set(key, result);
        this.onChange();
      },
      () => {
        // Tried again the next time someone asks.
        if (this.checks.get(key) === check) this.checks.delete(key);
      },
    );
    return check;
  }

  private async look(distro: string): Promise<CheckedDistro> {
    const { registry: windows, commands = realCommands } = this.options;
    await windows.checked();
    const registry = new HarnessRegistry(
      windows.list().map((manifest) => ({
        ...manifest,
        executableCandidates: {
          win32: manifest.executableCandidates.wsl,
          wsl: manifest.executableCandidates.wsl,
        },
        // A copy Usagii installed on Windows may start ACP another way.
        ...(manifest.harnessId.startsWith('custom:')
          ? {}
          : { acpArgs: [...windows.builtInArgs(manifest.harnessId)] }),
      })),
    );
    const names = new Set(['claude', 'codex']);
    for (const { executableCandidates } of registry.list()) {
      for (const name of executableCandidates.win32) names.add(name);
    }
    const found = await commands.run(distro, ['sh', '-c', WSL_LOOKUP_SCRIPT, 'usagii', ...names]);
    const [path = '', ...lines] = found?.exitCode === 0 ? found.stdout.split('\n') : [];
    const programs = new Map(
      lines.map((line) => line.split('\t')).filter((line): line is [string, string] => !!line[1]),
    );
    const run = (program: string, args: readonly string[]) =>
      commands.run(distro, withPath(path, program, args));
    const handshake = (program: string, args: readonly string[]) =>
      commands.handshake(distro, withPath(path, program, args));
    const options: ProbeHarnessesOptions = {
      resolveBinary: (name) => programs.get(name) ?? null,
      runVersion: async (program) => {
        const result = await run(program, ['--version']);
        return result?.exitCode === 0 ? `${result.stdout}\n${result.stderr}`.trim() : null;
      },
      runAcpVersion: async (program) => (await handshake(program, []))?.version ?? null,
      checkAcp: async (program, args) => {
        const key = JSON.stringify([distro.toLowerCase(), program, args]);
        if (this.answered.has(key)) return true;
        const answer = (await handshake(program, args)) !== null;
        if (answer) this.answered.add(key);
        return answer;
      },
      checkAuth: createCheckAuth({
        run: (_harnessId, program, args) => run(program, args),
        findCli: (_harnessId, name) => programs.get(name) ?? null,
      }),
    };
    await probeInstalledHarnesses(registry, options);
    return { name: distro, path, registry };
  }
}
