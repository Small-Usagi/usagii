import { homedir } from 'node:os';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  type HarnessBlockerCode,
  type HarnessManifest,
} from '@usagii/shared';
import { acpProgram } from '../bridges/launch';
import { resolveWindowsCliShim } from '../process/env-sanitizer';
import { hasUnsafeCmdArgs, windowsCmdExe } from '../process/windows-cmd';
import { harnessEnv } from '../profiles/harness-accounts';
import {
  type AuthCliRunner,
  checkCustomHarnessAuth,
  createCheckAuth,
  vendorAuthStatusCommand,
} from './auth-probes';
import {
  type AcpAnswer,
  acpHandshake,
  cachedAcpHandshake,
  rememberAcpAnswers,
  resolveProbedCapabilities,
} from './handshake';
import { compareSemver, type HarnessRegistry } from './registry';
import { buildSafeChildEnv, terminateProcessTree } from './transport/process-tree';

export { createCheckAuth, rememberAcpAnswers, vendorAuthStatusCommand };

const SEMVER_RE = /\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?/;
const VERSION_TIMEOUT_MS = 3_000;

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
    if (isCmdShim && hasUnsafeCmdArgs(cliArgs)) return null;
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

type Handshake = (
  path: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<AcpAnswer | null>;

function createDefaultRunCli(baseEnv: Readonly<Record<string, string | undefined>>): AuthCliRunner {
  return (harnessId, binaryPath, args, timeoutMs) =>
    runCliCommand(binaryPath, args, harnessEnv(baseEnv, harnessId), timeoutMs);
}

function createDefaultCheckAuth(
  baseEnv: Readonly<Record<string, string | undefined>>,
): (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState> {
  return createCheckAuth({
    run: createDefaultRunCli(baseEnv),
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
 * @primitive probeInstalledHarnesses
 * @consumers Engine startup and ProviderRegistryService
 * @invariants Unknown login cannot certify an official launch. Explicit sign-out blocks both routes.
 * Probes installed official CLI binaries and custom ACP binaries (`--version`, ACP `initialize`
 * handshake for certifiable/custom binaries, and non-interactive CLI auth status subcommands;
 * never reads or harvests credential files) and promotes matching harnesses in `registry`.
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
        ...acpProgram(manifest.harnessId, path, args),
        { ...manifest.defaultEnv, ...harnessEnv(baseEnv, manifest.harnessId) },
        timeoutMs,
      );
  const resolveBinary =
    options.resolveBinary ?? ((candidate, id) => defaultResolveBinary(candidate, id, baseEnv));
  const runVersion = options.runVersion ?? createDefaultRunVersion(baseEnv);
  const runCli = createDefaultRunCli(baseEnv);
  const checkAuth =
    options.checkAuth ??
    (options.runVersion ? async () => 'unknown' : createDefaultCheckAuth(baseEnv));
  const today = (options.todayIso ?? (() => new Date().toISOString().slice(0, 10)))();

  return Promise.all(
    registry.list().map(async (manifest): Promise<ProbeOutcome> => {
      const handshake = handshakeFor(manifest);
      let acpAnswer: AcpAnswer | null = null;
      const runAcpVersion =
        options.runAcpVersion ??
        options.runVersion ??
        (async (path: string, args: readonly string[]) => {
          acpAnswer = await handshake(path, args);
          return acpAnswer?.version ?? null;
        });
      // Tests that supply their own versions have no real program to start.
      const checkAcp =
        options.checkAcp ??
        (options.runVersion
          ? async () => true
          : async (path: string, args: readonly string[], isCertifiable: boolean) => {
              const res = await cachedAcpHandshake(path, args, handshake, !isCertifiable);
              acpAnswer = res.answer ?? acpAnswer;
              return res.ok;
            });
      let resolvedPath = registry.installedCopy(manifest.harnessId)?.binaryPath ?? null;
      for (const candidate of resolvedPath ? [] : manifest.executableCandidates.win32) {
        const hit = resolveBinary(candidate, manifest.harnessId);
        if (hit) {
          resolvedPath = hit;
          break;
        }
      }

      if (!resolvedPath) {
        registry.setProbedCapabilities(manifest.harnessId, null);
        registry.setAuthMethods(manifest.harnessId, []);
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

      const isCustom = manifest.harnessId.startsWith('custom:');
      const rawVersion =
        manifest.versionProbe === 'acpInitialize'
          ? await runAcpVersion(resolvedPath, manifest.acpArgs, manifest.defaultEnv)
          : await runVersion(resolvedPath);
      let parsedVersion = rawVersion ? extractSemver(rawVersion) : null;
      const isCertifiable = ACP_CERTIFIABLE_HARNESS_IDS.has(manifest.harnessId) || isCustom;

      // Every custom harness must answer ACP `initialize` (captures authMethods and version fallback).
      let customAcpVerified = false;
      const shouldCheckAcp =
        isCustom ||
        ((parsedVersion || !isCertifiable) && manifest.versionProbe !== 'acpInitialize');
      if (shouldCheckAcp) {
        const ok = await checkAcp(
          resolvedPath,
          manifest.acpArgs,
          isCertifiable,
          manifest.defaultEnv,
        );
        if (isCustom && ok) {
          customAcpVerified = true;
          if (!parsedVersion) {
            const answerVersion = (acpAnswer as AcpAnswer | null)?.version;
            parsedVersion = (answerVersion ? extractSemver(answerVersion) : null) ?? '0.0.0';
          }
        } else if (!ok) {
          registry.setProbedCapabilities(manifest.harnessId, null);
          registry.setAuthMethods(manifest.harnessId, []);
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
      }

      const answer = acpAnswer as AcpAnswer | null;
      registry.setProbedCapabilities(
        manifest.harnessId,
        resolveProbedCapabilities(manifest, answer, parsedVersion),
      );
      registry.setAuthMethods(manifest.harnessId, answer?.authMethods ?? []);

      if (!parsedVersion && isCertifiable && !customAcpVerified) {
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

      const customStatusArgs = isCustom ? registry.customStatusArgs(manifest.harnessId) : undefined;
      const authState =
        customStatusArgs && !options.checkAuth
          ? await checkCustomHarnessAuth(manifest.harnessId, resolvedPath, customStatusArgs, runCli)
          : await checkAuth(manifest.harnessId, resolvedPath);
      registry.setSignedIn(manifest.harnessId, authState === 'authenticated');
      registry.setAuthState(manifest.harnessId, authState);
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
