import {
  type AcpAuthMethod,
  acceptsProvider,
  BUILTIN_HARNESS_MANIFESTS,
  type CustomAcpHarness,
  customAcpHarnessSchema,
  endpointReach,
  type HarnessBlockerCode,
  type HarnessCapabilities,
  type HarnessCertification,
  type HarnessManifest,
  type HarnessModel,
  type HarnessSessionConfigEntry,
  harnessCertificationSchema,
  type ProviderRecord,
} from '@usagii/shared';
import { type OfficialBinaryRouteConfig, parseRouteConfig } from '../adapters/config';
import { AcpUnavailableError } from './transport/errors';

export interface LaunchResolution {
  readonly manifest: HarnessManifest;
  readonly routeConfig: OfficialBinaryRouteConfig;
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly envAllowlist: readonly string[];
  /** ACP `session/set_config_option` calls the adapter makes once the session opens (per turn). */
  readonly sessionConfig?: readonly HarnessSessionConfigEntry[];
  /** Set by `WslHarnesses`: the harness runs in a distro, with the open profile's own sign-in. */
  readonly wsl?: {
    /** This engine's program as Linux sees it; null when the distro can't start Windows programs. */
    readonly engine: string | null;
  };
}

/** A harness Usagii installed itself; it is used before any other copy on the computer. */
export interface InstalledCopy {
  readonly binaryPath: string;
  /** Replaces the manifest's `acpArgs` when this build starts ACP mode another way. */
  readonly args?: readonly string[];
}

export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] => {
    const clean = raw.replace(/^v/i, '').split(/[-+]/)[0] ?? '0.0.0';
    const [maj, min, pat] = clean.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return [maj ?? 0, min ?? 0, pat ?? 0];
  };
  const [a1, a2, a3] = parse(a);
  const [b1, b2, b3] = parse(b);
  if (a1 !== b1) return a1 - b1;
  if (a2 !== b2) return a2 - b2;
  return a3 - b3;
}

/**
 * @primitive HarnessRegistry — stores versioned built-in and custom ACP manifests.
 * @invariants Unknown vendor login permits only a verified binary with a provider it accepts.
 * The engine answers before the first check of the installed harnesses is done; readers await `checked()`.
 * @consumers DurableChatService and probeInstalledHarnesses.
 */
export class HarnessRegistry {
  private readonly builtins = new Map<string, HarnessManifest>();
  private readonly endpointOnly = new Set<string>();
  private readonly signedIn = new Set<string>();
  private readonly certifications = new Map<string, HarnessCertification>();
  private readonly resolvedBinaries = new Map<string, string>();
  private readonly customs = new Map<string, CustomAcpHarness>();
  private readonly installedCopies = new Map<string, InstalledCopy>();
  private readonly models = new Map<string, readonly HarnessModel[]>();
  private readonly authMethodsMap = new Map<string, readonly AcpAuthMethod[]>();
  private readonly capabilityOverrides = new Map<
    string,
    Partial<Pick<HarnessCapabilities, 'mcpTools' | 'mcpHttp'>>
  >();
  private firstCheck: Promise<unknown> = Promise.resolve();

  constructor(initialManifests: readonly HarnessManifest[] = BUILTIN_HARNESS_MANIFESTS) {
    for (const m of initialManifests) {
      this.builtins.set(m.harnessId, m);
      this.certifications.set(m.harnessId, m.certification);
    }
  }

  /** The engine starts while the installed harnesses are still being checked, which takes seconds. */
  waitFor(check: Promise<unknown>): void {
    this.firstCheck = check.catch(() => undefined);
  }

  /** Until this resolves every harness looks missing. Await it before telling anyone, or launching one. */
  async checked(): Promise<void> {
    await this.firstCheck;
  }

  setCertification(
    harnessId: string,
    certification: HarnessCertification,
    binaryPath?: string,
    endpointOnly = false,
  ): void {
    const parsed = harnessCertificationSchema.parse(certification);
    if (!this.builtins.has(harnessId) && !this.customs.has(harnessId)) {
      throw new AcpUnavailableError('binary_not_found');
    }
    this.certifications.set(harnessId, parsed);
    if (endpointOnly) this.endpointOnly.add(harnessId);
    else this.endpointOnly.delete(harnessId);
    if (binaryPath !== undefined) {
      this.resolvedBinaries.set(harnessId, binaryPath);
    }
  }

  /** Whether the harness's own status command confirmed a sign-in at the last check. */
  setSignedIn(harnessId: string, signedIn: boolean): void {
    if (signedIn) this.signedIn.add(harnessId);
    else this.signedIn.delete(harnessId);
  }

  isSignedIn(harnessId: string): boolean {
    return this.signedIn.has(harnessId);
  }

  private readonly authStates = new Map<string, 'authenticated' | 'auth_required' | 'unknown'>();

  setAuthState(harnessId: string, state: 'authenticated' | 'auth_required' | 'unknown'): void {
    this.authStates.set(harnessId, state);
  }

  authState(harnessId: string): 'authenticated' | 'auth_required' | 'unknown' | undefined {
    return this.authStates.get(harnessId);
  }

  setAuthMethods(harnessId: string, methods: readonly AcpAuthMethod[]): void {
    if (methods.length > 0) this.authMethodsMap.set(harnessId, methods.slice(0, 16));
    else this.authMethodsMap.delete(harnessId);
  }

  authMethods(harnessId: string): readonly AcpAuthMethod[] {
    return this.authMethodsMap.get(harnessId) ?? [];
  }

  customLoginCommand(harnessId: string): string | undefined {
    return this.customs.get(harnessId)?.loginCommand;
  }

  customStatusArgs(harnessId: string): readonly string[] | undefined {
    return this.customs.get(harnessId)?.statusArgs;
  }

  resolvedBinary(harnessId: string): string | null {
    return (
      this.installedCopies.get(harnessId)?.binaryPath ??
      this.resolvedBinaries.get(harnessId) ??
      null
    );
  }

  setInstalledCopy(harnessId: string, copy: InstalledCopy | null): void {
    if (copy) this.installedCopies.set(harnessId, copy);
    else this.installedCopies.delete(harnessId);
  }

  installedCopy(harnessId: string): InstalledCopy | undefined {
    return this.installedCopies.get(harnessId);
  }

  /** Replaces the manifest's models with what the harness itself reported. */
  setModels(harnessId: string, models: readonly HarnessModel[]): void {
    this.models.set(harnessId, models);
  }

  /** Applies runtime capability overrides learned from the harness's ACP `initialize` reply. */
  setProbedCapabilities(
    harnessId: string,
    overrides: Partial<Pick<HarnessCapabilities, 'mcpTools' | 'mcpHttp'>> | null,
  ): void {
    if (overrides && Object.keys(overrides).length > 0) {
      this.capabilityOverrides.set(harnessId, overrides);
    } else {
      this.capabilityOverrides.delete(harnessId);
    }
  }

  /** The manifest's own models, whatever the harness reported. */
  builtInModels(harnessId: string): readonly HarnessModel[] {
    return this.builtins.get(harnessId)?.models ?? [];
  }

  /** The manifest's own ACP arguments, whatever copy is installed. */
  builtInArgs(harnessId: string): readonly string[] {
    return this.builtins.get(harnessId)?.acpArgs ?? [];
  }

  /** The manifest's own default environment variables, needed before ACP starts (e.g. `MUSE_EXPERIMENTAL_ACP`). */
  builtInDefaultEnv(harnessId: string): Readonly<Record<string, string>> {
    return this.builtins.get(harnessId)?.defaultEnv ?? {};
  }

  private currentBuiltin(base: HarnessManifest): HarnessManifest {
    const args = this.installedCopies.get(base.harnessId)?.args;
    const models = this.models.get(base.harnessId);
    const capOverrides = this.capabilityOverrides.get(base.harnessId);
    return {
      ...base,
      ...(args ? { acpArgs: [...args] } : {}),
      ...(models ? { models: [...models] } : {}),
      ...(capOverrides ? { capabilities: { ...base.capabilities, ...capOverrides } } : {}),
      certification: this.certifications.get(base.harnessId) ?? base.certification,
    };
  }

  upsertCustomHarness(raw: unknown): HarnessManifest {
    const custom = customAcpHarnessSchema.parse(raw);
    this.customs.set(custom.harnessId, custom);
    if (!this.certifications.has(custom.harnessId)) {
      this.certifications.set(custom.harnessId, {
        state: 'unavailable',
        blocker: 'uncertified_build',
        verifiedVersion: null,
        capabilityTestDate: null,
      });
    }
    this.resolvedBinaries.set(custom.harnessId, custom.command);
    return this.customToManifest(custom);
  }

  /** Forgets a user-added harness; chats that used it then fail as "not installed". Built-ins stay. */
  removeCustomHarness(harnessId: string): void {
    if (!this.customs.delete(harnessId)) return;
    this.certifications.delete(harnessId);
    this.resolvedBinaries.delete(harnessId);
    this.endpointOnly.delete(harnessId);
    this.signedIn.delete(harnessId);
    this.authStates.delete(harnessId);
    this.authMethodsMap.delete(harnessId);
  }

  list(): HarnessManifest[] {
    const out: HarnessManifest[] = [];
    for (const base of this.builtins.values()) {
      out.push(this.currentBuiltin(base));
    }
    for (const custom of this.customs.values()) {
      out.push(this.customToManifest(custom));
    }
    return out;
  }

  getManifest(harnessId: string): HarnessManifest | undefined {
    const base = this.builtins.get(harnessId);
    if (base) {
      return this.currentBuiltin(base);
    }
    const custom = this.customs.get(harnessId);
    return custom ? this.customToManifest(custom) : undefined;
  }

  isEndpointOnly(harnessId: string): boolean {
    return this.endpointOnly.has(harnessId);
  }

  resolveLaunchable(
    harnessId: string,
    rawRouteOverride?: Readonly<Record<string, unknown>>,
    provider?: Pick<ProviderRecord, 'providerId' | 'apiStyle'>,
  ): LaunchResolution {
    const manifest = this.getManifest(harnessId);
    if (!manifest) {
      throw new AcpUnavailableError('binary_not_found');
    }
    const cert = manifest.certification;
    const endpointAllowed =
      cert.blocker === 'auth_required' &&
      this.endpointOnly.has(harnessId) &&
      provider !== undefined &&
      acceptsProvider(endpointReach(manifest.customEndpoint), provider);
    if (
      !cert.verifiedVersion ||
      (!endpointAllowed && (cert.state !== 'available' || cert.blocker !== null))
    ) {
      const blocker: HarnessBlockerCode = cert.blocker ?? 'uncertified_build';
      throw new AcpUnavailableError(blocker);
    }
    if (
      manifest.minimumVersion !== null &&
      compareSemver(cert.verifiedVersion, manifest.minimumVersion) < 0
    ) {
      throw new AcpUnavailableError('version_unsupported');
    }

    const binaryPath =
      this.resolvedBinaries.get(harnessId) ?? manifest.executableCandidates.win32[0] ?? harnessId;
    const candidateConfig = rawRouteOverride
      ? { ...rawRouteOverride }
      : {
          kind: 'officialBinary',
          harnessId,
          binaryPath,
          loginOwner: 'vendor-cli',
        };
    const parsed = parseRouteConfig(candidateConfig);
    if (parsed.kind !== 'officialBinary' || parsed.harnessId !== harnessId) {
      throw new AcpUnavailableError('route_undocumented');
    }

    return {
      manifest,
      routeConfig: parsed,
      binaryPath: parsed.binaryPath,
      args: manifest.acpArgs,
      envAllowlist: manifest.envAllowlist,
    };
  }

  private customToManifest(custom: CustomAcpHarness): HarnessManifest {
    const cert = this.certifications.get(custom.harnessId) ?? {
      state: 'unavailable' as const,
      blocker: 'uncertified_build' as const,
      verifiedVersion: null,
      capabilityTestDate: null,
    };
    return {
      manifestVersion: 1,
      harnessId: custom.harnessId,
      displayName: custom.displayName,
      vendorDocsUrl: 'https://agentclientprotocol.com',
      productIdentity: `Custom ACP Binary (${custom.harnessId})`,
      minimumVersion: null,
      executableCandidates: {
        win32: [custom.command],
        wsl: [custom.command],
      },
      acpArgs: custom.args,
      envAllowlist: custom.envAllowlist,
      ...(custom.savedLoginMethod ? { savedLoginMethod: custom.savedLoginMethod } : {}),
      authOwner: 'officialBinary',
      capabilities: {
        observableTurnEnd: true,
        toolIntents: true,
        enforceableReadOnly: false,
        modelSelection: false,
        systemPrefixControl: false,
        sessionLoad: false,
        images: false,
        usage: false,
        nativeApprovals: true,
      },
      certification: cert,
    };
  }
}
