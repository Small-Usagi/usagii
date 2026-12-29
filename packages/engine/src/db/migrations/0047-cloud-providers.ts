import type { Migration } from '../migrations';

/**
 * Migration v47: Amazon Bedrock and Google Vertex AI were listed but could not be used. OpenCode now
 * connects to them, so their stored rows become usable there. They stay switched off, as they were.
 */
export const m0047CloudProviders: Migration = {
  version: 47,
  name: 'cloud-providers',
  up(db) {
    db.run(
      `UPDATE provider_config
       SET access_mode = 'subscription', account_alias = 'OpenCode', available = 1,
           unavailable_reason = NULL, enabled = 0, use_with = 'opencode',
           use_withs_json = '["opencode"]'
       WHERE provider_id IN ('bedrock', 'vertex') AND kind = 'builtin'`,
    );
  },
  down(db) {
    db.run(
      `UPDATE provider_config
       SET access_mode = 'cloud_iam_unavailable', available = 0,
           unavailable_reason = 'auth_outside_policy', enabled = 0, use_with = '',
           use_withs_json = '[]'
       WHERE provider_id IN ('bedrock', 'vertex') AND kind = 'builtin'`,
    );
    db.run(
      "DELETE FROM provider_config WHERE provider_id IN ('azure', 'databricks', 'cloudflare-ai-gateway') AND kind = 'builtin'",
    );
  },
};
