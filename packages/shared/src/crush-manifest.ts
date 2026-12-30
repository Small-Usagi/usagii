import type { z } from 'zod';
import type { harnessManifestSchema } from './acp-manifest';
import { HARNESS_KEY_RECIPES } from './harness-key-recipes';

/**
 * @primitive CRUSH_MANIFEST
 * @invariants
 * - Charm's Crush speaks ACP itself (`crush acp`). Checked against the 1.2.1 source and program.
 * - `--normal` and the session mode `normal` make it ask, whatever `default_mode` in its own settings says.
 * - It lists the models of every provider set up in Crush, so Azure, Bedrock and Vertex work with its own settings.
 *   The variables below say where those are and hold no key.
 * @consumers `BUILTIN_HARNESS_MANIFESTS`
 */
export const CRUSH_MANIFEST: z.input<typeof harnessManifestSchema> = {
  manifestVersion: 1,
  harnessId: 'crush',
  displayName: 'Crush',
  vendorDocsUrl: 'https://github.com/charmbracelet/crush#use-crush-in-your-editor-acp',
  productIdentity: 'Charm Crush Official CLI (ACP stdio)',
  // The first release with `crush acp`.
  minimumVersion: '1.2.0',
  executableCandidates: {
    win32: ['crush.cmd', 'crush.exe', 'crush'],
    wsl: ['crush'],
  },
  acpArgs: ['acp', '--normal'],
  envAllowlist: [
    'AZURE_OPENAI_API_ENDPOINT',
    'AZURE_OPENAI_API_VERSION',
    'AWS_PROFILE',
    'AWS_REGION',
    'VERTEXAI_PROJECT',
    'VERTEXAI_LOCATION',
    // A user who opted out of Crush's usage metrics stays out.
    'CRUSH_DISABLE_METRICS',
    'DO_NOT_TRACK',
  ],
  authOwner: 'officialBinary',
  capabilities: {
    observableTurnEnd: true,
    toolIntents: true,
    enforceableReadOnly: false,
    modelSelection: true,
    systemPrefixControl: false,
    sessionLoad: true,
    images: true,
    usage: false,
    nativeApprovals: true,
    // Its default for one tool call.
    mcpToolTimeoutMs: 600_000,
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
      configId: 'reasoning_effort',
      values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    },
    readOnly: { configId: 'mode', value: 'normal', normalValue: 'normal', sessionMode: true },
  },
  customEndpoint: HARNESS_KEY_RECIPES.crush,
};
