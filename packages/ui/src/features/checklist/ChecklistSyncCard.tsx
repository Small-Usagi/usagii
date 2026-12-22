import type { JSX } from '@solidjs/web';
import type { ChecklistSyncProposal } from '@usagii/shared';
import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { CheckboxRowList } from '../../primitives/controls/CheckboxRowList';
import { PillButton } from '../../primitives/controls/PillButton';
import { ListChecks } from '../../primitives/icon';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';

export const CHECKLIST_SYNC_BLOCK_KIND = 'checklist-sync';

export interface ChecklistSyncCardPayload {
  readonly proposal: ChecklistSyncProposal;
  readonly busy: boolean;
  /** Checks exactly these items off. */
  readonly onApply: (itemIds: readonly string[]) => void;
  /** Puts a reconcile request into the composer; never sends it. */
  readonly onAskAgent: (prompt: string) => void;
  readonly onDismiss: () => void;
}

/**
 * @feature ChecklistSyncCard (`'checklist-sync'` inline block)
 * @invariants
 * - A proposal, not a change: only `likely_completed` items start selected, and nothing is written
 *   until Apply Selected Updates is pressed.
 * - Every item shows its status and evidence; files no item covers and missing docs are listed apart.
 * - Mounted only through `<InlineBlockHost />`; controls are shared primitives.
 * @consumers `pages/ChatWorkspace.tsx`, `InlineBlockRegistry`
 */
export function ChecklistSyncCard(
  props: InlineBlockComponentProps<ChecklistSyncCardPayload>,
): JSX.Element {
  const t = usePrimitiveTranslate();
  // Memoized: a busy flip replaces the payload but keeps the same proposal, so the rows stay put.
  const proposal = createMemo(() => props.payload.proposal);
  const [selected, setSelected] = createSignal<readonly string[]>(
    untrack(() =>
      proposal()
        .items.filter((item) => item.status === 'likely_completed')
        .map((item) => item.itemId),
    ),
  );
  const statusText = (status: ChecklistSyncProposal['items'][number]['status']): string => {
    if (status === 'likely_completed') return t('checklistSync.status.likely');
    if (status === 'touched_needs_review') return t('checklistSync.status.review');
    return t('checklistSync.status.pending');
  };
  // One identity per proposal: rebuilding the rows would drop focus while the person is choosing.
  const options = createMemo(() =>
    proposal().items.map((item) => ({
      id: item.itemId,
      label: item.label,
      description: [statusText(item.status), ...item.evidence].join(' · '),
    })),
  );
  const verificationText = (): string => {
    if (proposal().verification === 'passed') return t('checklistSync.verification.passed');
    if (proposal().verification === 'failed') return t('checklistSync.verification.failed');
    return t('checklistSync.verification.none');
  };
  const askAgent = (): void => {
    const lines = [
      ...proposal().items.map((item) => `- ${item.label}: ${statusText(item.status)}`),
      ...proposal().untrackedChanges.map(
        (path) => `- ${t('checklistSync.untracked.line', { path })}`,
      ),
      ...proposal().docDriftHints.map((path) => `- ${t('checklistSync.docDrift.line', { path })}`),
    ];
    props.payload.onAskAgent(`${t('checklistSync.reconcilePrompt')}\n${lines.join('\n')}`);
  };
  const notes = (label: string, entries: readonly string[]): JSX.Element => (
    <Show when={entries.length > 0}>
      <div class="flex flex-col gap-1 text-caption text-fg-secondary">
        <span class="text-fg-muted">{label}</span>
        <ul class="m-0 p-0 list-none flex flex-col gap-1">
          <For each={entries}>{(entry) => <li class="font-code break-words">{entry}</li>}</For>
        </ul>
      </div>
    </Show>
  );

  return (
    <section
      class="ura-chat-column box-border rounded-panel bg-bg-elevated border border-solid border-border-subtle px-4 py-3 flex flex-col gap-3"
      aria-label={t('checklistSync.title')}
      data-checklist-sync={props.id}
    >
      <div class="flex items-center gap-2">
        <ListChecks class="stroke-icon w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <span class="flex-1 min-w-0 truncate text-caption font-heading text-fg-primary">
          {t('checklistSync.title')}
        </span>
        <span class="text-caption text-fg-muted shrink-0">{verificationText()}</span>
      </div>
      <div class="ura-checklist-sync-body smart-scroll flex flex-col gap-3">
        <Show
          when={proposal().items.length > 0}
          fallback={
            <span class="text-caption text-fg-secondary">{t('checklistSync.noItems')}</span>
          }
        >
          <CheckboxRowList
            label={t('checklistSync.itemsLabel')}
            disabled={props.payload.busy}
            value={selected()}
            onChange={(next) => setSelected([...next])}
            options={options()}
          />
        </Show>
        {notes(t('checklistSync.untracked.label'), proposal().untrackedChanges)}
        {notes(t('checklistSync.docDrift.label'), proposal().docDriftHints)}
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Show when={proposal().items.length > 0}>
          <PillButton
            variant="primary"
            size="sm"
            disabled={props.payload.busy || selected().length === 0}
            onClick={() => props.payload.onApply(selected())}
          >
            {t('checklistSync.apply')}
          </PillButton>
        </Show>
        <PillButton variant="secondary" size="sm" onClick={askAgent}>
          {t('checklistSync.askAgent')}
        </PillButton>
        <PillButton variant="ghost" size="sm" onClick={() => props.payload.onDismiss()}>
          {t('checklistSync.dismiss')}
        </PillButton>
      </div>
    </section>
  );
}

/** Registers the sync card unless a custom/plugin override already owns the kind. */
export function ensureChecklistSyncBlock(registry: InlineBlockRegistry): void {
  if (registry.has(CHECKLIST_SYNC_BLOCK_KIND)) return;
  registry.register<ChecklistSyncCardPayload>({
    kind: CHECKLIST_SYNC_BLOCK_KIND,
    label: 'Checklist sync',
    component: ChecklistSyncCard,
  });
}
