import { providerBindingsOf } from '@usagii/shared';
import { MODEL_FACTS_MAX_AGE_MS, type ModelFacts } from './model-facts';
import type { ModelLists } from './model-lists';

const EVERY_MS = 6 * 60 * 60_000;
/** Looks this often who is due, so a list doesn't wait six more hours after the computer slept. */
const CHECK_MS = 5 * 60_000;
/** A failed list is tried again after this long, then after twice as long, up to `EVERY_MS`. */
const RETRY_MS = 15 * 60_000;
/** The keys arrive one by one after the start; they go out together. */
const SETTLE_MS = 3_000;
const AT_ONCE = 3;

export interface ModelListRefresherOptions {
  readonly lists: Pick<ModelLists, 'providers' | 'fetch'>;
  readonly facts?: Pick<ModelFacts, 'refresh'>;
  /** Some provider lists other models now. */
  readonly onChange: () => void;
  readonly now?: () => number;
  readonly settleMs?: number;
}

/**
 * @primitive ModelListRefresher
 * @invariants
 * - Reads the models of every provider that is switched on and connected: once its key arrives after the start, and
 *   then every six hours. Never blocks the start. Until a provider is connected nothing is asked for, models.dev included.
 * - A failure only shows in Settings when the user asks for the list there; it is tried again, less often each time,
 *   also while another list stands in for it.
 * - A key that arrives while the list for the old one is on its way has the list read again.
 * @consumers `registerProvidersFeature`
 */
export class ModelListRefresher {
  private readonly next = new Map<string, { readonly at: number; readonly failures: number }>();
  /** Got a key since their list was last asked for. */
  private readonly newKey = new Set<string>();
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval>;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private started = false;
  private disposed = false;

  constructor(private readonly options: ModelListRefresherOptions) {
    this.now = options.now ?? Date.now;
    this.timer = setInterval(() => void this.refresh(), CHECK_MS);
    this.timer.unref?.();
    this.soon();
  }

  /** A key arrived or changed. */
  keyArrived(providerId: string): void {
    this.next.delete(providerId);
    this.newKey.add(providerId);
    this.soon();
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    clearTimeout(this.settle);
  }

  private soon(): void {
    clearTimeout(this.settle);
    this.settle = setTimeout(() => void this.refresh(), this.options.settleMs ?? SETTLE_MS);
    this.settle.unref?.();
  }

  /** Reads every list that is due. Never fails; a second call goes after the first. */
  refresh(): Promise<void> {
    const run = (this.running ?? Promise.resolve())
      .then(() => this.readDue())
      .catch(() => undefined);
    this.running = run;
    return run;
  }

  private async readDue(): Promise<void> {
    const { lists, facts, onChange } = this.options;
    if (this.disposed) return;
    const due = (await lists.providers()).filter(
      (provider) =>
        provider.enabled &&
        provider.available &&
        // A local server counts once a harness uses it.
        (provider.hasKey ||
          (provider.accessMode === 'local' && providerBindingsOf(provider).length > 0)) &&
        (this.next.get(provider.providerId)?.at ?? 0) <= this.now(),
    );
    if (due.length === 0) return;
    await facts?.refresh(this.started ? MODEL_FACTS_MAX_AGE_MS : 0);
    this.started = true;
    let changed = false;
    const readNext = async (): Promise<void> => {
      for (let provider = due.shift(); provider && !this.disposed; provider = due.shift()) {
        const { providerId } = provider;
        const failures = this.next.get(providerId)?.failures ?? 0;
        this.newKey.delete(providerId);
        const diff = (await lists.fetch(providerId).catch(() => null))?.diff;
        if (diff?.ok) {
          changed ||= diff.added.length + diff.changed.length + diff.retired.length > 0;
        }
        if (this.newKey.has(providerId)) continue;
        if (diff?.ok && !diff.errorCode) {
          this.next.set(providerId, { at: this.now() + EVERY_MS, failures: 0 });
        } else {
          const wait = Math.min(RETRY_MS * 2 ** failures, EVERY_MS);
          this.next.set(providerId, { at: this.now() + wait, failures: failures + 1 });
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, readNext));
    if (changed && !this.disposed) onChange();
  }
}
