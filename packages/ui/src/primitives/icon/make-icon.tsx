import type { JSX } from '@solidjs/web';
import { Icon, type IconOpticalOffset, type IconProps, type IconSvgElement } from './Icon';

export type SemanticIconProps = Omit<IconProps, 'icon'>;

/** Wraps a Hugeicons glyph as a named icon component. */
export function makeIcon(
  svg: IconSvgElement,
  defaultOpticalOffset?: IconOpticalOffset,
): (props: SemanticIconProps) => JSX.Element {
  return (props: SemanticIconProps) => (
    <Icon icon={svg} opticalOffset={props.opticalOffset ?? defaultOpticalOffset} {...props} />
  );
}
