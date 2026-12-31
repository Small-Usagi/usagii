import { readFileSync, writeFileSync } from 'node:fs';
import {
  BUILTIN_PROVIDERS,
  type HarnessModel,
  type ModelCapabilities,
  type ModelModality,
  modelModalitySchema,
  modelRouteRecordSchema,
  REASONING_EFFORTS,
} from '@usagii/shared';
import { z } from 'zod';

const SOURCE_URL = 'https://models.dev/api.json';
export const MODEL_FACTS_MAX_AGE_MS = 6 * 60 * 60_000;
/** After a failed download, so a lookup while offline doesn't wait for another one. */
const RETRY_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;
/** The vendors whose harnesses list models without saying what they can do. */
export type ModelVendor = 'anthropic' | 'openai';

/** The providers that models.dev knows under another id than Usagii. */
const MODELS_DEV_IDS: Readonly<Record<string, string>> = {
  muse: 'meta',
  'zai-coding': 'zai-coding-plan',
  moonshot: 'moonshotai',
  'kimi-coding': 'kimi-code-plan-global',
  fireworks: 'fireworks-ai',
  zhipu: 'zhipuai',
  nanogpt: 'nano-gpt',
  perplexity: 'perplexity-agent',
  wafer: 'wafer.ai',
  stepfun: 'stepfun-ai',
  'stepfun-cn': 'stepfun',
  'stepfun-step-plan': 'stepfun-ai-step-plan',
  'stepfun-step-plan-cn': 'stepfun-step-plan',
  'opencode-zen': 'opencode',
};
const sourceId = (providerId: string): string => MODELS_DEV_IDS[providerId] ?? providerId;
/** Everything else in the download is dropped. */
const KEPT_IDS: ReadonlySet<string> = new Set(
  BUILTIN_PROVIDERS.filter((provider) => provider.accessMode === 'api_key').map((provider) =>
    sourceId(provider.providerId),
  ),
);

const factSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  limit: z.object({ context: z.number().nonnegative(), output: z.number().nonnegative() }),
  tool_call: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }).optional(),
  reasoning_options: z
    .array(z.object({ type: z.string(), values: z.array(z.unknown()).optional() }))
    .optional(),
  /** Absent for a chat model. */
  type: z.string().optional(),
  status: z.string().optional(),
});
type Fact = z.infer<typeof factSchema>;
type Facts = Readonly<Record<string, readonly Fact[]>>;

export type ModelFact = Pick<
  HarnessModel,
  | 'contextWindow'
  | 'maxOutputTokens'
  | 'reasoningLevels'
  | 'inputModalities'
  | 'outputModalities'
  | 'toolCalls'
>;

/** A chat model a provider offers, as far as the public list knows. */
export interface ListedModel {
  readonly modelId: string;
  readonly displayName: string;
  readonly contextWindow: number | null;
  readonly capabilities: ModelCapabilities;
}

export interface ModelFactsOptions {
  /** Keeps the facts between starts, and for when there is no connection. */
  readonly file: string;
  readonly fetchFn?: (
    url: string,
    init: { readonly signal: AbortSignal; readonly headers: Record<string, string> },
  ) => Promise<Response>;
  readonly now?: () => number;
}

/**
 * @primitive ModelFacts
 * @invariants
 * - The public models.dev list: which chat models a provider offers, and per model its context size, reading, tools
 *   and effort levels. The request says nothing about the user; it runs at most every six hours, and once at start.
 * - Without an answer the last known facts stay; an unknown model has none, never a guess.
 * - Only names and abilities come from here. The address a key is sent to never does.
 * @consumers `HarnessModels`, `ModelLists`, `ModelListRefresher`
 */
export class ModelFacts {
  private facts: Facts = {};
  private at = Number.NEGATIVE_INFINITY;
  private triedAt = Number.NEGATIVE_INFINITY;
  private etag: string | undefined;
  private read = false;
  private loading: Promise<void> | undefined;
  private readonly now: () => number;

  constructor(private readonly options: ModelFactsOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Looks a model up by its id, else by its name ("Opus 5.6" is "Claude Opus 5.6"). */
  async lookUp(vendor: ModelVendor): Promise<(id: string, name: string) => ModelFact | undefined> {
    await this.ready();
    const facts = this.facts[vendor] ?? [];
    return (id, name) => {
      const fact =
        facts.find((entry) => entry.id === id) ??
        facts.find((entry) => plainName(entry.name) === plainName(name));
      return fact && toModelFact(fact);
    };
  }

  /** The chat models of a built-in provider that are still offered; empty when models.dev doesn't have it. */
  async list(providerId: string): Promise<readonly ListedModel[]> {
    await this.ready();
    return (this.facts[sourceId(providerId)] ?? []).flatMap((fact) =>
      (fact.type ?? 'chat') === 'chat' &&
      fact.status !== 'deprecated' &&
      (fact.modalities?.output.includes('text') ?? true) &&
      modelRouteRecordSchema.shape.modelId.safeParse(fact.id).success
        ? [toListedModel(fact)]
        : [],
    );
  }

  /** Downloads the list again when it is older than `maxAgeMs`. Never fails. */
  async refresh(maxAgeMs = MODEL_FACTS_MAX_AGE_MS): Promise<void> {
    this.readSaved();
    const now = this.now();
    if (!this.loading && now - this.at >= maxAgeMs && now - this.triedAt >= RETRY_MS) {
      this.triedAt = now;
      this.loading = this.load().finally(() => {
        this.loading = undefined;
      });
    }
    await this.loading;
  }

  /** Old facts are better than waiting for new ones; only the very first download is waited for. */
  private async ready(): Promise<void> {
    const fresh = this.refresh();
    if (Object.keys(this.facts).length === 0) await fresh;
  }

  private readSaved(): void {
    if (this.read) return;
    this.read = true;
    try {
      const saved = savedSchema.parse(JSON.parse(readFileSync(this.options.file, 'utf8')));
      this.facts = saved.providers;
      this.at = saved.at;
      this.etag = saved.etag;
    } catch {
      // Nothing saved yet, or by an older version.
    }
  }

  private async load(): Promise<void> {
    try {
      const response = await (this.options.fetchFn ?? fetch)(SOURCE_URL, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: this.etag ? { 'If-None-Match': this.etag } : {},
      });
      if (response.status !== 304) {
        if (!response.ok) return;
        const facts = readFacts(await response.json());
        if (Object.keys(facts).length === 0) return;
        this.facts = facts;
        this.etag = response.headers.get('etag') ?? undefined;
      }
      this.at = this.now();
      writeFileSync(
        this.options.file,
        JSON.stringify({ at: this.at, etag: this.etag, providers: this.facts }),
      );
    } catch {
      // Offline: a later check tries again.
    }
  }
}

const savedSchema = z.object({
  at: z.number(),
  etag: z.string().optional(),
  providers: z.record(z.string(), z.array(factSchema)),
});

function readFacts(raw: unknown): Facts {
  const providers = z.record(z.string(), z.unknown()).safeParse(raw);
  if (!providers.success) return {};
  return Object.fromEntries(
    Object.entries(providers.data).flatMap(([id, provider]) => {
      if (!KEPT_IDS.has(id)) return [];
      const models = z.object({ models: z.record(z.string(), z.unknown()) }).safeParse(provider);
      const facts = Object.values(models.data?.models ?? {}).flatMap((entry) => {
        const fact = factSchema.safeParse(entry);
        return fact.success ? [fact.data] : [];
      });
      return facts.length > 0 ? [[id, facts]] : [];
    }),
  );
}

const plainName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/\bclaude\b|\(latest\)/g, '')
    .replace(/[\s-]+/g, ' ')
    .trim();

/** 1000000 is "1M" and 400000 "400K". */
const sizeLabel = (tokens: number): string =>
  tokens % 1_000_000 === 0
    ? `${tokens / 1_000_000}M`
    : tokens % 1_000 === 0
      ? `${tokens / 1_000}K`
      : String(tokens);

const modalities = (list: readonly string[]): ModelModality[] =>
  list.flatMap((entry) => {
    const kind = modelModalitySchema.safeParse(entry);
    return kind.success ? [kind.data] : [];
  });

function toModelFact(fact: Fact): ModelFact {
  const offered = fact.reasoning_options?.find((option) => option.type === 'effort')?.values ?? [];
  return {
    ...(fact.limit.context > 0 ? { contextWindow: sizeLabel(fact.limit.context) } : {}),
    ...(fact.limit.output > 0 ? { maxOutputTokens: fact.limit.output } : {}),
    ...(fact.reasoning_options
      ? {
          reasoningLevels: REASONING_EFFORTS.filter((level) => level !== 'default').filter(
            (level) => offered.includes(level),
          ),
        }
      : {}),
    ...(fact.modalities
      ? {
          inputModalities: modalities(fact.modalities.input),
          outputModalities: modalities(fact.modalities.output),
        }
      : {}),
    ...(fact.tool_call === undefined ? {} : { toolCalls: fact.tool_call }),
  };
}

function toListedModel(fact: Fact): ListedModel {
  const known = toModelFact(fact);
  const levels = known.reasoningLevels ?? [];
  const reads = known.inputModalities ?? [];
  return {
    modelId: fact.id,
    displayName: fact.name.slice(0, 128),
    contextWindow: fact.limit.context > 0 ? Math.round(fact.limit.context) : null,
    capabilities: {
      images: reads.includes('image') ? 'supported' : 'unknown',
      tools: fact.tool_call ? 'supported' : 'unknown',
      reasoningEffort:
        levels.length > 0 ? 'supported' : fact.reasoning === false ? 'unsupported' : 'unknown',
      cacheControl: 'unknown',
      ...(fact.limit.output > 0 ? { maxOutputTokens: Math.round(fact.limit.output) } : {}),
      ...(levels.length > 0 ? { reasoningLevels: levels } : {}),
      ...(reads.length > 0 ? { inputModalities: reads } : {}),
    },
  };
}
