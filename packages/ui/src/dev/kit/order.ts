import type { ComponentDocEntry } from './types';

/**
 * Reading order of the kit's pages inside each section, by page id: the simplest parts first,
 * then the ones built from them. A page this list leaves out keeps its place after the listed
 * pages of its section, in the order its docs file gives.
 */
export const KIT_PAGE_ORDER: readonly string[] = [
  // Cards & Display: small marks first, then cards and previews.
  'badge',
  'progress-bar',
  'empty-state',
  'middle-truncate',
  'section-card',
  'collapsible-card',
  'choice-card-grid',
  'action-card-grid',
  'theme-swatch-preview',
  'device-viewport',
  // Composer: the composer, its toolbar parts, what you type into it, then what queues under it.
  'composer',
  'composer-send-button',
  'model-picker',
  'composer-context-ring',
  'context-xray',
  'context-inspector',
  'composer-inline-editor',
  'composer-trigger-popover',
  'composer-attach-menu',
  'composer-arguments-bar',
  'composer-plan-dock',
  'queued-follow-up-strip',
  'pending-steers-list',
  'draft-target-bar',
  'rewind',
  // Chat Timeline: what a turn shows, then the markers between turns.
  'thought-block',
  'tool-calls-block',
  'code-block',
  'inline-diff-block',
  'approval-gate-block',
  'auto-verify-receipt',
  'subagent-card',
  'git-graph-block',
  'timeline-harness-divider',
  'timeline-compaction-divider',
  'timeline-compacting-block',
  // Side Chat: the pane, its composer and capsule, then the subagent pane.
  'side-chat-pane',
  'side-chat-composer',
  'side-chat-model-capsule',
  'subagent-side-chat-pane',
  // Workspace Panes: left sidebar, then the right panes, then the Session Overview's cards.
  'thread-sidebar',
  'file-explorer-pane',
  'git-changes-pane',
  'commit-graph',
  'inspector-content',
  'project-details-card',
  'subagents-list-card',
  'subagent-inspector-card',
  // GenUI: questions, then numbers and charts, then cards, then mocks and the system pages.
  'genui-choice',
  'genui-choice-cards',
  'genui-multi-choice',
  'genui-form',
  'genui-paged-prompt',
  'genui-secret-input',
  'genui-stat-row',
  'genui-metric-bars',
  'genui-chart-bar',
  'genui-chart-line',
  'genui-chart-donut',
  'genui-chart-radar',
  'genui-table',
  'genui-calculator',
  'genui-diagram',
  'genui-info-card-grid',
  'genui-status-cards',
  'genui-key-value-card',
  'genui-steps',
  'genui-architecture-stack',
  'genui-code-snippet',
  'genui-tabs',
  'media-card',
  'genui-mock-canvas',
  'genui-skeleton',
  'genui-style-scope',
];

/** Sorts pages by section (in `sectionOrder`), then by {@link KIT_PAGE_ORDER}, keeping ties stable. */
export function sortKitPages(
  entries: readonly ComponentDocEntry[],
  sectionOrder: readonly string[],
): readonly ComponentDocEntry[] {
  const rank = new Map(KIT_PAGE_ORDER.map((id, i) => [id, i]));
  const sectionRank = new Map(sectionOrder.map((id, i) => [id, i]));
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const bySection =
        (sectionRank.get(a.entry.section) ?? Number.MAX_SAFE_INTEGER) -
        (sectionRank.get(b.entry.section) ?? Number.MAX_SAFE_INTEGER);
      if (bySection !== 0) return bySection;
      const byRank =
        (rank.get(a.entry.id) ?? Number.MAX_SAFE_INTEGER) -
        (rank.get(b.entry.id) ?? Number.MAX_SAFE_INTEGER);
      return byRank !== 0 ? byRank : a.index - b.index;
    })
    .map(({ entry }) => entry);
}
