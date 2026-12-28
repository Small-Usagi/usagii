import type { z } from 'zod';
import type { harnessManifestSchema } from './acp-manifest';
import { HARNESS_KEY_RECIPES } from './harness-key-recipes';

/**
 * @primitive STEP_CODE_MANIFEST
 * @invariants
 * - StepFun's Step Code speaks ACP itself (`step --mode acp`). Read in its source at `ed1d6c0`; the program was not run.
 * - `--approval-mode confirm` makes it ask, whatever permission tier the user saved in it, Full Access included.
 * - It refuses a session that brings MCP servers, so `mcpTools: false` is what lets a chat start at all.
 * - Other programs are called `step` too. The probe's ACP handshake tells them apart.
 * @consumers `BUILTIN_HARNESS_MANIFESTS`
 */
export const STEP_CODE_MANIFEST: z.input<typeof harnessManifestSchema> = {
  manifestVersion: 1,
  harnessId: 'step-code',
  displayName: 'Step Code',
  vendorDocsUrl: 'https://platform.stepfun.ai/docs/en/step-code/quickstart',
  productIdentity: 'StepFun Step Code Official CLI (ACP stdio)',
  // The first release with `--mode acp`, by its release notes.
  minimumVersion: '0.3.0',
  executableCandidates: {
    win32: ['step.exe', 'step.cmd', 'step'],
    wsl: ['step'],
  },
  acpArgs: ['--mode', 'acp', '--approval-mode', 'confirm'],
  envAllowlist: [],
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
    mcpTools: false,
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
      configId: 'thinking_level',
      values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    },
  },
  customEndpoint: HARNESS_KEY_RECIPES['step-code'],
};
