import type { SubagentToolPolicy, UsagiiCanonicalToolId } from '@usagii/shared';

/** What Claude Code calls Usagii's tools. Checks run as commands there, so they have no name of their own. */
const CLAUDE_TOOLS: Partial<Record<UsagiiCanonicalToolId, readonly string[]>> = {
  read_file: ['Read'],
  list_files: ['Glob', 'LS'],
  grep_search: ['Grep'],
  web_fetch: ['WebFetch', 'WebSearch'],
  write_file: ['Write'],
  edit_file: ['Edit', 'MultiEdit', 'NotebookEdit'],
  run_command: ['Bash', 'PowerShell'],
};

/**
 * @primitive claudeToolRules
 * @invariants The session `_meta` that makes Claude Code hold tool rules itself. It runs harmless commands (`echo`)
 * without asking its client, so Usagii alone would never see them. Only `deny` and `ask` are passed; `allow` stays
 * with Usagii's own approvals, which know the chat's permissions. `asksEveryTime` (permission `always`) asks for every
 * tool that is not denied, reads included. `undefined` for other harnesses and without rules.
 * @consumers `DurableChatService` (the agent of a turn, subagent roles)
 */
export function claudeToolRules(
  harnessId: string,
  policies: Readonly<Record<string, SubagentToolPolicy>> | undefined,
  asksEveryTime = false,
): Readonly<Record<string, unknown>> | undefined {
  if (harnessId !== 'claude-code') return undefined;
  const named = (policy: SubagentToolPolicy): string[] =>
    Object.entries(policies ?? {}).flatMap(([id, own]) =>
      own === policy ? (CLAUDE_TOOLS[id as UsagiiCanonicalToolId] ?? []) : [],
    );
  const deny = named('deny');
  const ask = asksEveryTime
    ? Object.values(CLAUDE_TOOLS)
        .flat()
        .filter((tool) => !deny.includes(tool))
    : named('ask');
  if (deny.length + ask.length === 0) return undefined;
  return { claudeCode: { options: { settings: { permissions: { deny, ask } } } } };
}
