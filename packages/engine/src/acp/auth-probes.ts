import type { CliCommandResult, HarnessAuthProbeState } from './probe';

const VERSION_TIMEOUT_MS = 3_000;
/** An adapter starts its own copy of the CLI to answer, which takes longer the first time. */
const ADAPTER_AUTH_TIMEOUT_MS = 10_000;

const SIGNED_OUT_RE =
  /\b(?:not\s+(?:logged|signed)\s+in|not\s+authenticated|(?:logged|signed)\s+out|unauthenticated|authentication\s+required)\b|please\s+run.*login/i;
const SIGNED_IN_RE =
  /\b(?:signed\s+in\s+as|logged\s+in\s+as|authenticated\s+as)\b|\bstatus\s*:\s*(?:signed\s+in|logged\s+in|authenticated)\b/i;

/**
 * @primitive parseGenericAuthStatus
 * @invariants
 * - Parses fail-closed auth status from a non-interactive CLI result.
 * - Requires exit code 0 for any positive JSON field or signed-in phrase; rejects `not authenticated` as signed out.
 * - Never treats exit code 0 alone as authenticated; returns `'unknown'` on anything ambiguous.
 * @consumers `createCheckAuth`, `checkCustomHarnessAuth`
 */
export function parseGenericAuthStatus(res: CliCommandResult | null): HarnessAuthProbeState {
  if (!res) return 'unknown';
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  if (combined.length === 0) return 'unknown';
  try {
    const parsed = JSON.parse(res.stdout) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      if (
        parsed.loggedIn === false ||
        parsed.authenticated === false ||
        parsed.signedIn === false ||
        parsed.account === null ||
        parsed.user === null
      ) {
        return 'auth_required';
      }
      if (
        res.exitCode === 0 &&
        (parsed.loggedIn === true ||
          parsed.authenticated === true ||
          parsed.signedIn === true ||
          (typeof parsed.email === 'string' && parsed.email.length > 0) ||
          (typeof parsed.username === 'string' && parsed.username.length > 0) ||
          (typeof parsed.account === 'string' && parsed.account.length > 0))
      ) {
        return 'authenticated';
      }
    }
  } catch {
    // Non-JSON text output; fall through to explicit phrase checks.
  }
  if (SIGNED_OUT_RE.test(combined)) return 'auth_required';
  if (res.exitCode === 0 && SIGNED_IN_RE.test(combined)) return 'authenticated';
  return 'unknown';
}

/**
 * The non-interactive login status command for an adapter-backed harness. Uses the separate
 * vendor CLI when one resolves; otherwise the adapter's own passthrough to its bundled CLI:
 * `claude-agent-acp --cli auth status --json` and `codex-acp cli login status`.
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

/** Direct non-interactive status subcommands for built-in CLIs beyond claude/codex/opencode/kiro. */
const GENERIC_AUTH_STATUS_ARGS: Readonly<Record<string, readonly string[]>> = {
  perch: ['status'],
  devin: ['auth', 'status'],
  auggie: ['auth', 'status'],
  'grok-build': ['whoami'],
};

export type AuthCliRunner = (
  harnessId: string,
  binaryPath: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<CliCommandResult | null>;

/**
 * @primitive createCheckAuth
 * @invariants
 * - Checks login state strictly via official non-interactive vendor CLI status subcommands.
 * - Never reads or parses credential/token files; fails closed to `'unknown'` when uncertain.
 * - Built-in coverage matches `AUTH_CHECK_HARNESS_IDS` (`packages/shared/src/certifiable-harnesses.ts`).
 * @consumers `probeInstalledHarnesses`, `packages/engine/test/acp-probe.test.ts`
 */
export function createCheckAuth(where: {
  readonly run: AuthCliRunner;
  /** Finds the vendor's own CLI, by its name without an extension. */
  readonly findCli: (harnessId: string, name: string) => string | null;
}): (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState> {
  const check = async (
    harnessId: string,
    binaryPath: string,
    vendorCli: string | null,
  ): Promise<HarnessAuthProbeState> => {
    if (harnessId === 'claude-code') {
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
      const combined = `${res.stdout}\n${res.stderr}`;
      if (SIGNED_OUT_RE.test(combined) || /run\s+codex\s+login/i.test(combined)) {
        return 'auth_required';
      }
      if (res.exitCode === 0 && /\b(?:logged|signed)\s+in\b|\bauthenticated\b/i.test(combined)) {
        return 'authenticated';
      }
      return 'unknown';
    }
    if (harnessId === 'opencode') {
      // Without `--standalone`, OpenCode 2 starts its background service and resumes sessions.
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
      if (/"account"\s*:\s*null|not logged in/i.test(`${res.stdout}\n${res.stderr}`)) {
        return 'auth_required';
      }
      return res.exitCode === 0 ? 'authenticated' : 'unknown';
    }
    const genericArgs = Object.hasOwn(GENERIC_AUTH_STATUS_ARGS, harnessId)
      ? GENERIC_AUTH_STATUS_ARGS[harnessId]
      : undefined;
    if (genericArgs) {
      const res = await where.run(harnessId, binaryPath, genericArgs, ADAPTER_AUTH_TIMEOUT_MS);
      return parseGenericAuthStatus(res);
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
    return state === 'unknown' && vendorCli ? check(harnessId, binaryPath, null) : state;
  };
}

/**
 * @primitive checkCustomHarnessAuth
 * @invariants
 * - Runs a user-configured non-interactive status command for a `custom:*` ACP harness with bounded timeout.
 * - Delegates output interpretation to `parseGenericAuthStatus` (fail-closed; never trusts exit 0 alone).
 * @consumers `probeInstalledHarnesses`
 */
export async function checkCustomHarnessAuth(
  harnessId: string,
  binaryPath: string,
  statusArgs: readonly string[],
  run: AuthCliRunner,
): Promise<HarnessAuthProbeState> {
  const res = await run(harnessId, binaryPath, statusArgs, ADAPTER_AUTH_TIMEOUT_MS);
  return parseGenericAuthStatus(res);
}
