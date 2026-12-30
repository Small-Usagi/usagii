/**
 * Cloud providers with an address and credentials of the user's own. OpenCode connects to them
 * (`cloudHarness`), so Usagii keeps no key and calls none of these addresses.
 */
export const CLOUD_PROVIDERS = [
  {
    providerId: 'cloudflare-ai-gateway',
    displayName: 'Cloudflare AI Gateway',
    baseUrl: 'https://gateway.ai.cloudflare.com',
  },
  { providerId: 'azure', displayName: 'Azure', baseUrl: 'https://azure.microsoft.com' },
  { providerId: 'databricks', displayName: 'Databricks', baseUrl: 'https://www.databricks.com' },
  {
    providerId: 'bedrock',
    displayName: 'Amazon Bedrock',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
  },
  {
    providerId: 'vertex',
    displayName: 'Google Vertex AI',
    baseUrl: 'https://us-central1-aiplatform.googleapis.com',
  },
].map((provider) => ({
  ...provider,
  kind: 'builtin',
  compatibility: 'cloud-iam',
  modelsEndpoint: '/v1/models',
  accessMode: 'subscription',
  accountAlias: 'OpenCode',
  enabled: false,
  available: true,
  unavailableReason: null,
  apiStyle: 'openai',
  useWith: 'opencode',
  useWiths: ['opencode'],
  updatedAt: 0,
}));
