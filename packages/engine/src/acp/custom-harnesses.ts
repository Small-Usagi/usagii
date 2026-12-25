import type { CustomAcpHarness } from '@usagii/shared';
import type { SqliteWorkerClient } from '../db/worker-client';
import { type ProbeHarnessesOptions, type ProbeOutcome, probeInstalledHarnesses } from './probe';
import type { HarnessRegistry } from './registry';

type HarnessDatabase = Pick<SqliteWorkerClient, 'acpOp'>;

/** Puts the harnesses the user added into the registry. Without the database the built-in ones still work. */
export async function loadCustomHarnesses(
  registry: HarnessRegistry,
  database: HarnessDatabase,
): Promise<void> {
  try {
    const saved = await database.acpOp<CustomAcpHarness[]>('listCustomHarnesses', undefined);
    for (const harness of saved) registry.upsertCustomHarness(harness);
  } catch (error) {
    console.error(
      `usagii-engine: custom harnesses not loaded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * @primitive checkHarnessesAtStart
 * @invariants The user's own harnesses are loaded before the check. One added to the registry later stays
 *   "unavailable", and so out of the model picker, until the next check.
 * @consumers Engine startup (`packages/engine/src/main.ts`)
 */
export async function checkHarnessesAtStart(
  registry: HarnessRegistry,
  database: HarnessDatabase,
  options?: ProbeHarnessesOptions,
): Promise<ProbeOutcome[]> {
  await loadCustomHarnesses(registry, database);
  return probeInstalledHarnesses(registry, options);
}
