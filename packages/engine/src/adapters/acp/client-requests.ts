import { z } from 'zod';
import type { AcpDialect } from '../../acp/dialects';
import { AcpAgentError } from '../../acp/transport/errors';

/** What a harness may send with its `fs/*` and `terminal/*` requests. */
export const fsReadSchema = z.object({
  sessionId: z.string().optional(),
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
});

export const fsWriteSchema = z.object({
  sessionId: z.string().optional(),
  path: z.string().min(1),
  content: z.string(),
});

export const termCreateSchema = z.looseObject({
  sessionId: z.string().optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  outputByteLimit: z.number().int().positive().optional(),
});

export const termIdSchema = z.object({
  sessionId: z.string().optional(),
  terminalId: z.string().min(1),
});

/** Separates `session/new` extras (including `systemPrompt`) from `session/resume`/`session/load` extras. */
export function buildOpenSessionExtras(
  promptPatch: Record<string, unknown>,
  sessionMeta: Record<string, unknown> | undefined,
): {
  readonly resumeExtras: Record<string, unknown>;
  readonly sessionExtras: Record<string, unknown>;
} {
  const resumeExtras = sessionMeta ? { _meta: sessionMeta } : {};
  return { resumeExtras, sessionExtras: { ...promptPatch, ...resumeExtras } };
}

/** Spills terminal output only after process exit so live polling does not persist ephemeral rows. */
export function shouldSpillTerminalOutput(
  hasSpiller: boolean,
  res: {
    readonly exitStatus?: { readonly exitCode?: number | null } | null;
    readonly output: string;
  },
): boolean {
  return (
    hasSpiller && res.exitStatus !== null && res.exitStatus !== undefined && res.output.length > 0
  );
}

/** Validates the numeric `protocolVersion` returned by an ACP `initialize` response. */
export function getProtocolVersionMismatch(initRes: unknown, expected: number): number | null {
  if (
    typeof initRes === 'object' &&
    initRes !== null &&
    'protocolVersion' in initRes &&
    typeof (initRes as { protocolVersion?: unknown }).protocolVersion === 'number' &&
    (initRes as { protocolVersion: number }).protocolVersion !== expected
  ) {
    return (initRes as { protocolVersion: number }).protocolVersion;
  }
  return null;
}

/** Builds the ACP `initialize` request payload with client capabilities. */
export function buildAcpInitializeParams(
  protocolVersion: number,
  hasElicitation: boolean,
  meta?: Readonly<Record<string, unknown>>,
) {
  return {
    protocolVersion,
    clientCapabilities: {
      fs: { readTextFile: true, writeTextFile: true },
      terminal: true,
      // Each elicitation mode must be listed explicitly (`{}` advertises nothing). Only `form`
      // is handled; without it Claude Code disables AskUserQuestion and OpenCode cancels.
      ...(hasElicitation ? { elicitation: { form: {} } } : {}),
      ...(meta ? { _meta: meta } : {}),
    },
    clientInfo: { name: 'usagii', version: '0.1.0' },
  };
}

/** Returns true only when the ACP `initialize` response explicitly advertises `mcpCapabilities.http: true`. */
export function supportsMcpHttp(initResult: unknown): boolean {
  if (typeof initResult !== 'object' || initResult === null) return false;
  const caps = (initResult as Record<string, unknown>).agentCapabilities;
  if (typeof caps !== 'object' || caps === null) return false;
  const mcp = (caps as Record<string, unknown>).mcpCapabilities;
  return typeof mcp === 'object' && mcp !== null && (mcp as Record<string, unknown>).http === true;
}

/** Returns true only when `initialize` advertises `agentCapabilities.promptCapabilities.image: true`. */
export function supportsImages(initResult: unknown): boolean {
  if (typeof initResult !== 'object' || initResult === null) return false;
  const caps = (initResult as Record<string, unknown>).agentCapabilities;
  if (typeof caps !== 'object' || caps === null) return false;
  const prompt = (caps as Record<string, unknown>).promptCapabilities;
  return (
    typeof prompt === 'object' &&
    prompt !== null &&
    (prompt as Record<string, unknown>).image === true
  );
}

/** CodeBuddy reports a failed request (such as an unavailable model) as a refusal with the error in `_meta`. */
export function refusalError(result: unknown): AcpAgentError | null {
  const reply = result as { stopReason?: unknown; _meta?: Record<string, unknown> } | null;
  const message = reply?._meta?.['codebuddy.ai/errorMessage'];
  return reply?.stopReason === 'refusal' && typeof message === 'string'
    ? new AcpAgentError(-32603, message)
    : null;
}

/** A `session/update` with its tool call in the shape every agent shares. */
export function normalizeWithDialect(dialect: AcpDialect, params: unknown): unknown {
  if (typeof params !== 'object' || params === null || !('update' in params)) return params;
  const { update } = params;
  if (typeof update !== 'object' || update === null) return params;
  const normalized = dialect.normalizeToolUpdate(update as Record<string, unknown>);
  return normalized === update ? params : { ...params, update: normalized };
}
