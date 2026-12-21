import { resolve } from 'node:path';
import { BUILTIN_HARNESS_MANIFESTS, type HarnessSessionConfigEntry } from '@usagii/shared';
import { HarnessRegistry, type LaunchResolution } from '../../src/acp/registry';

const RECORDER_PEER_SCRIPT = resolve(import.meta.dir, '../fixtures/mock-acp-session-recorder.ts');

/** Builds a `LaunchResolution` from a built-in harness manifest (defaults to `'opencode'`). */
export function makeLaunch(harnessId = 'opencode'): LaunchResolution {
  const manifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === harnessId);
  if (!manifest) throw new Error(`Missing manifest ${harnessId}`);
  return {
    manifest,
    routeConfig: {
      kind: 'officialBinary',
      harnessId,
      binaryPath: manifest.executableCandidates.win32[0] ?? harnessId,
      loginOwner: 'vendor-cli',
    },
    binaryPath: manifest.executableCandidates.win32[0] ?? harnessId,
    args: manifest.acpArgs,
    envAllowlist: manifest.envAllowlist,
  };
}

export interface RecorderLaunchOptions {
  readonly envAllowlist?: readonly string[];
  readonly sessionConfig?: readonly HarnessSessionConfigEntry[];
  readonly peerScript?: string;
  readonly harnessId?: string;
}

/** Builds a `LaunchResolution` backed by `fixtures/mock-acp-session-recorder.ts`. */
export function makeRecorderLaunch(options: RecorderLaunchOptions = {}): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:rec',
    displayName: 'Recorder ACP',
    command: process.execPath,
    args: ['run', options.peerScript ?? RECORDER_PEER_SCRIPT],
    envAllowlist: [...(options.envAllowlist ?? ['MOCK_ACP_RECORD_FILE'])],
  });
  registry.setCertification('custom:rec', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-12-03',
  });
  const base = registry.resolveLaunchable('custom:rec');
  return {
    ...base,
    manifest: { ...base.manifest, harnessId: options.harnessId ?? 'opencode' },
    ...(options.sessionConfig && options.sessionConfig.length > 0
      ? { sessionConfig: options.sessionConfig }
      : {}),
  };
}
