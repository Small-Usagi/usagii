import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { MutationKind } from '../../acp/worktree-broker';
import type { AcpPermissionToolCallShape } from '../../security/acp-permission-call';
import {
  canonicalPermissionToolName,
  hiddenCommands,
  isMutatingPermissionTool,
  type PermissionToolCall,
} from '../../security/permission-rules';

/**
 * A path as the file system spells it, so two spellings match exactly when they are one file: only the file system knows
 * whether `A.txt` is `a.txt`, and on Windows each folder can differ. What isn't there yet keeps its spelling.
 */
function realName(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realName(parent), basename(path));
  }
}

/** Names one command or one file, however its path is written. */
function callKey(kind: MutationKind | 'fs.read', worktreeRoot: string, subject: string): string {
  return `${kind}:${kind === 'terminal.exec' ? subject : realName(resolve(worktreeRoot, subject))}`;
}

interface CoveredCall {
  readonly key: string;
  readonly card: boolean;
}

/**
 * What a yes to a harness's request covers when Usagii is asked to do the same: one command or one file. Taken before
 * anyone answers, so a file swapped while they decide is asked about again. `card` marks a yes that only a card can
 * give: a rule or a chat-wide yes for a tool that is no file tool by name says nothing about writing this file.
 */
export function coveredCall(input: {
  readonly call: AcpPermissionToolCallShape;
  readonly permissionCall: PermissionToolCall;
  readonly toolKind: string;
  readonly worktreeRoot: string;
  readonly paths: readonly string[];
}): CoveredCall | null {
  const { permissionCall, toolKind, worktreeRoot, paths } = input;
  const command = (input.call.rawInput as { command?: unknown } | undefined)?.command;
  if (typeof command === 'string') {
    // Only when the command itself was checked: a yes to a tool's name is none to the same command in a terminal.
    const checked =
      canonicalPermissionToolName(permissionCall.toolName) === 'Bash' ||
      hiddenCommands(permissionCall).length > 0;
    return checked ? { key: callKey('terminal.exec', worktreeRoot, command), card: false } : null;
  }
  const [file] = paths;
  if (!file || paths.length > 1) return null;
  if (toolKind === 'read') return { key: callKey('fs.read', worktreeRoot, file), card: false };
  const writes = toolKind === 'other' && isMutatingPermissionTool(permissionCall.toolName);
  if (toolKind !== 'edit' && !writes) return null;
  const card = canonicalPermissionToolName(permissionCall.toolName) !== 'Edit';
  return { key: callKey('fs.write', worktreeRoot, file), card };
}

/**
 * @primitive ApprovedCalls: what a harness was allowed and Usagii hasn't been asked to do yet
 * @invariants
 * - A yes covers one command, one write or one read, and `take` uses it up.
 * - It is kept apart whether the person said yes to that very call or a rule, the mode or a chat-wide yes allowed it:
 *   only the first may stand in for an `ask`, and neither lifts a `deny` (the caller checks the rules again).
 * - What only a card can allow (`card` of `coveredCall`) is never kept without one.
 * @consumers `AcpAdapter` (`authorizeMutation`, `authorizeRuleGatedRead`, `session/request_permission`)
 */
export class ApprovedCalls {
  private readonly keys = new Map<string, boolean>();

  constructor(private readonly worktreeRoot: string) {}

  /** `answered`: the person said yes to this very call, rather than a rule, the mode or a chat-wide yes. */
  add(call: CoveredCall, answered: boolean): void {
    if (answered || !call.card) {
      this.keys.set(call.key, answered || this.keys.get(call.key) === true);
    }
  }

  /** Uses up the yes to this call: whether the person gave it, or undefined when there is none. */
  take(kind: MutationKind | 'fs.read', subject: string): boolean | undefined {
    const key = callKey(kind, this.worktreeRoot, subject);
    const answered = this.keys.get(key);
    this.keys.delete(key);
    return answered;
  }

  get size(): number {
    return this.keys.size;
  }

  clear(): void {
    this.keys.clear();
  }
}
