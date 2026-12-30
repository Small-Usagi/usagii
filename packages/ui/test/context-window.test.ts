import { expect, test } from 'bun:test';
import { BUILTIN_PROVIDER_MODELS, BUILTIN_PROVIDERS, type HarnessSummary } from '@usagii/shared';
import { DEFAULT_CONTEXT_WINDOW, selectedModelWindow } from '../src/lib/context-window';

const harness = {
  harnessId: 'opencode',
  displayName: 'OpenCode',
  availability: 'available',
  blocker: null,
  verifiedVersion: '1.0',
  enforceableReadOnly: false,
  isCustom: false,
  supportsModel: true,
  supportsEffort: false,
  customEndpointStyles: [],
  models: [],
} satisfies HarnessSummary;

test("an endpoint model is measured by its registry entry's window, else by the default", () => {
  const provider = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openai');
  const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openai');
  if (!provider || !seed) throw new Error('Missing OpenAI seed');
  const windowOf = (modelId: string): number =>
    selectedModelWindow(
      {
        harnesses: () => [harness],
        selectedHarnessId: () => 'opencode',
        modelId: () => modelId,
        providerId: () => 'openai',
      },
      {
        registry: () => [
          { ...seed, modelId: 'saved', contextWindow: 1_000_000 },
          { ...seed, modelId: 'listed', contextWindow: 400_000 },
        ],
        providers: () => [
          {
            ...provider,
            useWith: 'opencode',
            hasKey: true,
            models: [{ modelId: 'saved' }, { modelId: 'unknown' }],
          },
        ],
      },
    );
  expect(windowOf('saved')).toBe(1_000_000);
  expect(windowOf('listed')).toBe(400_000);
  expect(windowOf('unknown')).toBe(DEFAULT_CONTEXT_WINDOW);
});
