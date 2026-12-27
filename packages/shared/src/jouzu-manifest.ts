import type { z } from 'zod';
import type { harnessManifestSchema } from './acp-manifest';

/**
 * @primitive JOUZU_MANIFEST
 * @invariants
 * - Shisa AI's Jouzu speaks ACP itself (`jouzu acp`). Checked against the 0.3.1 source and program.
 * - It refuses a session that brings MCP servers, so `mcpTools: false` is what lets a chat start at all.
 * - It never asks before a tool runs, so the engine starts it only in a chat with full access.
 * @consumers `BUILTIN_HARNESS_MANIFESTS`
 */
export const JOUZU_MANIFEST: z.input<typeof harnessManifestSchema> = {
  manifestVersion: 1,
  harnessId: 'jouzu',
  displayName: 'Jouzu',
  vendorDocsUrl: 'https://github.com/shisa-ai/jouzu/blob/main/docs/acp.md',
  productIdentity: 'Shisa AI Jouzu Official CLI (ACP stdio)',
  // ACP came with 0.2.4. Since 0.2.7 a stopped message can't run later, and a new chat starts on the user's own model.
  minimumVersion: '0.2.7',
  executableCandidates: {
    win32: ['jouzu.cmd', 'jouzu.exe', 'jouzu'],
    wsl: ['jouzu'],
  },
  acpArgs: ['acp'],
  // A user who limits which files Jouzu may change keeps that limit here.
  envAllowlist: ['JOUZU_SANDBOX', 'JOUZU_SANDBOX_APPROVAL'],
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
    nativeApprovals: false,
    mcpTools: false,
  },
  certification: {
    state: 'unavailable',
    blocker: 'uncertified_build',
    verifiedVersion: null,
    capabilityTestDate: null,
  },
  sessionConfig: { model: 'model' },
};
