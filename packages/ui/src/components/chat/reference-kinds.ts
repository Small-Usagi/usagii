import type { ComposerTriggerPrefix } from '@usagii/shared';
import {
  Bot,
  Code,
  FileText,
  GitBranch,
  GitCompare,
  GitPullRequest,
  IssueDot,
  MessageSquare,
  Sparkles,
  Terminal,
} from '../../primitives/icon';
import type { PrimitiveTranslateFn } from '../../primitives/shared';

/** Icons of tags in the message box and in sent messages, by {@link referenceIcon}. */
export const REFERENCE_ICONS = {
  session: MessageSquare,
  agent: Bot,
  skill: Sparkles,
  pr: GitPullRequest,
  issue: IssueDot,
  branch: GitBranch,
  changes: GitCompare,
  symbol: Code,
  terminal: Terminal,
  file: FileText,
} as const;

export function referenceIcon(kind: string): keyof typeof REFERENCE_ICONS {
  switch (kind) {
    case 'thread':
      return 'session';
    case 'agent':
    case 'harness':
      return 'agent';
    case 'skill':
    case 'snippet':
    case 'rule':
      return 'skill';
    case 'diff':
    case 'staged':
    case 'commit':
      return 'changes';
    case 'pr':
    case 'issue':
    case 'branch':
    case 'symbol':
    case 'terminal':
      return kind;
    default:
      return 'file';
  }
}

const GROUP = {
  '@': 'composer.trigger.group.agents',
  '/': 'composer.trigger.group.commands',
  $: 'composer.trigger.group.skills',
  '#': 'composer.trigger.group.knowledge',
  '!': 'composer.trigger.group.workspace',
} as const satisfies Record<ComposerTriggerPrefix, string>;

/** What a tag stands for, in words: "Session", "File", "Agents & targets". */
export function referenceKindLabel(t: PrimitiveTranslateFn, prefix: string, kind: string): string {
  if (kind === 'thread') return t('chat.composer.attachments.kind.session');
  if (kind === 'file' || kind === 'folder' || kind === 'pr' || kind === 'issue') {
    return t(`chat.composer.attachments.kind.${kind}`);
  }
  return t(GROUP[prefix as ComposerTriggerPrefix] ?? GROUP['!']);
}
