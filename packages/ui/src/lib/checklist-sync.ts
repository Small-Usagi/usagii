import type { ChecklistSyncProposal } from '@usagii/shared';
import { type Accessor, createEffect } from 'solid-js';
import type { ToastTone } from '../components/primitives/shared';
import type { CatalogKey, CatalogParams } from '../i18n/types';
import type { SlashCommandRegistry } from '../registries/slashCommandRegistry';
import type { DailyDriverIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';
import { usagiiSlashGroup } from './usagii-commands';

export interface ChecklistSyncStore {
  readonly proposal: Accessor<ChecklistSyncProposal | null>;
  readonly busy: Accessor<boolean>;
  /** Compares the open session's checklist with its working tree. Changes nothing. */
  readonly propose: () => Promise<void>;
  /** Checks exactly the given items off. */
  readonly apply: (itemIds: readonly string[]) => Promise<void>;
  readonly dismiss: () => void;
}

/**
 * @primitive createChecklistSync
 * @invariants
 * - `/sync-checklist` (Sync to Diff) only proposes; items change solely through `apply` with the ids
 *   the person left selected, each guarded by the revision the proposal was made from.
 * - A proposal belongs to one session and closes when another one opens.
 * - The command is consumed by the composer and never reaches the agent as a prompt.
 * @consumers `AppShell.tsx`, `<ChecklistSyncCard />`
 */
export function createChecklistSync(options: {
  readonly ipc: Pick<DailyDriverIpc, 'syncChecklistToDiff' | 'applyChecklistSync'>;
  readonly registry: SlashCommandRegistry;
  readonly activeThreadId: Accessor<string | null>;
  readonly refreshChecklist: () => Promise<void>;
  readonly t: (key: CatalogKey, params?: CatalogParams) => string;
  readonly notify: (tone: ToastTone, message: string) => void;
}): ChecklistSyncStore {
  const { ipc, registry, activeThreadId, refreshChecklist, t, notify } = options;
  const [proposal, setProposal] = createSyncedSignal<ChecklistSyncProposal | null>(null);
  const [busy, setBusy] = createSyncedSignal(false);

  const propose = async (): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) {
      notify('info', t('checklistSync.noThread'));
      return;
    }
    if (busy()) return;
    setBusy(true);
    try {
      const reply = await ipc.syncChecklistToDiff(threadId);
      if (activeThreadId() !== threadId) return;
      const next = reply.proposal;
      if (
        next.items.length === 0 &&
        next.untrackedChanges.length === 0 &&
        next.docDriftHints.length === 0
      ) {
        setProposal(null);
        notify('info', t('checklistSync.nothing'));
        return;
      }
      setProposal(next);
    } catch {
      notify('error', t('checklistSync.failed'));
    } finally {
      setBusy(false);
    }
  };

  const apply = async (itemIds: readonly string[]): Promise<void> => {
    const current = proposal();
    if (!current?.turnId || busy()) return;
    const items = current.items
      .filter((item) => itemIds.includes(item.itemId))
      .map((item) => ({ itemId: item.itemId, expectedRevision: item.revision }));
    if (items.length === 0) return;
    setBusy(true);
    try {
      const result = await ipc.applyChecklistSync({
        threadId: current.threadId,
        turnId: current.turnId,
        items,
      });
      if (proposal() === current) setProposal(null);
      if (activeThreadId() === current.threadId) await refreshChecklist();
      if (result.stale.length > 0) {
        notify('warning', t('checklistSync.stale', { count: result.stale.length }));
      } else {
        notify('success', t('checklistSync.applied', { count: result.applied.length }));
      }
    } catch {
      notify('error', t('checklistSync.applyFailed'));
    } finally {
      setBusy(false);
    }
  };

  createEffect(activeThreadId, () => {
    setProposal(null);
  });
  createEffect(
    () => registry,
    (target) =>
      target.register({
        id: 'sync-checklist',
        command: 'sync-checklist',
        group: usagiiSlashGroup(t),
        glyph: '✓',
        description: () => t('slash.syncChecklist.description'),
        run: () => propose(),
      }),
  );

  return { proposal, busy, propose, apply, dismiss: () => setProposal(null) };
}
