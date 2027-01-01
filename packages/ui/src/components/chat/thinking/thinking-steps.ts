import type { ToolOutputRef } from '@usagii/shared';
import type { HydratedActivity } from '../../../lib/chat-session';
import { type ToolAction, titleTarget, toolAction } from './tool-action';

export interface ThinkingChip {
  readonly label: string;
  readonly detail: string;
}

export type StepKind = 'search' | 'read' | 'execute' | 'edit' | 'other';

export interface ThinkingStep {
  readonly id: string;
  readonly kind: StepKind;
  readonly state: 'past' | 'current' | 'failed';
  readonly failed: boolean;
  readonly text?: string;
  readonly detail?: string;
  readonly value?: string;
  readonly action?: ToolAction;
  /** What the call works on: a file, pattern, page or command. Missing while that is unknown. */
  readonly target?: string;
  /** The folder a search looks in, when that folder is known. */
  readonly place?: string;
  /** Full workspace-relative file path when the step targets a single file (read/edit). */
  readonly filePath?: string;
  /** Every distinct file path touched by an edit step, in encounter order. */
  readonly paths?: readonly string[];
  readonly description?: string;
  readonly count?: number;
  readonly toolCallCount?: number;
  readonly durationMs?: number;
  /** When the first tool of the step began. */
  readonly startedAt?: number;
  readonly chips: readonly ThinkingChip[];
  readonly summary?: string;
  /** Full inline tool output, when persisted (display-only; rendering still uses `summary`). */
  readonly fullOutput?: string;
  /** Large-output blob reference for lazy fetch on expand; rendering still uses `summary`. */
  readonly outputRef?: ToolOutputRef;
  /**
   * Every grouped tool's large-output blob reference, deduped by digest in
   * encounter order. `outputRef` remains the first entry for backward compat.
   */
  readonly outputRefs?: readonly ToolOutputRef[];
  readonly exitCode?: number;
}

const CHIP_LIMIT = 4;
export function visibleThinkingChips(chips: readonly ThinkingChip[], expanded: boolean) {
  return expanded
    ? { chips, more: 0 }
    : { chips: chips.slice(0, CHIP_LIMIT), more: Math.max(0, chips.length - CHIP_LIMIT) };
}

const GENERIC_EXECUTE_TITLES = new Set([
  'shell',
  'bash',
  'sh',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
  'execute',
  'run',
]);

function isGenericExecuteTitle(title: string | undefined): boolean {
  if (!title) return true;
  return GENERIC_EXECUTE_TITLES.has(title.trim().toLowerCase());
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

function urlLabel(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
    }
  } catch {
    // Not every harness emits an absolute URL.
  }
  return value;
}

export type ToolActivity = Extract<HydratedActivity, { kind: 'tool' }>;
const toolKind = (tool: ToolActivity) =>
  tool.toolKind === 'fetch' || tool.toolKind === 'search'
    ? 'search'
    : tool.toolKind === 'read' || tool.toolKind === 'execute' || tool.toolKind === 'edit'
      ? tool.toolKind
      : 'other';

const working = (tool: ToolActivity): boolean =>
  // Pending: announced but not started, e.g. waiting for a permission.
  tool.status === 'in_progress' || tool.status === 'pending';

/** One step per tool call, except back-to-back reads and back-to-back searches, which share one. */
export function mapToolSteps(activity: readonly ToolActivity[], live: boolean): ThinkingStep[] {
  const steps: ThinkingStep[] = [];
  let tools: ToolActivity[] = [];
  function flushTools() {
    const first = tools[0];
    if (!first) return;
    const kind = toolKind(first);
    const outputs = tools.filter(
      (tool) =>
        !['search', 'fetch', 'read', 'think'].includes(tool.toolKind) &&
        (tool.summary || tool.fullOutput || tool.outputRef || tool.exitCode !== undefined),
    );
    const exitCode =
      outputs.find((tool) => tool.exitCode !== undefined)?.exitCode ??
      tools.find((tool) => tool.exitCode !== undefined)?.exitCode;
    const failed =
      tools.some((tool) => tool.status === 'failed') || (exitCode !== undefined && exitCode !== 0);
    const paths = [...new Set(tools.flatMap((tool) => tool.paths ?? []))];
    const sources = [
      ...new Set(
        tools.flatMap((tool) => [...(tool.query ? [tool.query] : []), ...(tool.urls ?? [])]),
      ),
    ];
    const chips =
      kind === 'search'
        ? sources.map((detail) => ({ label: urlLabel(detail), detail }))
        : kind === 'read'
          ? paths.map((detail) => ({ label: fileName(detail), detail }))
          : [];
    const value = kind === 'execute' ? first.command : kind === 'edit' ? paths[0] : undefined;
    const description =
      first.description?.trim() ||
      (kind === 'execute' && !isGenericExecuteTitle(first.title) && first.title.trim() !== value
        ? first.title.trim()
        : undefined);
    const summary = outputs
      .map((tool) => tool.summary)
      .filter(Boolean)
      .join('\n\n');
    const fullOutput = outputs
      .map((tool) => tool.fullOutput)
      .filter(Boolean)
      .join('\n\n');
    const outputRefs: ToolOutputRef[] = [];
    const seenDigests = new Set<string>();
    for (const tool of tools) {
      const ref = tool.outputRef;
      if (!ref || seenDigests.has(ref.digest)) continue;
      seenDigests.add(ref.digest);
      outputRefs.push(ref);
    }
    const outputRef = outputRefs[0];
    const fallbackTitles = [
      ...new Set(
        tools
          .filter((tool) => {
            if (kind === 'search') return !tool.query && !tool.urls?.length;
            if (kind === 'read') return !tool.paths?.length;
            return !value;
          })
          .map((tool) => tool.title),
      ),
    ];
    let firstTs: number | undefined;
    let lastTs: number | undefined;
    for (const tool of tools) {
      if (tool.createdAt !== undefined) {
        firstTs = firstTs === undefined ? tool.createdAt : Math.min(firstTs, tool.createdAt);
      }
      const endTs = tool.updatedAt ?? tool.createdAt;
      if (endTs !== undefined) {
        lastTs = lastTs === undefined ? endTs : Math.max(lastTs, endTs);
      }
    }
    const durationMs =
      firstTs !== undefined && lastTs !== undefined && lastTs > firstTs
        ? lastTs - firstTs
        : undefined;

    const action = toolAction(first);
    const runningTool = tools.find(working);
    const named = runningTool ? (runningTool.paths ?? []) : paths;
    const names = [...new Set(named.map(fileName))];
    const more = names.length - 2;
    const fileTarget =
      names.length === 0
        ? titleTarget(runningTool ?? first)
        : names.slice(0, 2).join(', ') + (more > 0 ? ` +${more}` : '');
    const target =
      action === 'execute'
        ? (description ?? value)?.replace(/^Run\s+/i, '')
        : action === 'webPage'
          ? first.urls?.[0]
            ? urlLabel(first.urls[0])
            : titleTarget(first)
          : action === 'webSearch' || action === 'searchText' || action === 'findFiles'
            ? (first.query ?? titleTarget(first))
            : action === 'read' || action === 'edit' || action === 'write'
              ? fileTarget
              : undefined;
    const root = paths[0];
    const place =
      action === 'searchText' && root && !/\.[^./\\]+$/.test(root) ? fileName(root) : undefined;
    steps.push({
      id: first.id,
      kind,
      action,
      ...(target ? { target } : {}),
      ...(place ? { place } : {}),
      state: live && tools.some(working) ? 'current' : failed ? 'failed' : 'past',
      failed,
      text: fallbackTitles.join(' · ') || undefined,
      value: kind === 'edit' && value ? fileName(value) : value,
      ...(paths[0] && (kind === 'edit' || (kind === 'read' && paths.length === 1))
        ? { filePath: paths[0] }
        : {}),
      ...(kind === 'edit' && paths.length > 0 ? { paths } : {}),
      description: description || undefined,
      count: kind === 'read' ? paths.length || undefined : undefined,
      toolCallCount: tools.length,
      durationMs,
      startedAt: firstTs,
      chips,
      summary: summary || undefined,
      ...(fullOutput ? { fullOutput } : {}),
      ...(outputRef ? { outputRef } : {}),
      ...(outputRefs.length > 0 ? { outputRefs } : {}),
      exitCode,
    });
    tools = [];
  }

  for (const tool of activity) {
    const kind = toolKind(tool);
    const first = tools[0];
    if (first && (kind !== 'read' || toolKind(first) !== kind)) flushTools();
    tools.push(tool);
  }
  flushTools();
  return steps;
}
