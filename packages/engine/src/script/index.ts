export {
  createScriptHostBindings,
  quoteShellSubstitution,
  type RgMatch,
  resolveJailedWorktreePath,
  type ScriptHostBindingSpec,
  type ScriptHostBindingsContext,
  type ScriptHostBindingsMap,
  ScriptHostError,
  type ScriptReadDeltaContext,
  type ShellRunResult,
} from './host-bindings';
export {
  discoverMacros,
  extractMacroDescription,
  type InlineScriptAgentEvent,
  MacroRunner,
  type MacroRunnerOptions,
  prependMacroRunsToPrompt,
  type RunMacroInput,
} from './macro-runner';
export {
  createRunScriptTool,
  RUN_SCRIPT_TOOL_NAME,
  RUN_SCRIPT_TOOL_SCHEMA,
  type RunScriptToolArgs,
  type RunScriptToolContext,
  runScriptToolArgsSchema,
} from './run-script-tool';
export {
  SCRIPT_INBOUND_TYPES,
  type ScriptInboundMessage,
  ScriptService,
} from './service';
export {
  createPsychoscriptVm,
  DEFAULT_COMPILE_CACHE_MAX_ENTRIES,
  DEFAULT_SCRIPT_MAX_HOST_CALLS,
  DEFAULT_SCRIPT_TIMEOUT_MS,
  type PsychoscriptVm,
  type PsychoscriptVmOptions,
  type ScriptExecuteInput,
  type ScriptExecuteResult,
} from './vm';
