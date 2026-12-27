import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  type HarnessManifest,
  type HarnessModel,
  harnessModelSchema,
  MAX_HARNESS_MODELS,
  modelIdSchema,
} from '@usagii/shared';
import { harnessEnv } from '../profiles/harness-accounts';
import type { ModelFacts, ModelVendor } from '../providers/model-facts';
import { JOUZU_NO_MODEL } from './dialects';
import { type AcpSessionOption, acpSessionOption } from './handshake';
import type { HarnessRegistry } from './registry';

/** Vendors add models without a new version of the harness, so an answer doesn't last forever. */
const MAX_AGE_MS = 10 * 60_000;
const TIMEOUT_MS = 30_000;
const VENDORS: Readonly<Record<string, ModelVendor>> = {
  'claude-code': 'anthropic',
  codex: 'openai',
};

export interface HarnessModelsOptions {
  readonly registry: HarnessRegistry;
  /** Remembers the lists, so they are right from the start next time. */
  readonly file: string;
  /** An empty folder the harness is started in. */
  readonly cwd: string;
  /** What each model can do, which the harness doesn't say. */
  readonly facts?: Pick<ModelFacts, 'lookUp'>;
  readonly now?: () => number;
  /** Test seam: asks a harness for the choices of one session option. */
  readonly ask?: (
    binaryPath: string,
    args: readonly string[],
    optionId: string,
    harnessId: string,
  ) => Promise<AcpSessionOption | null>;
}

/**
 * @primitive HarnessModels
 * @invariants
 * - The models of a harness that picks them through an ACP session option come from the harness itself: which ones
 *   exist depends on its version and on the account. The manifest's list is only the fallback before it answered.
 * - What a model can do comes from `ModelFacts`; a model it doesn't know keeps what the manifest says.
 * - Asks only harnesses that are ready to use, never sends a prompt, and never blocks a check or the engine start.
 * - A harness that doesn't answer keeps the list it had. `onChange` fires only when a list really changed.
 * @consumers `main.ts`, `ProviderRegistryService` (after every check)
 */
export class HarnessModels {
  onChange: (harnessId: string) => void = () => undefined;
  private readonly asked = new Map<string, { readonly copy: string; readonly at: number }>();
  private readonly saved: Record<string, readonly HarnessModel[]> = {};
  private readonly now: () => number;
  private readonly ask: NonNullable<HarnessModelsOptions['ask']>;
  private running: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: HarnessModelsOptions) {
    this.now = options.now ?? Date.now;
    this.ask =
      options.ask ??
      ((binaryPath, args, optionId, harnessId) => {
        mkdirSync(options.cwd, { recursive: true });
        const env = harnessEnv(process.env, harnessId);
        return acpSessionOption(
          { binaryPath, args, env, cwd: options.cwd, timeoutMs: TIMEOUT_MS },
          optionId,
        );
      });
    try {
      const saved: unknown = JSON.parse(readFileSync(options.file, 'utf8'));
      for (const [harnessId, raw] of Object.entries(saved ?? {})) {
        const models = harnessModelSchema.array().min(1).max(MAX_HARNESS_MODELS).safeParse(raw);
        if (!models.success) continue;
        this.saved[harnessId] = models.data;
        options.registry.setModels(harnessId, models.data);
      }
    } catch {
      // Nothing saved yet.
    }
  }

  /** Asks the harnesses that haven't been asked lately, or that are another copy now. */
  refresh(): void {
    for (const manifest of this.options.registry.list()) {
      const optionId = manifest.sessionConfig?.model;
      if (!optionId || manifest.certification.state !== 'available') continue;
      const launch = this.options.registry.resolveLaunchable(manifest.harnessId);
      const copy = `${launch.binaryPath} ${manifest.certification.verifiedVersion}`;
      const last = this.asked.get(manifest.harnessId);
      if (last?.copy === copy && this.now() - last.at < MAX_AGE_MS) continue;
      this.asked.set(manifest.harnessId, { copy, at: this.now() });
      this.running = Promise.all([
        this.running,
        this.ask(launch.binaryPath, launch.args, optionId, manifest.harnessId)
          .catch(() => null)
          .then(async (option) => {
            // No answer isn't remembered: the next check tries again.
            if (!option || !(await this.apply(manifest, option)))
              this.asked.delete(manifest.harnessId);
          }),
      ]);
    }
  }

  /** Resolves when everything asked so far has answered. */
  async settled(): Promise<void> {
    await this.running;
  }

  /** False when the harness listed nothing usable. */
  private async apply(manifest: HarnessManifest, option: AcpSessionOption): Promise<boolean> {
    const { harnessId } = manifest;
    const vendor = VENDORS[harnessId];
    const factOf = vendor ? await this.options.facts?.lookUp(vendor) : undefined;
    const known = this.options.registry.builtInModels(harnessId);
    // "Default" is Usagii's own choice of not choosing. A signed-out Jouzu lists only its placeholder.
    const choices = option.choices.filter(
      ({ value }, index, all) =>
        value !== 'default' &&
        value !== JOUZU_NO_MODEL &&
        modelIdSchema.safeParse(value).success &&
        all.findIndex((other) => other.value === value) === index,
    );
    const wanted = known.find((model) => model.default)?.modelId;
    const standard = choices.some(({ value }) => value === wanted) ? wanted : option.current;
    const models = choices.slice(0, MAX_HARNESS_MODELS).map(({ value, name }): HarnessModel => {
      const extra = known.find((model) => model.modelId === value);
      return {
        modelId: value,
        displayName: name.slice(0, 64),
        provider: extra?.provider ?? known[0]?.provider ?? manifest.displayName,
        ...(extra?.contextWindow ? { contextWindow: extra.contextWindow } : {}),
        ...(extra?.tag ? { tag: extra.tag } : {}),
        ...factOf?.(value, name),
        ...(extra?.uiTier ? { uiTier: extra.uiTier } : {}),
        ...(value === standard ? { default: true } : {}),
      };
    });
    if (models.length === 0) return false;
    if (JSON.stringify(models) === JSON.stringify(this.saved[harnessId])) return true;
    this.saved[harnessId] = models;
    this.options.registry.setModels(harnessId, models);
    try {
      writeFileSync(this.options.file, JSON.stringify(this.saved));
    } catch {
      // Only costs time: the next start asks again.
    }
    this.onChange(harnessId);
    return true;
  }
}
