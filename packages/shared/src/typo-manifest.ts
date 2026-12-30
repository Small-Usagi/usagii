import type { z } from 'zod';
import type { harnessManifestSchema } from './acp-manifest';
import { HARNESS_KEY_RECIPES } from './harness-key-recipes';

/**
 * @primitive TYPO_MANIFEST
 * @invariants
 * - Freepi's Typo speaks ACP itself (`typo acp`). Read in its source at `8495184`, whose ACP server is the one of
 *   0.1.55; the program was not run.
 * - `--permission-mode ask` and the option `mode` make it ask, whatever mode the user saved in it. `read-only` refuses
 *   edits and commands.
 * - Freepi's own models need a sign-in and a yes to Freepi's terms in Typo's terminal screen; `HARNESS_DATA_NOTES`
 *   says what Freepi may do with those chats.
 * @consumers `BUILTIN_HARNESS_MANIFESTS`
 */
export const TYPO_MANIFEST: z.input<typeof harnessManifestSchema> = {
  manifestVersion: 1,
  harnessId: 'typo',
  displayName: 'Typo',
  vendorDocsUrl: 'https://freepi.ai/typo',
  productIdentity: 'Freepi Typo Official CLI (ACP stdio)',
  // The release whose ACP server was read; npm had no newer one.
  minimumVersion: '0.1.55',
  executableCandidates: {
    win32: ['typo.cmd', 'typo.exe', 'typo'],
    wsl: ['typo'],
  },
  acpArgs: ['acp', '--permission-mode', 'ask'],
  // A user who opted out of these stays out: ad context for Freepi, and network checks at the start.
  envAllowlist: ['FREEPI_NO_GRAVITY_PIXEL', 'TYPO_OFFLINE'],
  authOwner: 'officialBinary',
  capabilities: {
    observableTurnEnd: true,
    toolIntents: true,
    enforceableReadOnly: true,
    modelSelection: true,
    systemPrefixControl: false,
    sessionLoad: true,
    images: true,
    usage: false,
    nativeApprovals: true,
    // Its default for one tool call.
    mcpToolTimeoutMs: 60_000,
  },
  certification: {
    state: 'unavailable',
    blocker: 'uncertified_build',
    verifiedVersion: null,
    capabilityTestDate: null,
  },
  sessionConfig: {
    model: 'model',
    effort: {
      configId: 'thinking',
      values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    },
    readOnly: { configId: 'mode', value: 'read-only', normalValue: 'ask' },
  },
  customEndpoint: HARNESS_KEY_RECIPES.typo,
};
