import type { HandoffSourceRow } from '../acp/handoff';
import type { SqliteWorkerClient } from '../db/worker-client';
import { computeAgentInstructionsKey } from './handoff-helpers';

const GIT_SHA_RE = /^[0-9a-fA-F]{7,64}$/;

/** Returns `sha` when it is a plausible git object name, else `null` (never stores junk). */
export function normalizeSha(sha: string | null | undefined): string | null {
  const trimmed = sha?.trim() ?? '';
  return GIT_SHA_RE.test(trimmed) ? trimmed : null;
}

/** Resolves the active source preset, instruction key, and skill paths for switch/preflight checks. */
export async function resolveSwitchSourceAgent(input: {
  readonly worker: SqliteWorkerClient;
  readonly principalId: string;
  readonly threadId: string;
  readonly allRows: readonly HandoffSourceRow[];
  readonly activePresetId?: string;
  readonly agentById: (
    id: string,
  ) => Promise<{ readonly id: string; readonly instructions: string }>;
}): Promise<{ presetId: string; instructionsKey: string; activeSkillPaths?: readonly string[] }> {
  const turnId = [...input.allRows]
    .reverse()
    .find((row) => row.kind === 'turn.started' && typeof row.turnId === 'string')?.turnId;
  const meta = turnId
    ? await input.worker
        .threadOp<{ readonly presetId?: string; readonly activeSkillPaths?: readonly string[] }>(
          'getTurnPromptMeta',
          { principalId: input.principalId, threadId: input.threadId, turnId },
        )
        .catch(() => null)
    : null;
  const presetId = meta?.presetId ?? input.activePresetId ?? 'builder';
  return {
    presetId,
    instructionsKey: computeAgentInstructionsKey(await input.agentById(presetId)),
    activeSkillPaths: meta?.activeSkillPaths,
  };
}

/** Loads AGENTS.md and active skill sections using the resolver hook or bounded file reads. */
export async function resolveStaticInstructionSections(input: {
  readonly worktreeRoot: string;
  readonly harnessId: string;
  readonly activeSkillPaths?: readonly string[];
  readonly resolveContextRules?: (args: {
    readonly worktreeRoot: string;
    readonly harnessId: string;
  }) => Promise<{ readonly rules: readonly string[]; readonly activeSkills: readonly string[] }>;
  readonly readBoundedText: (root: string, rel: string, maxBytes: number) => Promise<string | null>;
}): Promise<string> {
  if (input.resolveContextRules) {
    const resolved = await input
      .resolveContextRules({ worktreeRoot: input.worktreeRoot, harnessId: input.harnessId })
      .catch(() => ({ rules: [] as readonly string[], activeSkills: [] as readonly string[] }));
    return [...resolved.rules, ...resolved.activeSkills].join('\n\n');
  }
  const sections: string[] = [];
  const agents = await input.readBoundedText(input.worktreeRoot, 'AGENTS.md', 16_384);
  if (agents) sections.push(agents);
  for (const rel of input.activeSkillPaths ?? []) {
    const skill = await input.readBoundedText(input.worktreeRoot, rel, 16_384);
    if (skill) sections.push(skill);
  }
  return sections.join('\n\n');
}
