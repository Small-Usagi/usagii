import { readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  type HarnessBlockerCode,
  type HarnessManifest,
} from '@usagii/shared';
import { resolveWindowsCliShim } from '../process/env-sanitizer';
import { windowsCmdExe } from '../process/windows-cmd';
import { harnessEnv } from '../profiles/harness-accounts';
import { type AcpAnswer, acpHandshake } from './handshake';
import { compareSemver, type HarnessRegistry } from './registry';
import { buildSafeChildEnv, terminateProcessTree } from './transport/process-tree';

const SEMVER_RE = /\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?/;
const VERSION_TIMEOUT_MS = 3_000;
/** An adapter starts its own copy of the CLI to answer, which takes longer the first time. */
const ADAPTER_AUTH_TIMEOUT_MS = 10_000;

export type HarnessAuthProbeState = 'authenticated' | 'auth_required' | 'unknown';

export interface ProbeOutcome {
  readonly harnessId: string;
  readonly state: 'available' | 'unavailable';
  readonly blocker: HarnessBlockerCode | null;
  readonly verifiedVersion: string | null;
  readonly binaryPath: string | null;
}

export interface ProbeHarnessesOptions {
  readonly resolveBinary?: (candidate: string, harnessId: string) => string | null;
  readonly runVersion?: (binaryPath: string) => Promise<string | null>;
  /**
   * Reads the version of a manifest with `versionProbe: 'acpInitialize'`. Defaults to `runVersion`
   * when that is injected, else to an ACP `initialize` handshake with the manifest's arguments.
   */
  readonly runAcpVersion?: (
    binaryPath: string,
    args: readonly string[],
    defaultEnv?: Readonly<Record<string, string>>,
  ) => Promise<string | null>;
  /** Whether the program answers an ACP `initialize` when started with these arguments. */
  readonly checkAcp?: (
    binaryPath: string,
    args: readonly string[],
    isCertifiable: boolean,
    defaultEnv?: Readonly<Record<string, string>>,
  ) => Promise<boolean>;
  readonly checkAuth?: (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState>;
  readonly todayIso?: () => string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
}

/** Extracts the first semantic version token from CLI `--version` output. */
export function extractSemver(raw: string): string | null {
  const match = SEMVER_RE.exec(raw);
  return match ? match[0] : null;
}

function defaultResolveBinary(
  candidate: string,
  harnessId: string,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return (
    resolveWindowsCliShim(candidate, { harnessId, baseEnv, userHome: homedir() })?.binaryPath ??
    null
  );
}

export interface CliCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one non-interactive CLI command with stdin closed; null when it fails to start or times out. */
export async function runCliCommand(
  binaryPath: string,
  cliArgs: readonly string[],
  safeEnv: Readonly<Record<string, string>>,
  timeoutMs: number = VERSION_TIMEOUT_MS,
  cwd?: string,
): Promise<CliCommandResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
    const cmd = isCmdShim ? windowsCmdExe() : binaryPath;
    const args = isCmdShim ? ['/d', '/c', binaryPath, ...cliArgs] : [...cliArgs];
    const proc = Bun.spawn([cmd, ...args], {
      env: safeEnv as Record<string, string>,
      ...(cwd ? { cwd } : {}),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    let timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      // Kill the whole tree: a cmd shim or launcher leaves the real CLI running if only it dies.
      void terminateProcessTree(proc.pid).finally(() => {
        try {
          proc.kill();
        } catch {
          // Process already exited.
        }
      });
    }, timeoutMs);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) return null;
    return { exitCode, stdout, stderr };
  } catch {
    return null;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function createDefaultRunVersion(
  baseEnv: Readonly<Record<string, string | undefined>>,
): (binaryPath: string) => Promise<string | null> {
  const safeEnv = buildSafeChildEnv(baseEnv, []);
  return async (binaryPath: string) => {
    const result = await runCliCommand(binaryPath, ['--version'], safeEnv);
    if (result?.exitCode !== 0) {
      return null;
    }
    return `${result.stdout}\n${result.stderr}`.trim();
  };
}

/**
 * The non-interactive login status command for an adapter-backed harness. Uses the separate
 * vendor CLI when one resolves; otherwise the adapter's own passthrough to its bundled CLI:
 * `claude-agent-acp --cli auth status --json` (a bare `auth status` would start ACP; verified:
 * 0.117.1) and `codex-acp cli login status` (verified: 2.14.0).
 */
export function vendorAuthStatusCommand(
  harnessId: 'claude-code' | 'codex',
  adapterPath: string,
  vendorCliPath: string | null,
): { readonly binaryPath: string; readonly args: readonly string[] } {
  if (harnessId === 'claude-code') {
    return vendorCliPath
      ? { binaryPath: vendorCliPath, args: ['auth', 'status', '--json'] }
      : { binaryPath: adapterPath, args: ['--cli', 'auth', 'status', '--json'] };
  }
  return vendorCliPath
    ? { binaryPath: vendorCliPath, args: ['login', 'status'] }
    : { binaryPath: adapterPath, args: ['cli', 'login', 'status'] };
}

type Handshake = (
  path: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<AcpAnswer | null>;

/** Whether a program answered, by file and arguments: a check starts the program, so one per file is enough. */
const answered = new Map<string, boolean>();
let answersFile: string | undefined;

/** Remembers the answers in `file`, so the next engine start doesn't start every program again. */
export function rememberAcpAnswers(file: string): void {
  answersFile = file;
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    for (const [key, answer] of Object.entries(saved ?? {})) answered.set(key, answer === true);
  } catch {
    // Nothing saved yet.
  }
}

/** `keepFailure`: don't try this file again after it stayed silent, because waiting for it slows every start. */
async function answersAcp(
  binaryPath: string,
  args: readonly string[],
  handshake: Handshake,
  keepFailure: boolean,
): Promise<boolean> {
  const file = await stat(binaryPath).catch(() => null);
  const key = JSON.stringify([binaryPath, file?.mtimeMs, file?.size, args]);
  const known = answered.get(key);
  if (known === true || (known === false && keepFailure)) return known;
  const answer = (await handshake(binaryPath, args, keepFailure ? 5_000 : undefined)) !== null;
  if (!answer && !keepFailure) return false;
  // A new build of the same program replaces what was known about the old one.
  const program = `${JSON.stringify([binaryPath]).slice(0, -1)},`;
  for (const old of answered.keys()) if (old.startsWith(program)) answered.delete(old);
  answered.set(key, answer);
  if (answersFile) {
    try {
      writeFileSync(answersFile, JSON.stringify(Object.fromEntries(answered)));
    } catch {
      // Only costs time: the next start checks again.
    }
  }
  return answer;
}

function createDefaultCheckAuth(
  baseEnv: Readonly<Record<string, string | undefined>>,
): (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState> {
  return createCheckAuth({
    run: (harnessId, binaryPath, args, timeoutMs) =>
      runCliCommand(binaryPath, args, harnessEnv(baseEnv, harnessId), timeoutMs),
    findCli: (harnessId, name) => {
      for (const candidate of [`${name}.cmd`, `${name}.exe`, name]) {
        const hit = defaultResolveBinary(candidate, harnessId, baseEnv);
        if (hit) return hit;
      }
      return null;
    },
  });
}

/**
 * Checks login state strictly via official non-interactive vendor CLI status subcommands.
 * Never reads or parses credential/token files; returns `'unknown'` when uncertain.
 */
export function createCheckAuth(where: {
  readonly run: (
    harnessId: string,
    binaryPath: string,
    args: readonly string[],
    timeoutMs?: number,
  ) => Promise<CliCommandResult | null>;
  /** Finds the vendor's own CLI, by its name without an extension. */
  readonly findCli: (harnessId: string, name: string) => string | null;
}): (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState> {
  const check = async (
    harnessId: string,
    binaryPath: string,
    vendorCli: string | null,
  ): Promise<HarnessAuthProbeState> => {
    if (harnessId === 'claude-code') {
      // `claude-agent-acp` is the ACP stdio adapter; auth status lives on the `claude` CLI.
      const cmd = vendorAuthStatusCommand(harnessId, binaryPath, vendorCli);
      const res = await where.run(
        harnessId,
        cmd.binaryPath,
        cmd.args,
        vendorCli ? VERSION_TIMEOUT_MS : ADAPTER_AUTH_TIMEOUT_MS,
      );
      if (!res) return 'unknown';
      const combined = `${res.stdout}\n${res.stderr}`.trim();
      try {
        const parsed = JSON.parse(res.stdout) as { loggedIn?: unknown };
        if (parsed.loggedIn === true) return 'authenticated';
        if (parsed.loggedIn === false) return 'auth_required';
      } catch {
        if (/not logged in|logged out|please run.*login/i.test(combined)) {
          return 'auth_required';
        }
      }
      return 'unknown';
    }
    if (harnessId === 'codex') {
      const cmd = vendorAuthStatusCommand(harnessId, binaryPath, vendorCli);
      const res = await where.run(
        harnessId,
        cmd.binaryPath,
        cmd.args,
        vendorCli ? VERSION_TIMEOUT_MS : ADAPTER_AUTH_TIMEOUT_MS,
      );
      if (!res) return 'unknown';
      if (res.exitCode === 0) return 'authenticated';
      if (/not logged in|logged out|run\s+codex\s+login/i.test(`${res.stdout}\n${res.stderr}`)) {
        return 'auth_required';
      }
      return 'unknown';
    }
    if (harnessId === 'opencode') {
      // Without `--standalone`, OpenCode 2 starts its background service, which resumes every session that looks
      // interrupted, including ones another OpenCode server is still running.
      // OpenCode 1 has neither. The private server takes seconds.
      let res = await where.run(
        harnessId,
        binaryPath,
        ['auth', 'list', '--standalone'],
        ADAPTER_AUTH_TIMEOUT_MS,
      );
      if (res && res.exitCode !== 0 && /unknown arg/i.test(`${res.stdout}\n${res.stderr}`)) {
        res = await where.run(harnessId, binaryPath, ['auth', 'list']);
      }
      if (res?.exitCode !== 0) return 'unknown';
      const output = res.stdout.trim();
      if (
        output.length === 0 ||
        /\b0 credentials|no credentials|no authenticated integrations/i.test(output)
      ) {
        return 'auth_required';
      }
      return 'authenticated';
    }
    if (harnessId === 'kiro-cli') {
      const res = await where.run(
        harnessId,
        binaryPath,
        ['whoami', '--format', 'json'],
        ADAPTER_AUTH_TIMEOUT_MS,
      );
      if (!res) return 'unknown';
      // Signed out: `{"account":null}` with exit code 1 (pingdotgg/t3code).
      if (/"account"\s*:\s*null|not logged in/i.test(`${res.stdout}\n${res.stderr}`)) {
        return 'auth_required';
      }
      return res.exitCode === 0 ? 'authenticated' : 'unknown';
    }
    return 'unknown';
  };
  return async (harnessId, binaryPath) => {
    const vendorCli =
      harnessId === 'claude-code'
        ? where.findCli(harnessId, 'claude')
        : harnessId === 'codex'
          ? where.findCli(harnessId, 'codex')
          : null;
    const state = await check(harnessId, binaryPath, vendorCli);
    // A broken vendor CLI says nothing; the adapter brings its own and reads the same sign-in.
    return state === 'unknown' && vendorCli ? check(harnessId, binaryPath, null) : state;
  };
}

/**
 * @primitive probeInstalledHarnesses
 * @consumers Engine startup and ProviderRegistryService
 * @invariants Unknown login cannot certify an official launch. Explicit sign-out blocks both routes.
 * Probes installed official CLI binaries (`--version` plus official non-interactive CLI
 * auth status subcommands; never reads or harvests credential files) and promotes matching
 * harnesses in `registry` when they satisfy `minimumVersion`.
 */
export async function probeInstalledHarnesses(
  registry: HarnessRegistry,
  options: ProbeHarnessesOptions = {},
): Promise<ProbeOutcome[]> {
  const baseEnv = options.baseEnv ?? process.env;
  const handshakeFor =
    (manifest: HarnessManifest): Handshake =>
    (path, args, timeoutMs) =>
      acpHandshake(
        path,
        args,
        { ...manifest.defaultEnv, ...harnessEnv(baseEnv, manifest.harnessId) },
        timeoutMs,
      );
  const resolveBinary =
    options.resolveBinary ?? ((candidate, id) => defaultResolveBinary(candidate, id, baseEnv));
  const runVersion = options.runVersion ?? createDefaultRunVersion(baseEnv);
  const checkAuth =
    options.checkAuth ??
    (options.runVersion ? async () => 'unknown' : createDefaultCheckAuth(baseEnv));
  const today = (options.todayIso ?? (() => new Date().toISOString().slice(0, 10)))();

  const manifests = registry.list();
  return Promise.all(
    manifests.map(async (manifest): Promise<ProbeOutcome> => {
      const handshake = handshakeFor(manifest);
      const runAcpVersion =
        options.runAcpVersion ??
        options.runVersion ??
        (async (path: string, args: readonly string[]) =>
          (await handshake(path, args))?.version ?? null);
      // Tests that supply their own versions have no real program to start.
      const checkAcp =
        options.checkAcp ??
        (options.runVersion
          ? async () => true
          : (path: string, args: readonly string[], isCertifiable: boolean) =>
              answersAcp(path, args, handshake, !isCertifiable));
      let resolvedPath = registry.installedCopy(manifest.harnessId)?.binaryPath ?? null;
      for (const candidate of resolvedPath ? [] : manifest.executableCandidates.win32) {
        const hit = resolveBinary(candidate, manifest.harnessId);
        if (hit) {
          resolvedPath = hit;
          break;
        }
      }

      if (!resolvedPath) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'binary_not_found',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'binary_not_found',
          verifiedVersion: null,
          binaryPath: null,
        };
      }

      const rawVersion =
        manifest.versionProbe === 'acpInitialize'
          ? await runAcpVersion(resolvedPath, manifest.acpArgs, manifest.defaultEnv)
          : await runVersion(resolvedPath);
      const parsedVersion = rawVersion ? extractSemver(rawVersion) : null;
      const isCertifiable =
        ACP_CERTIFIABLE_HARNESS_IDS.has(manifest.harnessId) ||
        manifest.harnessId.startsWith('custom:');

      // A program that merely has the right name is not a harness: it must speak ACP.
      if (
        (parsedVersion || !isCertifiable) &&
        manifest.versionProbe !== 'acpInitialize' &&
        !manifest.harnessId.startsWith('custom:') &&
        !(await checkAcp(resolvedPath, manifest.acpArgs, isCertifiable, manifest.defaultEnv))
      ) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          binaryPath: null,
        };
      }

      if (!parsedVersion && isCertifiable) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          binaryPath: resolvedPath,
        };
      }

      if (
        parsedVersion &&
        manifest.minimumVersion !== null &&
        compareSemver(parsedVersion, manifest.minimumVersion) < 0
      ) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'version_unsupported',
          verifiedVersion: parsedVersion,
          capabilityTestDate: today,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'version_unsupported',
          verifiedVersion: parsedVersion,
          binaryPath: resolvedPath,
        };
      }

      const authState = await checkAuth(manifest.harnessId, resolvedPath);
      // An adapter for a vendor-owned login is certified only on a confirmed vendor CLI login.
      if (
        authState === 'auth_required' ||
        (manifest.requiresVendorLogin === true && authState !== 'authenticated')
      ) {
        registry.setCertification(
          manifest.harnessId,
          {
            state: 'unavailable',
            blocker: 'auth_required',
            verifiedVersion: parsedVersion,
            capabilityTestDate: parsedVersion ? today : null,
          },
          resolvedPath,
          // Only an inconclusive vendor check permits an independently authenticated endpoint.
          authState === 'unknown' && isCertifiable && !!manifest.customEndpoint,
        );
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'auth_required',
          verifiedVersion: parsedVersion,
          binaryPath: resolvedPath,
        };
      }

      if (!isCertifiable) {
        registry.setCertification(
          manifest.harnessId,
          {
            state: 'unavailable',
            blocker: 'route_undocumented',
            verifiedVersion: parsedVersion,
            capabilityTestDate: parsedVersion ? today : null,
          },
          resolvedPath,
        );
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'route_undocumented',
          verifiedVersion: parsedVersion,
          binaryPath: resolvedPath,
        };
      }

      if (!parsedVersion) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          binaryPath: resolvedPath,
        };
      }

      registry.setCertification(
        manifest.harnessId,
        {
          state: 'available',
          blocker: null,
          verifiedVersion: parsedVersion,
          capabilityTestDate: today,
        },
        resolvedPath,
      );
      return {
        harnessId: manifest.harnessId,
        state: 'available',
        blocker: null,
        verifiedVersion: parsedVersion,
        binaryPath: resolvedPath,
      };
    }),
  );
}
