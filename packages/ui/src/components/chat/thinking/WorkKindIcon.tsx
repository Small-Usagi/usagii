import { Dynamic, type JSX } from '@solidjs/web';
import {
  Bot,
  BrainIcon,
  File,
  ListTree,
  Pencil,
  SearchList,
  Terminal,
  Wrench,
} from '../../../primitives/icon';
import type { WorkKind } from './turn-blocks';

const ICONS = {
  thought: BrainIcon,
  execute: Terminal,
  read: File,
  search: SearchList,
  edit: Pencil,
  subagent: Bot,
  plan: ListTree,
  other: Wrench,
} satisfies Record<WorkKind, unknown>;

/** The icon of one kind of work, the same in rows and in a group's stack. */
export function WorkKindIcon(props: {
  readonly kind: WorkKind;
  readonly class: string;
}): JSX.Element {
  return <Dynamic component={ICONS[props.kind]} class={props.class} aria-hidden="true" />;
}
