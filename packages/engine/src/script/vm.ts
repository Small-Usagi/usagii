import type { Database } from 'bun:sqlite';
import {
  INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES,
  INLINE_SCRIPT_SPILL_TOKEN_THRESHOLD,
  type ScriptTelemetry,
} from '@usagii/shared';
import { Host, type Json, Runtime } from 'psychoscript';

type CompiledScript = Extract<
  ReturnType<ReturnType<typeof Runtime.make>['compile']>,
  { readonly ok: true }
>['value'];

import { TokenCounter } from '../context/tokenizer';
import type { EphemeralArtifactStore } from '../db/ephemeral-artifact-store';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import { maybeSpillToolOutput } from '../tools/artifact-spiller';
import {
  type ScriptHostBindingSpec,
  type ScriptHostBindingsMap,
  ScriptHostError,
} from './host-bindings';

export const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;
export const DEFAULT_SCRIPT_MAX_HOST_CALLS = 32;
export const DEFAULT_COMPILE_CACHE_MAX_ENTRIES = 64;

export interface ScriptExecuteInput {
  readonly code: string;
  readonly threadId: string;
  readonly runId?: string;
  /** Tool/macro name used when spilling oversized outputs into FTS5. */
  readonly toolName?: string;
  /** Host capability bindings for this execution. */
  readonly bindings: ScriptHostBindingsMap;
  /** Optional read-only `input` global exposed to the script (e.g. `/macro:<name> <args>`). */
  readonly input?: string;
  /** Optional external abort signal (wired to composer Stop button). */
  readonly signal?: AbortSignal;
  /** Override default timeout (`30_000 ms`). */
  readonly timeoutMs?: number;
  /** Override default host call cap (`32`). */
  readonly maxHostCalls?: number;
  /** Override default output byte cap (`256 KB`). */
  readonly maxOutputBytes?: number;
  /** Override FTS5 spill threshold (`2,500` tokens). */
  readonly spillThresholdTokens?: number;
  /** Optional SQLite DB or ephemeral artifact store for >2,500-token FTS5 spilling. */
  readonly artifactDb?: Database;
  readonly artifactStore?: EphemeralArtifactStore;
}

export interface ScriptExecuteResult {
  readonly ok: boolean;
  readonly status: 'completed' | 'failed' | 'aborted';
  /** Secret-masked formatted output (JSON or text), bounded to `INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES`. */
  readonly output: string;
  /** Optional compact head/tail + `search_artifact` excerpt when spilled to FTS5. */
  readonly llmExcerpt?: string;
  readonly outputTruncated: boolean;
  readonly tokenCount: number;
  readonly maskedSecretCount: number;
  readonly telemetry: ScriptTelemetry;
  readonly errorMessage?: string;
  readonly cacheHit: boolean;
}

/**
 * Swappable VM driver interface so v1.1+ can plug in Anomaly's native Rust Psychoscript VM
 * or extend with `CodeModeRuntime` / `Host.durableFn` without changing callers.
 */
export interface PsychoscriptVm {
  execute(input: ScriptExecuteInput): Promise<ScriptExecuteResult>;
  clearCache(): void;
  readonly cacheSize: () => number;
}

export interface PsychoscriptVmOptions {
  readonly defaultTimeoutMs?: number;
  readonly defaultMaxHostCalls?: number;
  readonly defaultMaxOutputBytes?: number;
  readonly compileCacheMaxEntries?: number;
  readonly tokenCounter?: TokenCounter;
}

function isBindingSpec(value: unknown): value is ScriptHostBindingSpec {
  return (
    typeof value === 'object' &&
    value !== null &&
    'handler' in value &&
    typeof (value as { handler: unknown }).handler === 'function' &&
    'type' in value
  );
}

/** Strips `Host.functionMarker` sentinels so marked closures serialize cleanly without leaking. */
function stripFunctionMarkers(value: unknown): unknown {
  if (value === Host.functionMarker) return '[Function]';
  if (Array.isArray(value)) return value.map(stripFunctionMarkers);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = stripFunctionMarkers(v);
    }
    return out;
  }
  return value;
}

function serializeScriptValue(value: unknown, logs: readonly string[] | undefined): string {
  const sanitized = stripFunctionMarkers(value);
  let body = '';
  if (sanitized !== undefined) {
    if (typeof sanitized === 'string') {
      body = sanitized;
    } else {
      try {
        body = JSON.stringify(sanitized, null, 2);
      } catch {
        body = String(sanitized);
      }
    }
  }
  if (logs && logs.length > 0) {
    const logBlock = logs.join('\n');
    return body.length > 0 ? `${logBlock}\n${body}` : logBlock;
  }
  return body;
}

function clampUtf8Bytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  const buf = Buffer.from(text, 'utf8').subarray(0, maxBytes);
  return { text: buf.toString('utf8'), truncated: true };
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name: unknown }).name) : '';
  const msg = 'message' in err ? String((err as { message: unknown }).message) : '';
  return name === 'AbortError' || msg.includes('Interrupted') || msg.includes('Abort');
}

/**
 * @primitive PsychoscriptVm
 * @invariants
 * - Strictly isolates all `psychoscript` (`anomalyco/psychoscript`) imports inside
 *   `packages/engine/src/script/vm.ts` behind the swappable `PsychoscriptVm` interface.
 * - Zero ambient OS/network globals (`process`, `fs`, `fetch`, `Bun`, timers); exposes only
 *   the caller-supplied capability bindings and optional read-only `input` string.
 * - Caches compiled `Script` bytecode in an LRU keyed by `Bun.hash(code)`.
 * - Enforces `timeoutMs` (default `30_000`), `maxHostCalls` (default `32`), `maxOutputBytes`,
 *   `translate: { functions: "mark" }` (`Host.functionMarker`), and `AbortSignal` interruption.
 * - Observes every host call via `Host.observe` to separate `vmDurationMs` vs `hostIoDurationMs`.
 * - Runs `maskSecretsWithPlaceholders` on every serialized return value and error message, and
 *   spills `> 2,500`-token outputs via `maybeSpillToolOutput` into ephemeral FTS5 storage.
 * @consumers `MacroRunner`, `createRunScriptTool` (dormant — not yet wired into production engine/UI), `packages/engine/test/psychoscript-vm.integration.test.ts`
 */
export function createPsychoscriptVm(options: PsychoscriptVmOptions = {}): PsychoscriptVm {
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
  const defaultMaxHostCalls = options.defaultMaxHostCalls ?? DEFAULT_SCRIPT_MAX_HOST_CALLS;
  const defaultMaxOutputBytes = options.defaultMaxOutputBytes ?? INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES;
  const compileCacheMax = options.compileCacheMaxEntries ?? DEFAULT_COMPILE_CACHE_MAX_ENTRIES;
  const tokenCounter = options.tokenCounter ?? new TokenCounter();

  // Compiler runtime used purely for `compile(code)` caching across runs.
  const compilerRuntime = Runtime.make({ engine: 'jsc' });
  const compileCache = new Map<string, CompiledScript>();

  const getOrCompile = (
    code: string,
  ):
    | { readonly ok: true; readonly script: CompiledScript; readonly cacheHit: boolean }
    | { readonly ok: false; readonly errorMessage: string } => {
    const key = String(Bun.hash(code));
    const cached = compileCache.get(key);
    if (cached) {
      compileCache.delete(key);
      compileCache.set(key, cached);
      return { ok: true, script: cached, cacheHit: true };
    }
    const compiled = compilerRuntime.compile(code);
    if (!compiled.ok) {
      return { ok: false, errorMessage: compiled.error.message };
    }
    compileCache.set(key, compiled.value);
    while (compileCache.size > compileCacheMax) {
      const oldest = compileCache.keys().next().value;
      if (oldest === undefined) break;
      compileCache.delete(oldest);
    }
    return { ok: true, script: compiled.value, cacheHit: false };
  };

  return {
    cacheSize: () => compileCache.size,
    clearCache: () => {
      compileCache.clear();
    },

    async execute(input: ScriptExecuteInput): Promise<ScriptExecuteResult> {
      const timeoutMs = input.timeoutMs ?? defaultTimeoutMs;
      const maxHostCalls = input.maxHostCalls ?? defaultMaxHostCalls;
      const maxOutputBytes = input.maxOutputBytes ?? defaultMaxOutputBytes;
      const spillThresholdTokens =
        input.spillThresholdTokens ?? INLINE_SCRIPT_SPILL_TOKEN_THRESHOLD;

      const MAX_ERROR_MESSAGE_CHARS = 1024;
      const clampErrorMessage = (text: string): string =>
        text.length <= MAX_ERROR_MESSAGE_CHARS
          ? text
          : `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 1)}…`;

      const compiled = getOrCompile(input.code);
      if (!compiled.ok) {
        const maskedErr = maskSecretsWithPlaceholders(compiled.errorMessage);
        return {
          ok: false,
          status: 'failed',
          output: '',
          outputTruncated: false,
          tokenCount: 0,
          maskedSecretCount: maskedErr.findings.length,
          telemetry: {
            vmDurationMs: 0,
            hostIoDurationMs: 0,
            hostCallCount: 0,
            spilledArtifactId: null,
          },
          errorMessage: clampErrorMessage(maskedErr.text),
          cacheHit: false,
        };
      }

      let hostCallCount = 0;
      let hostIoDurationMs = 0;
      const callStarts = new Map<string, number>();

      const observeHooks = {
        before(call: { readonly key: string }) {
          if (hostCallCount >= maxHostCalls) {
            throw Host.fail(
              'max_host_calls',
              `Exceeded maximum host calls (${maxHostCalls}) in a single script run.`,
              ['Batch work or reduce host invocations per script.'],
            );
          }
          hostCallCount += 1;
          callStarts.set(call.key, performance.now());
        },
        after(call: { readonly key: string }) {
          const started = callStarts.get(call.key);
          if (started !== undefined) {
            callStarts.delete(call.key);
            hostIoDurationMs += Math.max(0, performance.now() - started);
          }
        },
      };

      const wrapSpec = (
        spec: ScriptHostBindingSpec,
        observe = true,
      ): ReturnType<typeof Host.fn> => {
        const wrappedProps = spec.properties
          ? Object.fromEntries(
              Object.entries(spec.properties).map(([k, child]) => [k, wrapSpec(child, false)]),
            )
          : undefined;

        const invoke = (args: readonly unknown[], call: { readonly signal: AbortSignal }) => {
          const runHandler = () => spec.handler(args, call.signal);
          if (spec.type === 'sync-thenable') {
            try {
              return runHandler();
            } catch (err) {
              if (err instanceof ScriptHostError) {
                throw Host.fail(err.code, err.message, err.suggestions);
              }
              throw err;
            }
          }
          return Promise.resolve()
            .then(runHandler)
            .catch((err) => {
              if (err instanceof ScriptHostError) {
                throw Host.fail(err.code, err.message, err.suggestions);
              }
              throw err;
            });
        };

        const hostFn = Host.fn(
          invoke,
          spec.type === 'async'
            ? { type: 'async', ...(wrappedProps ? { properties: wrappedProps } : {}) }
            : { type: 'sync-thenable', ...(wrappedProps ? { properties: wrappedProps } : {}) },
        );
        return observe ? Host.observe(hostFn, observeHooks) : hostFn;
      };

      const buildGlobals = (): Record<string, unknown> => {
        const globals: Record<string, unknown> = {};
        for (const [name, entry] of Object.entries(input.bindings)) {
          if (isBindingSpec(entry)) {
            globals[name] = wrapSpec(entry);
          } else {
            const ns: Record<string, unknown> = {};
            for (const [methodName, methodSpec] of Object.entries(entry)) {
              ns[methodName] = wrapSpec(methodSpec);
            }
            globals[name] = ns;
          }
        }
        return globals;
      };

      const runtime = Runtime.make({
        engine: 'jsc',
        globals: () => buildGlobals(),
        limits: {
          timeoutMs,
          maxOutputBytes,
        },
        translate: {
          functions: 'mark',
        },
      });

      const startedAt = performance.now();
      const programBindings: Readonly<Record<string, Json>> | undefined =
        input.input !== undefined ? { input: input.input } : undefined;

      try {
        const result = await runtime.execute(compiled.script, {
          signal: input.signal,
          ...(programBindings ? { bindings: programBindings } : {}),
          ...(input.runId ? { runId: input.runId } : {}),
        });
        const totalDurationMs = Math.max(0, performance.now() - startedAt);
        const vmDurationMs = Math.max(
          0,
          Math.round((totalDurationMs - hostIoDurationMs) * 100) / 100,
        );
        const roundedHostIoMs = Math.round(hostIoDurationMs * 100) / 100;

        if (!result.ok) {
          const maskedErr = maskSecretsWithPlaceholders(result.error.message);
          const rawLogs = result.logs?.join('\n') ?? '';
          const maskedLogs = maskSecretsWithPlaceholders(rawLogs);
          const clamped = clampUtf8Bytes(maskedLogs.text, maxOutputBytes);
          const tokenCount = clamped.text.length > 0 ? tokenCounter.countTokens(clamped.text) : 0;
          return {
            ok: false,
            status: 'failed',
            output: clamped.text,
            outputTruncated: clamped.truncated || Boolean(result.truncated),
            tokenCount,
            maskedSecretCount: maskedErr.findings.length + maskedLogs.findings.length,
            telemetry: {
              vmDurationMs,
              hostIoDurationMs: roundedHostIoMs,
              hostCallCount,
              spilledArtifactId: null,
            },
            errorMessage: clampErrorMessage(maskedErr.text),
            cacheHit: compiled.cacheHit,
          };
        }

        const rawOutput = serializeScriptValue(result.value, result.logs);
        const maskedOut = maskSecretsWithPlaceholders(rawOutput);
        const tokenCount = maskedOut.text.length > 0 ? tokenCounter.countTokens(maskedOut.text) : 0;

        let llmExcerpt: string | undefined;
        let spilledArtifactId: string | null = null;
        if (tokenCount > spillThresholdTokens && (input.artifactDb || input.artifactStore)) {
          const spill = maybeSpillToolOutput({
            ...(input.artifactDb ? { db: input.artifactDb } : {}),
            ...(input.artifactStore ? { store: input.artifactStore } : {}),
            threadId: input.threadId,
            toolName: input.toolName ?? 'run_script',
            rawText: maskedOut.text,
            exitCode: 0,
            thresholdTokens: spillThresholdTokens,
            tokenCounter,
          });
          if (spill.spilled && spill.artifactId) {
            spilledArtifactId = spill.artifactId;
            llmExcerpt = spill.output;
          }
        }

        const clamped = clampUtf8Bytes(maskedOut.text, maxOutputBytes);
        return {
          ok: true,
          status: 'completed',
          output: clamped.text,
          ...(llmExcerpt !== undefined ? { llmExcerpt } : {}),
          outputTruncated: clamped.truncated || Boolean(result.truncated),
          tokenCount,
          maskedSecretCount: maskedOut.findings.length,
          telemetry: {
            vmDurationMs,
            hostIoDurationMs: roundedHostIoMs,
            hostCallCount,
            spilledArtifactId,
          },
          cacheHit: compiled.cacheHit,
        };
      } catch (err) {
        const totalDurationMs = Math.max(0, performance.now() - startedAt);
        const vmDurationMs = Math.max(
          0,
          Math.round((totalDurationMs - hostIoDurationMs) * 100) / 100,
        );
        const roundedHostIoMs = Math.round(hostIoDurationMs * 100) / 100;
        const aborted = Boolean(input.signal?.aborted) || isAbortLikeError(err);
        const rawMessage = err instanceof Error ? err.message : String(err);
        const maskedErr = maskSecretsWithPlaceholders(rawMessage);
        return {
          ok: false,
          status: aborted ? 'aborted' : 'failed',
          output: '',
          outputTruncated: false,
          tokenCount: 0,
          maskedSecretCount: maskedErr.findings.length,
          telemetry: {
            vmDurationMs,
            hostIoDurationMs: roundedHostIoMs,
            hostCallCount,
            spilledArtifactId: null,
          },
          errorMessage: aborted ? 'Script aborted by user.' : clampErrorMessage(maskedErr.text),
          cacheHit: compiled.cacheHit,
        };
      }
    },
  };
}
