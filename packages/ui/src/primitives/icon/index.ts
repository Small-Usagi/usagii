/**
 * @primitive icon barrel
 * @invariants
 * - Re-exports the `<Icon />` primitive, {@link IconOpticalOffset}, and every semantic named icon component from `icons.tsx`.
 * - Zero imports from `features/*` or `adapters/*`; consumers import icons only through this barrel.
 * @consumers Features and components across `packages/ui`
 */
export {
  FileTypeIcon,
  type FileTypeIconProps,
  FolderTypeIcon,
  type FolderTypeIconProps,
} from './FileTypeIcon';
export { preloadFileIcons } from './file-icon-theme';
export { Icon, type IconOpticalOffset, type IconProps, type IconSvgElement } from './Icon';
export * from './icons';
export {
  computeDampedStrokeWidth,
  type IconOpticalMode,
  OPTICAL_OFFSETS,
  type OpticalVector,
  type ResolvedOpticalVector,
  registerOpticalOffset,
  resolveOpticalVector,
} from './opticalOffsets';
export * from './pane-icons';
