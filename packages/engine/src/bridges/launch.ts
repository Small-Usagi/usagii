import { resolve } from 'node:path';
import type { LaunchResolution } from '../acp/registry';

declare const USAGII_STANDALONE: boolean;

/** Starts this engine as the bridge; everything after it is Aider's program and arguments. */
export const AIDER_ACP_FLAG = '--aider-acp';

type Program = [path: string, args: readonly string[]];

/**
 * @primitive acpProgram
 * @invariants
 * - The program and arguments that speak ACP for a harness: its own, except for Aider, which has no ACP. Usagii's
 *   engine speaks it for Aider and runs `path` for every message.
 * - Only for a harness on this computer. One inside WSL is started as it is, so Aider's manifest names none there.
 * @consumers `launchProgram`, `probeInstalledHarnesses`
 */
export function acpProgram(harnessId: string, path: string, args: readonly string[]): Program {
  if (harnessId !== 'aider') return [path, args];
  const standalone = typeof USAGII_STANDALONE !== 'undefined' && USAGII_STANDALONE;
  return [
    process.execPath,
    [
      ...(standalone ? [] : [resolve(import.meta.dir, '../main.ts')]),
      AIDER_ACP_FLAG,
      path,
      ...args,
    ],
  ];
}

/** What a chat's launch starts. */
export function launchProgram(launch: LaunchResolution): Program {
  if (launch.wsl) return [launch.binaryPath, launch.args];
  return acpProgram(launch.manifest.harnessId, launch.binaryPath, launch.args);
}
