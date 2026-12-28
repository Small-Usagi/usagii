/**
 * @primitive pane-slot-policy
 * @invariants
 * - One constant per workspace role; hosts spread and override, they never mutate.
 * @consumers `<PaneContainer />`, `<RightSplitHost />`, `<BottomDrawerHost />`, `DetachedPaneShell`, `AppShell.tsx`
 */

/** Structural role of a `PaneContainer` slot in the workspace. */
export type PaneSlotRole = 'primary' | 'auxiliary' | 'bottom' | 'detached';

/** Asymmetric slot policy governing tab-bar visibility, empty-state lifecycle, splitting, and detaching. */
export interface PaneSlotPolicy {
  readonly role: PaneSlotRole;
  readonly hideTabBarWhenSingle: boolean;
  readonly collapseWhenEmpty: boolean;
  readonly canDetach: boolean;
}

export const PRIMARY_PANE_POLICY: PaneSlotPolicy = {
  role: 'primary',
  hideTabBarWhenSingle: true,
  collapseWhenEmpty: false,
  canDetach: true,
};

export const AUXILIARY_PANE_POLICY: PaneSlotPolicy = {
  role: 'auxiliary',
  hideTabBarWhenSingle: false,
  collapseWhenEmpty: true,
  canDetach: true,
};

export const BOTTOM_PANE_POLICY: PaneSlotPolicy = {
  role: 'bottom',
  hideTabBarWhenSingle: false,
  collapseWhenEmpty: true,
  canDetach: false,
};

export const DETACHED_PANE_POLICY: PaneSlotPolicy = {
  role: 'detached',
  hideTabBarWhenSingle: false,
  collapseWhenEmpty: true,
  canDetach: false,
};
