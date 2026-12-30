import type { ModelRouteRecord, PlanAccess, ProviderRecord } from '@usagii/shared';
import type { ChatSession } from './chat-session';
import { catalogWithHarnessDefault, HARNESS_DEFAULT_MODEL, harnessTabs } from './model-catalog';

/** Last resort when neither a turn nor the selected model's catalog entry gives a window. */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Catalog windows are labels such as "200K", "1M" or "65536"; anything else is unknown. */
export function parseContextWindowLabel(label: string | number | undefined): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(
    String(label ?? '')
      .replace(/,/g, '')
      .trim(),
  );
  if (!match) return undefined;
  const unit = { k: 1_000, m: 1_000_000 }[match[2]?.toLowerCase() ?? ''] ?? 1;
  const count = Math.round(Number(match[1]) * unit);
  return count > 0 ? count : undefined;
}

/** The window of the model picked in the composer, for a chat whose turns have reported none. */
export function selectedModelWindow(
  session: Pick<ChatSession, 'harnesses' | 'selectedHarnessId' | 'modelId' | 'providerId'>,
  source: {
    readonly registry?: () => readonly ModelRouteRecord[];
    readonly providers?: () => readonly ProviderRecord[];
    readonly planAccess?: () => readonly PlanAccess[];
  },
): number {
  const harnesses = session.harnesses();
  const tab = harnessTabs(harnesses).find((entry) => entry.id === session.selectedHarnessId());
  const catalog = tab
    ? catalogWithHarnessDefault({
        tab,
        harnesses,
        models: source.registry?.() ?? [],
        providers: source.providers?.() ?? [],
        planAccess: source.planAccess?.() ?? [],
        defaultModelId: HARNESS_DEFAULT_MODEL,
        defaultLabel: '',
      })
    : [];
  const modelId =
    session.modelId() ?? (catalog.find((model) => model.default) ?? catalog[0])?.modelId;
  const model = catalog.find(
    (entry) => entry.modelId === modelId && (entry.providerId ?? null) === session.providerId(),
  );
  return (
    parseContextWindowLabel(model?.contextWindow ?? model?.windowSize) ?? DEFAULT_CONTEXT_WINDOW
  );
}
