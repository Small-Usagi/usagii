import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  type AcpAuthMethod,
  type HarnessManifest,
  type HarnessRosterEntry,
  type ProviderTestResult,
} from '@usagii/shared';
import { ADAPTER_MODE_BY_HARNESS } from './adapter-modes';

export const TEST_TIMEOUT_MS = 15_000;

const TEST_MESSAGES: Readonly<Record<string, string>> = {
  key_required: 'Set an API key for this endpoint first.',
  unknown_provider: 'This endpoint no longer exists.',
  invalid_endpoint: 'The endpoint URL is not usable.',
  unauthorized: 'The endpoint rejected the key.',
  not_found: 'The endpoint or model was not found.',
  rate_limited: 'The endpoint is rate limiting requests.',
  server_error: 'The endpoint reported a server error.',
  timeout: 'The endpoint did not answer in time.',
  network: 'Could not reach the endpoint.',
  unsupported: 'This endpoint cannot be tested.',
  failed: 'The endpoint rejected the test request.',
};

export function testFailure(
  providerId: string,
  errorCode: NonNullable<ProviderTestResult['errorCode']>,
  latencyMs: number | null,
): ProviderTestResult {
  return {
    providerId,
    ok: false,
    errorCode,
    message: TEST_MESSAGES[errorCode] ?? null,
    latencyMs,
  };
}

export function statusToErrorCode(status: number): NonNullable<ProviderTestResult['errorCode']> {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  return 'failed';
}

function adapterModeFor(harnessId: string): HarnessRosterEntry['adapterMode'] {
  if (harnessId.startsWith('custom:')) {
    return 'acp';
  }
  return ADAPTER_MODE_BY_HARNESS[harnessId] ?? 'pty';
}

export function toRosterEntry(
  manifest: HarnessManifest,
  binaryPath: string | null,
  authMethods?: readonly AcpAuthMethod[],
  loginCommand?: string,
  authState?: HarnessRosterEntry['authState'],
): HarnessRosterEntry {
  const osSupport: ('win32' | 'wsl')[] = [];
  if (manifest.executableCandidates.win32.length > 0) osSupport.push('win32');
  if (manifest.executableCandidates.wsl.length > 0) osSupport.push('wsl');
  return {
    manifest,
    adapterMode: adapterModeFor(manifest.harnessId),
    osSupport: osSupport.length > 0 ? osSupport : ['win32'],
    binaryPath,
    subscriptionLabel: ACP_CERTIFIABLE_HARNESS_IDS.has(manifest.harnessId)
      ? 'Vendor-managed subscription (official binary)'
      : 'Vendor-managed subscription (official binary pending)',
    ...(authState ? { authState } : {}),
    ...(authMethods?.length ? { authMethods: [...authMethods] } : {}),
    ...(loginCommand ? { loginCommand } : {}),
  };
}
