import type { Migration } from '../migrations';

// Frozen at authoring time; deliberately not imported from @usagii/shared so later allowlist edits
// cannot alter v39 history.
const OWN_HARNESS: readonly (readonly [providerId: string, harnessId: string])[] = [
  ['chatgpt-subscription', 'codex'],
  ['github-copilot', 'copilot-cli'],
];

/**
 * Migration v39: a plan may now be given to partner harnesses its vendor allows. Until this version
 * a stored partner id (saved before the single-harness rule) was ignored on read, so it would
 * silently switch itself on after the upgrade. The plans that gained partners are reset to their
 * own harness, which is exactly how they behaved before. `enabled` and `updated_at` stay as they
 * are.
 *
 * A later migration must do the same for any plan that gains its first partner.
 *
 * `down` is a no-op: the previous build reads these rows the same way.
 */
export const m0039PlanHarnessBindings: Migration = {
  version: 39,
  name: 'plan-harness-bindings',
  up(db) {
    for (const [providerId, harnessId] of OWN_HARNESS) {
      db.run(
        `UPDATE provider_config SET use_with = ?2, use_withs_json = ?3
         WHERE provider_id = ?1 AND access_mode = 'subscription'`,
        [providerId, harnessId, JSON.stringify([harnessId])],
      );
    }
  },
  down() {
    // Data-only reset; the previous build ignored partner ids on these rows.
  },
};
