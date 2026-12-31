import { LEGACY_SUBAGENT_DIRECT_API_HARNESS_ID, SUBAGENT_INHERIT_HARNESS_ID } from '@usagii/shared';
import type { Migration } from '../migrations';

/** Roles on the chat's own agent. Their provider isn't used, but would count once they get an agent. */
const INHERITS: readonly unknown[] = [
  SUBAGENT_INHERIT_HARNESS_ID,
  LEGACY_SUBAGENT_DIRECT_API_HARNESS_ID,
];

/**
 * Agent and vendor that an import wrote per folder, where the vendor only meant the agent's own
 * sign-in. OpenCode files put the vendor in front of the model instead. Usagii's own files name a
 * provider only when they mean it, so they aren't here.
 */
const IMPORTED = [
  { folder: '.claude/agents/', harnessId: 'claude-code', vendor: 'anthropic' },
  { folder: '.gemini/agents/', harnessId: 'gemini-cli', vendor: 'google' },
  { folder: '.cursor/agents/', harnessId: 'cursor-agent', vendor: 'cursor' },
  { folder: '.opencode/agent/', harnessId: 'opencode', vendor: null },
] as const;

interface StoredRole {
  readonly harnessId?: unknown;
  readonly providerId?: unknown;
  readonly modelId?: unknown;
  readonly sourcePath?: unknown;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Migration v50: roles imported from agent files named the vendor (`anthropic`) when they meant the
 * agent's own sign-in, which now means only the vendor's API provider. Each keeps the account it
 * ran on: the API provider where that is on for the agent, else the sign-in (`default`). The database
 * that profiles share holds no providers, so roles there always go to the sign-in. The built-in roles
 * also named a vendor while they followed the chat's agent.
 */
export const m0050ImportedRoleSignIn: Migration = {
  version: 50,
  name: 'imported-role-sign-in',
  up(db) {
    const usable = new Set<string>();
    const providers = db
      .query<{ provider_id: string; use_with: string; use_withs_json: string }, []>(
        `SELECT provider_id, use_with, use_withs_json FROM provider_config
         WHERE enabled = 1 AND available = 1 AND access_mode IN ('api_key', 'local')`,
      )
      .all();
    for (const row of providers) {
      const many = parseJson(row.use_withs_json);
      const bindings = Array.isArray(many) && many.length > 0 ? many : [row.use_with];
      for (const harnessId of bindings) usable.add(JSON.stringify([row.provider_id, harnessId]));
    }
    const update = db.query(
      "UPDATE subagent_profiles SET provider_id = 'default', profile_json = ?2 WHERE profile_id = ?1",
    );
    const roles = db
      .query<{ profile_id: string; profile_json: string }, []>(
        'SELECT profile_id, profile_json FROM subagent_profiles',
      )
      .all();
    for (const row of roles) {
      const role = parseJson(row.profile_json) as StoredRole | null | undefined;
      if (typeof role?.harnessId !== 'string' || typeof role.providerId !== 'string') continue;
      const { harnessId, providerId, modelId, sourcePath } = role;
      const source = IMPORTED.find((entry) => String(sourcePath).startsWith(entry.folder));
      const imported =
        source?.harnessId === harnessId &&
        (source.vendor === providerId ||
          (!source.vendor && String(modelId).startsWith(`${providerId}/`))) &&
        !usable.has(JSON.stringify([providerId, harnessId]));
      const unused = INHERITS.includes(harnessId) && ['anthropic', 'openai'].includes(providerId);
      if (!imported && !unused) continue;
      update.run(row.profile_id, JSON.stringify({ ...role, providerId: 'default' }));
    }
  },
  down() {
    // Nothing to undo: older versions also read `default` as the agent's own sign-in.
  },
};
