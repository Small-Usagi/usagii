/**
 * @primitive DEFAULT_SUBAGENT_TOOLS
 * @invariants Default allowed tool lists and built-in role instructions shared by
 * `DEFAULT_SUBAGENT_PROFILES` (`packages/shared/src/subagents.ts`). Arrays are read-only
 * constants; individual role arrays are kept module-private so callers use
 * `DEFAULT_SUBAGENT_TOOLS.<role>`.
 * @consumers `packages/shared/src/subagents.ts`, `packages/engine/src/db/subagent-store.ts` (via `DEFAULT_SUBAGENT_PROFILES`)
 */
const EXPLORE_TOOLS = ['read_file', 'grep_search', 'list_files', 'ast_outline'] as const;
const IMPLEMENT_TOOLS = [
  'read_file',
  'write_file',
  'edit_file',
  'run_command',
  'grep_search',
] as const;
const REVIEW_TOOLS = ['read_file', 'grep_search', 'git_diff', 'git_log'] as const;
const VERIFY_TOOLS = ['read_file', 'run_tests', 'typecheck', 'grep_search'] as const;

export const REVIEW_SUBAGENT_INSTRUCTIONS = `# Review changes

1. Inspect the uncommitted changes with \`git_diff\` (and recent context with \`git_log\` if needed). Read new untracked files if referenced.
2. For each change, read enough of the surrounding code and its callers to know what it affects.
3. Look for, in this order: wrong results, crashes and unhandled errors, lost data, security holes, behavior that changed without being asked for, missing tests for new behavior.
4. Check a suspicion before you report it: follow the values through the code. Drop it if it does not hold.

Report only problems that matter, worst first. For each: the file and line, what goes wrong and when, and the smallest fix. Leave out style remarks a formatter would handle. If you found nothing, say so and name what you did not check.

Do not change any files.`;

export const DEFAULT_SUBAGENT_TOOLS = {
  explore: EXPLORE_TOOLS,
  implement: IMPLEMENT_TOOLS,
  review: REVIEW_TOOLS,
  verify: VERIFY_TOOLS,
} as const;
