import type { PrimitiveTranslateFn } from '../../../primitives/shared';
import {
  countRows,
  rowRunning,
  type WorkGroupBlock,
  type WorkKind,
  type WorkRow,
} from './turn-blocks';

/** "9s", "4m 12s" or "1h 3m". */
export function formatWorkTime(t: PrimitiveTranslateFn, ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t('chat.thinking.seconds', { seconds });
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? t('chat.work.minutes', { minutes, seconds: seconds % 60 })
    : t('chat.work.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

export const countedSteps = (t: PrimitiveTranslateFn, count: number): string =>
  count === 1 ? t('chat.work.oneStep') : t('chat.work.steps', { count });

function done(t: PrimitiveTranslateFn, kind: WorkKind, count: number): string {
  const one = count === 1;
  switch (kind) {
    case 'thought':
      return t('chat.work.thought');
    case 'execute':
      return one ? t('chat.work.ranOne') : t('chat.work.ran', { count });
    case 'read':
      return one ? t('chat.work.readOne') : t('chat.work.read', { count });
    case 'search':
      return one ? t('chat.work.searchedOne') : t('chat.work.searched', { count });
    case 'edit':
      return one ? t('chat.work.editedOne') : t('chat.work.edited', { count });
    case 'subagent':
      return one ? t('chat.work.subagentOne') : t('chat.work.subagents', { count });
    case 'plan':
      return t('chat.work.planned');
    default:
      return one ? t('chat.work.usedOne') : t('chat.work.used', { count });
  }
}

function doing(t: PrimitiveTranslateFn, kind: WorkKind, count: number): string {
  const one = count === 1;
  switch (kind) {
    case 'execute':
      return one ? t('chat.work.runningOne') : t('chat.work.running', { count });
    case 'read':
      return one ? t('chat.work.readingOne') : t('chat.work.reading', { count });
    case 'search':
      return t('chat.thinking.verbSearching');
    case 'edit':
      return one ? t('chat.work.editingOne') : t('chat.work.editing', { count });
    case 'subagent':
      return one ? t('chat.work.runningSubagentOne') : t('chat.work.runningSubagents', { count });
    default:
      return one ? t('chat.thinking.usingOneTool') : t('chat.thinking.usingTools', { count });
  }
}

/** What a group did ("Thought, ran 3 commands"), or what it is doing right now. */
export function workGroupLabel(t: PrimitiveTranslateFn, group: WorkGroupBlock): string {
  if (group.approvals.length > 0) return t('chat.timeline.status.approval');
  if (group.active) {
    const running: readonly WorkRow[] = group.rows.filter(rowRunning);
    const latest = [...countRows(running)].at(-1);
    return !latest || latest[0] === 'thought'
      ? t('chat.thinking.live')
      : doing(t, latest[0], latest[1]);
  }
  const words = [...group.counts]
    .map(([kind, count]) => done(t, kind, count))
    .join(t('chat.work.separator'));
  return words.charAt(0).toUpperCase() + words.slice(1);
}
