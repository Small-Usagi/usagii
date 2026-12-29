import type { z } from 'zod';
import type { harnessManifestSchema } from './acp-manifest';
import { HARNESS_KEY_RECIPES } from './harness-key-recipes';

/**
 * @primitive BLACKBOX_MANIFEST
 * @invariants
 * - Blackbox CLI speaks ACP itself (`--experimental-acp`). Read in its npm package 1.0.2; the program was not run.
 * - `--approval-mode default` makes it ask, whatever mode the user saved in it.
 * - It uses what `blackbox configure` saved, or a Blackbox key from Usagii.
 * @consumers `BUILTIN_HARNESS_MANIFESTS`
 */
export const BLACKBOX_MANIFEST: z.input<typeof harnessManifestSchema> = {
  manifestVersion: 1,
  harnessId: 'blackbox',
  displayName: 'Blackbox CLI',
  vendorDocsUrl: 'https://docs.blackbox.ai/features/blackbox-cli/acp-integration',
  productIdentity: 'BLACKBOX AI Official CLI (ACP stdio)',
  minimumVersion: '0.1.0',
  executableCandidates: {
    win32: ['blackbox.cmd', 'blackbox.exe', 'blackbox'],
    wsl: ['blackbox'],
  },
  acpArgs: ['--experimental-acp', '--approval-mode', 'default'],
  envAllowlist: [],
  authOwner: 'officialBinary',
  capabilities: {
    observableTurnEnd: true,
    toolIntents: true,
    enforceableReadOnly: false,
    modelSelection: true,
    systemPrefixControl: false,
    sessionLoad: false,
    images: true,
    usage: false,
    nativeApprovals: true,
    // Its default for one MCP tool call.
    mcpToolTimeoutMs: 15_000,
  },
  certification: {
    state: 'unavailable',
    blocker: 'uncertified_build',
    verifiedVersion: null,
    capabilityTestDate: null,
  },
  customEndpoint: HARNESS_KEY_RECIPES.blackbox,
};
