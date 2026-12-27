import { POPOVER_ITEM_BASE_CLASS } from '../shared';

/**
 * Closed recipes for {@link UnstyledButton}. Each recipe is a domain-free structural/visual role;
 * features choose a recipe by name and add only reactive state classes through `classList`.
 */
export type UnstyledButtonVariant =
  | 'toolbar-icon'
  | 'code-block-action'
  | 'code-block-toggle'
  | 'toolbar-menu-trigger'
  | 'cascade-menu-item'
  | 'popover-item'
  | 'background-task-row'
  | 'strip-tab'
  | 'strip-tab-close'
  | 'pane-bar-icon'
  | 'list-suggestion'
  | 'compact-action'
  | 'inline-picker-trigger'
  | 'popover-option'
  | 'popover-link'
  | 'section-accordion-toggle'
  | 'file-row'
  | 'timeline-row'
  | 'timeline-link'
  | 'ghost-tile-trigger'
  | 'wizard-dot'
  | 'masked-field-trigger'
  | 'ref-chip-label'
  | 'ref-chip-remove'
  | 'tree-row'
  | 'filter-clear'
  | 'side-filter'
  | 'fold-toggle'
  | 'summary-row'
  | 'disclosure-row'
  | 'inline-link'
  | 'auto-sum-chip'
  | 'auto-tab'
  | 'auto-choice-card'
  | 'auto-action-card'
  | 'auto-access-card';

const FOCUS_RING =
  'focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

/**
 * Recipe classes by variant. Lives in its own module so the component and its tests can share it
 * while features cannot reach it: features pick a recipe by name through `variant`, and
 * `test/unstyled-controls.test.tsx` fails if any `features/*` file imports this module.
 */
export const UNSTYLED_BUTTON_RECIPES: Readonly<Record<UnstyledButtonVariant, string>> = {
  // A filter in the side column of a two-pane window: logo, name and count (`aria-pressed`).
  'side-filter': 'ura-side-filter',
  // A quiet row that folds more rows open below it (`aria-expanded`), chevron first.
  'fold-toggle': 'ura-fold-toggle',
  // The text of a list row, in several lines; other controls sit beside it.
  'summary-row': 'ura-summary-row',
  // An underlined action inside small text.
  'inline-link': 'ura-inline-link',
  // Automations builder: a recipe summary chip under the title.
  'auto-sum-chip': 'ura-auto-sum-chip',
  // Automations builder: one tab in the section tab bar.
  'auto-tab': 'ura-auto-tab',
  // Automations builder: a session choice card.
  'auto-choice-card': 'ura-auto-choice-card',
  // Automations builder: an action or access choice card.
  'auto-action-card': 'ura-auto-action-card',
  'auto-access-card': 'ura-auto-access-card',
  // The full-width head of a box that folds open below it (`aria-expanded`), chevron last.
  'disclosure-row': 'ura-disclosure-row',
  // A code fence header icon action, the same box as MarkdownStream's Wrap / Copy buttons.
  'code-block-action': 'ura-code-btn',
  // A small pressed/unpressed pill inside a code fence footer (e.g. "In next prompt").
  'code-block-toggle': 'ura-code-run-include',
  'toolbar-icon': `ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary ${FOCUS_RING} disabled:cursor-not-allowed disabled:text-fg-disabled`,
  'toolbar-menu-trigger': `ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-expanded:bg-element-fill-selected aria-expanded:text-fg-primary ${FOCUS_RING}`,
  'cascade-menu-item': `ura-cascade-row ${POPOVER_ITEM_BASE_CLASS} hover:bg-element-fill-hover active:bg-element-fill-selected disabled:opacity-50 disabled:cursor-not-allowed`,
  'background-task-row': `ura-bg-task-main ${FOCUS_RING}`,
  'popover-item': `${POPOVER_ITEM_BASE_CLASS} bg-transparent text-fg-primary hover:bg-element-fill-hover`,
  'strip-tab': `ura-tab-select flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 border-0 bg-transparent text-caption font-label text-fg-secondary aria-selected:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring`,
  'strip-tab-close': `ura-tab-close cursor-pointer border-0 bg-transparent text-fg-muted hover:bg-element-fill-hover hover:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring`,
  'pane-bar-icon': `ura-pane-bar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary ${FOCUS_RING}`,
  'list-suggestion': `flex min-w-0 flex-1 cursor-pointer flex-col rounded-control border-0 bg-transparent px-3 py-1 text-left text-fg-primary hover:bg-element-fill-hover aria-selected:bg-element-fill-selected`,
  'compact-action': `inline-flex items-center justify-center rounded-control border-0 px-2 py-1 bg-element-fill-rest text-caption text-fg-primary hover:bg-element-fill-hover ${FOCUS_RING} cursor-pointer disabled:text-fg-disabled disabled:cursor-not-allowed`,
  'inline-picker-trigger': 'ura-ctx-branch-btn',
  'popover-option': `${POPOVER_ITEM_BASE_CLASS} ura-ctx-branch-option`,
  'popover-link': `${POPOVER_ITEM_BASE_CLASS} ura-ctx-branch-link`,
  'section-accordion-toggle': 'ura-ctx-changes-toggle',
  'file-row': 'ura-ctx-diff-file',
  'timeline-row': 'ura-git-tl-commit',
  'timeline-link': 'ura-git-tl-more',
  'ghost-tile-trigger': `ura-usage-trigger w-control-height h-control-height inline-flex shrink-0 items-center justify-center rounded-control border border-solid border-transparent bg-transparent hover:bg-element-fill-hover aria-expanded:bg-element-fill-hover text-fg-primary cursor-pointer ${FOCUS_RING}`,
  'wizard-dot': `ura-wizard-dot cursor-pointer border-0 p-0 ${FOCUS_RING} disabled:cursor-not-allowed`,
  'masked-field-trigger': 'ura-masked-field-trigger',
  'ref-chip-label': 'ura-chat-ref-chip-label',
  'ref-chip-remove': 'ura-chat-ref-chip-remove',
  'tree-row': 'ura-explorer-row',
  'filter-clear': 'ura-cmp-clear',
};
