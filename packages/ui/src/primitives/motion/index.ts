export {
  canAnimate,
  createLayoutMotionGate,
  currentTranslate,
  INSTANT_MOTION_ATTR,
  isInstantMotion,
  isReducedMotion,
  LAYOUT_MOTION_END_EVENT,
  LAYOUT_MOTION_START_EVENT,
  type LayoutMotionGate,
  layoutMotionCount,
  type MotionHandle,
  type MotionKeyframes,
  type MotionOptions,
  type MotionSettle,
  measureSettledRect,
  motionAnimate,
  stopMotion,
  stopMotionProps,
  trackLayoutMotion,
} from './animate';
export { BounceDots, type BounceDotsProps } from './BounceDots';
export {
  animateOriginBloom,
  animateOriginDropdown,
  BLOOM_CLOSE_DURATION_MS,
  BLOOM_CLOSE_EASE,
  BLOOM_FROM_SCALE,
  BLOOM_OPEN_DURATION_MS,
  BLOOM_OPEN_EASE,
  type BloomRect,
  bloomOrigin,
  bloomOriginCss,
  DROPDOWN_UNROLLING_ATTR,
  type OriginBloomOptions,
} from './bloom';
export {
  ACCORDION_CLOSE_DURATION_MS,
  ACCORDION_EASE,
  ACCORDION_MIN_DURATION_MS,
  ACCORDION_OPEN_DURATION_MS,
  Collapse,
  type CollapseProps,
} from './Collapse';
export { createFlipList, FLIP_ITEM_ATTR, type FlipListOptions } from './flip';
export { LiveStatusPill, type LiveStatusPillProps } from './LiveStatusPill';
export { OrbitalIconSpinner, type OrbitalIconSpinnerProps } from './OrbitalIconSpinner';
export { createPacedText } from './paced-text';
export {
  anchorContent,
  createDeferredAfterLayoutMotion,
  createPresence,
  edgeAnchor,
  type FlexPresenceOptions,
  fadePresence,
  fillSiblingGrow,
  flexPresence,
  LAYOUT_ENTERING_ATTR,
  LAYOUT_GROWER_ATTR,
  leaseStyles,
  liveSiblingCount,
  MOTION_CLIP_ATTR,
  PANE_CLOSE_DURATION_MS,
  PANE_CLOSE_EASE,
  PANE_OPEN_DURATION_MS,
  PANE_OPEN_EASE,
  type PresenceEnterContext,
  type PresenceOptions,
  type PresenceTimingOverride,
  pinRemainder,
  type RevealVarOptions,
  type SizePresenceOptions,
  sizePresence,
  slideAnchor,
} from './presence';
export { Presence, type PresenceProps } from './RetainedPresence';
export { ShimmerText, type ShimmerTextProps } from './ShimmerText';
export { StreamingText, type StreamingTextProps } from './StreamingText';
export {
  installSpringTokens,
  SPRING_PRESETS,
  type SpringPresetName,
  springCss,
  springTransition,
} from './springs';
export {
  initHostViewportFreeze,
  isViewportFrozen,
  MIN_DESKTOP_VIEWPORT_HEIGHT_PX,
  MIN_DESKTOP_VIEWPORT_WIDTH_PX,
  markHostWindowMinimizing,
  resetViewportFreezeForTest,
  setHostWindowMinimized,
  subscribeViewportFreeze,
  subscribeViewportRestore,
  syncViewportFreeze,
  VIEWPORT_FROZEN_ATTR,
  VIEWPORT_RESTORE_EVENT,
  WINDOW_MINIMIZED_EVENT,
} from './viewport-freeze';
