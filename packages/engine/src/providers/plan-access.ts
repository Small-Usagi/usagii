import { homedir } from 'node:os';
import {
  type PlanAccess,
  type PlanHarnessAccess,
  type PlanModel,
  type PlanPartnerSignIn,
  type PlanSignInState,
  type ProviderRecord,
  planHarnessEntries,
  planLockReason,
  planPartner,
  providerBindingsOf,
  SUBSCRIPTION_HARNESS_ENTRIES,
} from '@usagii/shared';
import { type CliCommandResult, runCliCommand } from '../acp/probe';
import type { HarnessRegistry } from '../acp/registry';
import { resolveWindowsCliShim } from '../process/env-sanitizer';
import { harnessEnv } from '../profiles/harness-accounts';

/** A launch re-checks a sign-in older than this; a turn admission reuses its own early check. */
const LAUNCH_MAX_AGE_MS = 15_000;
const MODELS_MAX_AGE_MS = 5 * 60_000;
/** How long "signing in" is shown before a sign-in counts as abandoned. */
const SIGN_IN_WINDOW_MS = 10 * 60_000;
const CLI_TIMEOUT_MS = 10_000;
const MAX_MODELS = 256;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@~+-]{0,127}$/;

/** The harness's own commands. They print states and model names, never a credential. */
interface PartnerCli {
  readonly candidates: readonly string[];
  readonly statusArgs: (signIn: PlanPartnerSignIn) => readonly string[];
  readonly parseStatus: (result: CliCommandResult, signIn: PlanPartnerSignIn) => PlanSignInState;
  readonly modelArgs: (signIn: PlanPartnerSignIn) => readonly string[];
  readonly parseModels: (stdout: string, signIn: PlanPartnerSignIn) => string[];
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * `opencode auth list --format json`. OpenCode uses the first connection of an integration, so an
 * API key listed ahead of the account means turns would not run on the plan. Only `id`, `type`,
 * `method` and `status` are read; the connection label can name the account and is ignored. A cloud
 * provider has no plan, so any saved connection will do.
 */
export function parseOpenCodeSignIn(
  result: CliCommandResult,
  signIn: PlanPartnerSignIn,
): PlanSignInState {
  const list = result.exitCode === 0 ? parseJson(result.stdout) : undefined;
  if (!Array.isArray(list)) return 'unknown';
  const integration = list.find((entry) => field(entry, 'id') === signIn.integrationId);
  if (integration === undefined) return 'signed_out';
  const connections = field(integration, 'connections');
  if (!Array.isArray(connections)) return 'unknown';
  const active: unknown = connections[0];
  return field(active, 'type') === 'credential' &&
    (signIn.anyConnection === true || field(active, 'method') === 'oauth') &&
    field(active, 'status') === undefined
    ? 'signed_in'
    : 'signed_out';
}

/** `pi auth check --json`: exit 0 ready, 1 not ready, 2 invalid. A saved API key is not the plan. */
export function parsePiSignIn(
  result: CliCommandResult,
  signIn: PlanPartnerSignIn,
): PlanSignInState {
  const body = parseJson(result.stdout);
  if (field(body, 'provider') !== signIn.integrationId) return 'unknown';
  const status = field(body, 'status');
  if (result.exitCode === 0 && status === 'ready') {
    return field(body, 'authType') === 'oauth' ? 'signed_in' : 'signed_out';
  }
  if (result.exitCode === 1 && status === 'not_ready') {
    // An outdated Pi doesn't know the provider: signing in can't help, so don't offer it as the fix.
    return field(body, 'reason') === 'provider_not_found' ? 'unknown' : 'signed_out';
  }
  return 'unknown';
}

const PARTNER_CLI: Readonly<Record<string, PartnerCli>> = {
  opencode: {
    candidates: ['opencode.exe', 'opencode'],
    // `--standalone`: never start the background service, which resumes sessions other servers are running.
    statusArgs: () => ['auth', 'list', '--format', 'json', '--standalone'],
    parseStatus: parseOpenCodeSignIn,
    modelArgs: () => ['models', '--standalone'],
    parseModels: (stdout, signIn) =>
      stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith(`${signIn.modelPrefix}/`)),
  },
  pi: {
    // `pi-acp` is only the ACP adapter; the sign-in lives in the `pi` CLI it starts.
    candidates: ['pi.cmd', 'pi.exe', 'pi'],
    statusArgs: (signIn) => [
      'auth',
      'check',
      '--provider',
      signIn.integrationId,
      '--json',
      '--no-refresh',
    ],
    parseStatus: parsePiSignIn,
    modelArgs: (signIn) => ['--list-models', signIn.modelPrefix],
    parseModels: (stdout, signIn) =>
      stdout.split(/\r?\n/).flatMap((line) => {
        const [provider, model] = line.trim().split(/\s+/);
        return provider === signIn.modelPrefix && model ? [`${provider}/${model}`] : [];
      }),
  },
};

export interface PlanAccessOptions {
  readonly registry: HarnessRegistry;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
  /** Test seam: resolves a CLI name to a path. */
  readonly resolveCli?: (candidate: string, harnessId: string) => string | null;
  /** Test seam: runs an official CLI command; null when it could not run or timed out. */
  readonly runCli?: (
    binaryPath: string,
    args: readonly string[],
    harnessId: string,
  ) => Promise<CliCommandResult | null>;
}

interface Cached<T> {
  readonly value: T;
  readonly at: number;
}

/**
 * @primitive PlanAccessService
 * @invariants
 * - One sign-in state per plan and harness pair, held in memory only. It comes from the harness's
 *   own status command; no credential file is opened and no command that prints a token is run.
 * - Only `planPartner` pairs are checked. A failed, slow or unreadable check is `unknown`, and only
 *   `signed_in` lets a turn launch.
 * - Checks run with the same scrubbed environment as a launch, so an ambient API key is never
 *   mistaken for a plan.
 * @consumers ProviderRegistryService (`provider.plan.*`), DurableChatService (launch gate)
 */
export class PlanAccessService {
  private readonly registry: HarnessRegistry;
  private readonly now: () => number;
  private readonly resolveCli: NonNullable<PlanAccessOptions['resolveCli']>;
  private readonly runCli: NonNullable<PlanAccessOptions['runCli']>;
  private readonly states = new Map<string, Cached<PlanSignInState>>();
  private readonly models = new Map<string, Cached<readonly PlanModel[]>>();
  private readonly inFlight = new Map<string, Promise<PlanSignInState>>();
  private readonly signingInUntil = new Map<string, number>();
  private readonly commands = new Map<string, Promise<CliCommandResult | null>>();

  constructor(options: PlanAccessOptions) {
    this.registry = options.registry;
    this.now = options.now ?? Date.now;
    const baseEnv = options.baseEnv ?? process.env;
    this.resolveCli =
      options.resolveCli ??
      ((candidate, harnessId) =>
        resolveWindowsCliShim(candidate, { harnessId, baseEnv, userHome: homedir() })?.binaryPath ??
        null);
    const runCli: NonNullable<PlanAccessOptions['runCli']> =
      options.runCli ??
      ((binaryPath, args, harnessId) =>
        runCliCommand(binaryPath, args, harnessEnv(baseEnv, harnessId), CLI_TIMEOUT_MS));
    // One OpenCode answer covers every provider it holds, and each start of it takes seconds.
    this.runCli = (binaryPath, args, harnessId) => {
      const key = JSON.stringify([harnessId, binaryPath, ...args]);
      const running = this.commands.get(key);
      if (running) return running;
      const run = runCli(binaryPath, args, harnessId).finally(() => this.commands.delete(key));
      this.commands.set(key, run);
      return run;
    };
  }

  /** Launch gate: true only for an allowlisted pair whose harness confirms the plan sign-in. */
  async isSignedIn(providerId: string, harnessId: string): Promise<boolean> {
    return (await this.check(providerId, harnessId, LAUNCH_MAX_AGE_MS)) === 'signed_in';
  }

  /** Records that the user was sent to the harness's own sign-in; false for an unlisted pair. */
  startSignIn(providerId: string, harnessId: string): boolean {
    if (!planPartner(providerId, harnessId)) return false;
    this.signingInUntil.set(pairKey(providerId, harnessId), this.now() + SIGN_IN_WINDOW_MS);
    return true;
  }

  /** Every plan with a stored provider record; `refresh` re-runs all checks and model lists. */
  async list(
    providers: readonly ProviderRecord[],
    options: { readonly refresh?: boolean } = {},
  ): Promise<PlanAccess[]> {
    const byId = new Map(providers.map((provider) => [provider.providerId, provider]));
    if (options.refresh) this.models.clear();
    return Promise.all(
      Object.keys(SUBSCRIPTION_HARNESS_ENTRIES).flatMap((providerId) => {
        const provider = byId.get(providerId);
        return provider ? [this.describePlan(provider, options.refresh === true)] : [];
      }),
    );
  }

  private async describePlan(provider: ProviderRecord, refresh: boolean): Promise<PlanAccess> {
    const { providerId } = provider;
    const bindings = providerBindingsOf(provider);
    const harnesses = await Promise.all(
      planHarnessEntries(providerId).map(async (entry): Promise<PlanHarnessAccess> => {
        const { harnessId, relation } = entry;
        const installed = this.isInstalled(harnessId);
        const launchable = relation === 'own' || entry.signIn !== undefined;
        const chosen = launchable && bindings.includes(harnessId);
        const signIn =
          relation === 'own'
            ? this.ownSignIn(harnessId)
            : installed && launchable
              ? await this.describeSignIn(providerId, harnessId, refresh)
              : 'unknown';
        return {
          harnessId,
          relation,
          chosen,
          installed,
          signIn,
          locked: launchable ? null : 'not_supported_yet',
          sourceUrl: entry.sourceUrl,
          checkedOn: entry.checkedOn,
          signInCommand: entry.signIn?.command ?? null,
          models:
            entry.signIn && provider.enabled && chosen && signIn === 'signed_in'
              ? [...(await this.listModels(providerId, harnessId, entry.signIn))]
              : [],
        };
      }),
    );
    return { providerId, locked: planLockReason(providerId), harnesses };
  }

  private async describeSignIn(
    providerId: string,
    harnessId: string,
    refresh: boolean,
  ): Promise<PlanSignInState> {
    const key = pairKey(providerId, harnessId);
    const until = this.signingInUntil.get(key);
    const pending = until !== undefined && this.now() < until;
    if (until !== undefined && !pending) this.signingInUntil.delete(key);
    const state = await this.check(
      providerId,
      harnessId,
      refresh || pending ? 0 : Number.POSITIVE_INFINITY,
    );
    if (state === 'signed_in') {
      this.signingInUntil.delete(key);
      return state;
    }
    return pending ? 'signing_in' : state;
  }

  private check(providerId: string, harnessId: string, maxAgeMs: number): Promise<PlanSignInState> {
    const partner = planPartner(providerId, harnessId);
    const cli = Object.hasOwn(PARTNER_CLI, harnessId) ? PARTNER_CLI[harnessId] : undefined;
    if (!partner || !cli) return Promise.resolve('unknown');
    const key = pairKey(providerId, harnessId);
    const cached = this.states.get(key);
    if (cached && maxAgeMs > 0 && this.now() - cached.at <= maxAgeMs) {
      return Promise.resolve(cached.value);
    }
    const running = this.inFlight.get(key);
    if (running) return running;
    const run = this.runCheck(harnessId, cli, partner.signIn)
      .catch((): PlanSignInState => 'unknown')
      .then((value) => {
        if (value !== 'signed_in') this.models.delete(key);
        this.states.set(key, { value, at: this.now() });
        return value;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, run);
    return run;
  }

  private async runCheck(
    harnessId: string,
    cli: PartnerCli,
    signIn: PlanPartnerSignIn,
  ): Promise<PlanSignInState> {
    const binaryPath = this.findCli(cli, harnessId);
    if (!binaryPath) return 'unknown';
    const result = await this.runCli(binaryPath, cli.statusArgs(signIn), harnessId);
    return result ? cli.parseStatus(result, signIn) : 'unknown';
  }

  private async listModels(
    providerId: string,
    harnessId: string,
    signIn: PlanPartnerSignIn,
  ): Promise<readonly PlanModel[]> {
    const key = pairKey(providerId, harnessId);
    const cached = this.models.get(key);
    if (cached && this.now() - cached.at <= MODELS_MAX_AGE_MS) return cached.value;
    const cli = PARTNER_CLI[harnessId];
    const binaryPath = cli ? this.findCli(cli, harnessId) : null;
    if (!cli || !binaryPath) return [];
    const result = await this.runCli(binaryPath, cli.modelArgs(signIn), harnessId).catch(
      () => null,
    );
    // A failed listing is not cached: the next read tries again.
    if (result?.exitCode !== 0) return [];
    const ids = [...new Set(cli.parseModels(result.stdout, signIn))].filter((id) =>
      MODEL_ID_RE.test(id),
    );
    const value = ids.slice(0, MAX_MODELS).map((modelId) => ({
      modelId,
      displayName: modelId.slice(signIn.modelPrefix.length + 1),
    }));
    this.models.set(key, { value, at: this.now() });
    return value;
  }

  private findCli(cli: PartnerCli, harnessId: string): string | null {
    for (const candidate of cli.candidates) {
      const hit = this.resolveCli(candidate, harnessId);
      if (hit) return hit;
    }
    return null;
  }

  private isInstalled(harnessId: string): boolean {
    const certification = this.registry.getManifest(harnessId)?.certification;
    if (!certification || certification.blocker === 'binary_not_found') return false;
    return certification.state === 'available' || certification.verifiedVersion !== null;
  }

  /**
   * The own CLI's state follows the harness probe: signed in when its status command said so. OpenCode's
   * command only says that it holds a sign-in for some provider, so it proves no plan.
   */
  private ownSignIn(harnessId: string): PlanSignInState {
    const manifest = this.registry.getManifest(harnessId);
    if (!manifest) return 'unknown';
    if (manifest.certification.blocker === 'auth_required') {
      return this.registry.isEndpointOnly(harnessId) ? 'unknown' : 'signed_out';
    }
    if (manifest.certification.state !== 'available') return 'unknown';
    const confirmed = harnessId !== 'opencode' && this.registry.isSignedIn(harnessId);
    return manifest.requiresVendorLogin === true || confirmed ? 'signed_in' : 'unknown';
  }
}

function pairKey(providerId: string, harnessId: string): string {
  return `${providerId}::${harnessId}`;
}
