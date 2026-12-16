/**
 * @primitive GenUI engine barrel (`packages/engine/src/genui/`).
 * @invariants Re-exports only local deterministic parsing, frozen catalog compilation,
 * chunk-safe stream transformation, semantic tool bridging (incl. ACP MCP tier routing),
 * interaction coordination, pure ACP elicitation mapping, and MCP `ui://` sanitization. Zero
 * network/second-LLM calls and zero UI imports.
 * @consumers Context HandoffCompiler, Adapters, DurableChatService, EnginePipeServer, tests.
 */
export { parseMacroSpec, parsePartialMacroSpec } from './baml-sap';
export {
  assembleStaticSystemPrefix,
  buildGenUiMcpTools,
  compileGenerativeUiPrompt,
  compileGenUiCatalogBundle,
  type GenUiCatalogBundle,
  measureGenUiBundleTokens,
  type SemanticUiTool,
} from './catalog-compiler';
export {
  buildGenUiTurnEditPlan,
  extractQuotedBlockIds,
  type GenUiTurnEditPlan,
  isImplicitUiEditPrompt,
  type ResolvedOpenUiBlock,
  type ResolveEditTargetInput,
  sanitizeOpenUiSourceForEditContext,
} from './edit-mode';
export {
  compileQuestionCard,
  decodeCardAnswer,
  type ElicitationCard,
  type ElicitationOutcome,
  type ElicitationResponseShape,
  elicitationResponseFor,
  mapElicitationToCard,
  type NormalizedField,
  type NormalizedQuestion,
  normalizeElicitationSchema,
} from './elicitation-mapper';
export {
  type EphemeralSecretEntry,
  GenUiInteractionCoordinator,
  type GenUiInteractionCoordinatorOptions,
  type HandleInteractionOutcome,
  type PendingInteractiveMacro,
  redactSecretSubmission,
} from './interaction-coordinator';
export { extractMcpUiResource, normalizeMcpUiToolResult } from './mcp-ui-resource';
export {
  compileMockCatalogTail,
  detectMockIntent,
  MOCK_OPENUI_JSON_SCHEMA,
  OPENUI_EXTENDED_JSON_SCHEMA,
} from './mock-catalog';
export {
  appendGenUiPatchOps,
  extractCompletePatchLines,
  type MergeOpenUiPatchInput,
  type MergeOpenUiPatchResult,
  mergeOpenUiPatchSafe,
  splitGenUiPatchOpsForPersistence,
} from './openui-patch';
export { GENUI_SEMANTIC_TOOLS } from './semantic-tool-schemas';
export {
  type GenerativeUiEditTarget,
  GenerativeUiStreamTransformer,
  type GenerativeUiStreamTransformerOptions,
} from './stream-parser';
export {
  buildGenUiMacroPatch,
  type ExecuteSemanticToolInput,
  GENUI_SEMANTIC_TOOL_NAMES,
  type GenUiSemanticToolName,
  GenUiToolBridge,
  type GenUiToolBridgeOptions,
  resolveTurnGenUiBundle,
  resolveTurnGenUiRouting,
} from './tool-bridge';
