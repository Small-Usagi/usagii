import type { GitHistoryRun } from './history';

/**
 * @primitive readIndexState
 * @invariants
 * - `indexVersion` is the SHA-256 of `HEAD` (or `UNBORN`), the porcelain v2 status and the raw staged
 *   diff. Clients send it back as `expectedIndexVersion`, so its bytes must not change.
 * - `status` is the very output the version was made from (`status --porcelain=v2 --branch -z`), so a
 *   caller that needs both runs the command once.
 * @consumers `GitService.computeIndexVersion`, `GitService.getStatus`
 */
export async function readIndexState(
  run: GitHistoryRun,
): Promise<{ readonly status: string; readonly indexVersion: string }> {
  const [status, cached, head] = await Promise.all([
    run(['status', '--porcelain=v2', '--branch', '-z']),
    run(['diff', '--cached', '--raw', '-z'], { allowNonZero: true }),
    run(['rev-parse', '--verify', 'HEAD'], { allowNonZero: true }),
  ]);
  const headMarker = head.exitCode === 0 ? head.stdout.trim() : 'UNBORN';
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(`${headMarker}\u0000${status.stdout}\u0000${cached.stdout}`);
  return { status: status.stdout, indexVersion: hasher.digest('hex') };
}
