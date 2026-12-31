/** A built-in provider that takes a key and speaks OpenAI's Chat Completions. */
export const keyProvider = <T extends object>(provider: T) => ({
  ...provider,
  kind: 'builtin',
  compatibility: 'openai-compatible',
  accessMode: 'api_key',
  enabled: false,
  available: true,
  unavailableReason: null,
  apiStyle: 'openai',
  updatedAt: 0,
});
