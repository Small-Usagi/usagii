const EXPLICIT_GIT_WORKTREE =
  /^git[ \t]+-C[ \t]+(?:"([^"]+)"|'([^']+)'|([^ \t"']+))[ \t]+(?:merge|rebase|commit|push|checkout|switch|branch|cherry-pick)(?:[ \t]|$)/;

/** The worktree a Git command names with `-C`, or `undefined` when it is not plain to see. */
export function gitCommandWorktree(command: string): string | undefined {
  // Tool activity has no cwd. Accept only one simple Git command with a literal absolute -C.
  if (/[&|;<>`$%!*?^()[\]\r\n]/.test(command)) return undefined;
  const match = EXPLICIT_GIT_WORKTREE.exec(command.trim());
  const path = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!path || !/^(?:[A-Za-z]:\/|\/)/.test(path) || path.includes('\\')) return undefined;
  return path.replace(/\/+$/, '') || '/';
}
