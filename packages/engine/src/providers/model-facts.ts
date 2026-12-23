import { readFileSync, writeFileSync } from 'node:fs';
import {
  type HarnessModel,
  type ModelModality,
  modelModalitySchema,
  REASONING_EFFORTS,
} from '@usagii/shared';
import { z } from 'zod';

const SOURCE_URL = 'https://models.dev/api.json';
const MAX_AGE_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 15_000;
/** The vendors whose harnesses list models without saying what they can do. */
const VENDORS = ['anthropic', 'openai'] as const;
export type ModelVendor = (typeof VENDORS)[number];

const factSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  limit: z.object({ context: z.number().nonnegative(), output: z.number().nonnegative() }),
  tool_call: z.boolean().optional(),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }).optional(),
  reasoning_options: z
    .array(z.looseObject({ type: z.string(), values: z.array(z.unknown()).optional() }))
    .optional(),
});
type Fact = z.infer<typeof factSchema>;
type Facts = Partial<Record<ModelVendor, readonly Fact[]>>;

export type ModelFact = Pick<
  HarnessModel,
  | 'contextWindow'
  | 'maxOutputTokens'
  | 'reasoningLevels'
  | 'inputModalities'
  | 'outputModalities'
  | 'toolCalls'
>;

export interface ModelFactsOptions {
  /** Keeps the facts for a day, and for when there is no connection. */
  readonly file: string;
  readonly fetchFn?: (url: string, init: { readonly signal: AbortSignal }) => Promise<Response>;
  readonly now?: () => number;
}

/**
 * @primitive ModelFacts
 * @invariants
 * - Context size, reading, tools and effort levels per model, from the public models.dev list. The request says
 *   nothing about the user; it runs at most once a day, and only when a harness listed its models.
 * - Without an answer the last known facts stay; an unknown model has none, never a guess.
 * @consumers `HarnessModels`
 */
export class ModelFacts {
  private facts: Facts = {};
  private at = Number.NEGATIVE_INFINITY;
  private loading: Promise<void> | undefined;
  private readonly now: () => number;

  constructor(private readonly options: ModelFactsOptions) {
    this.now = options.now ?? Date.now;
    try {
      const saved = JSON.parse(readFileSync(options.file, 'utf8')) as { at?: unknown };
      this.facts = readFacts(saved);
      if (typeof saved.at === 'number') this.at = saved.at;
    } catch {
      // Nothing saved yet.
    }
  }

  /** Looks a model up by its id, else by its name ("Opus 5.6" is "Claude Opus 5.6"). */
  async lookUp(vendor: ModelVendor): Promise<(id: string, name: string) => ModelFact | undefined> {
    if (this.now() - this.at >= MAX_AGE_MS) {
      this.loading ??= this.load().finally(() => {
        this.loading = undefined;
      });
      await this.loading;
    }
    const facts = this.facts[vendor] ?? [];
    return (id, name) => {
      const fact =
        facts.find((entry) => entry.id === id) ??
        facts.find((entry) => plainName(entry.name) === plainName(name));
      return fact && toModelFact(fact);
    };
  }

  private async load(): Promise<void> {
    try {
      const response = await (this.options.fetchFn ?? fetch)(SOURCE_URL, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return;
      const raw = (await response.json()) as Record<string, { models?: object } | undefined>;
      const facts = readFacts(
        Object.fromEntries(
          VENDORS.map((vendor) => [vendor, Object.values(raw[vendor]?.models ?? {})]),
        ),
      );
      if (Object.values(facts).every((list) => list.length === 0)) return;
      this.facts = facts;
      this.at = this.now();
      writeFileSync(this.options.file, JSON.stringify({ at: this.at, ...facts }));
    } catch {
      // Offline: the next check tries again.
    }
  }
}

function readFacts(raw: object): Facts {
  return Object.fromEntries(
    VENDORS.map((vendor) => {
      const list: unknown = Reflect.get(raw, vendor);
      return [
        vendor,
        (Array.isArray(list) ? list : []).flatMap((entry) => {
          const fact = factSchema.safeParse(entry);
          return fact.success ? [fact.data] : [];
        }),
      ];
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
