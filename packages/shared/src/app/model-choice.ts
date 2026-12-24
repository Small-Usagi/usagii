import { z } from 'zod';
import { reasoningEffortSchema } from '../model-controls';

/**
 * One saved "harness + model + effort" choice, as `HarnessModelField` edits it. Use it as a field of a settings
 * document. `providerId: null` is the harness's own sign-in, `modelId: null` the harness's default model.
 */
export const harnessModelChoiceSchema = z.strictObject({
  harnessId: z.string().min(1).max(128),
  providerId: z.string().min(1).max(128).nullable(),
  modelId: z.string().min(1).max(256).nullable(),
  effort: reasoningEffortSchema,
});
export type HarnessModelChoice = z.infer<typeof harnessModelChoiceSchema>;
