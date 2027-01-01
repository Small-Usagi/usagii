import type { JSX } from '@solidjs/web';
import {
  isSubagentInheritHarnessId,
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  type SubagentProfile,
  type SubagentRunState,
  type SubagentStepStatus,
} from '@usagii/shared';
import { Show } from 'solid-js';
import { HarnessLogo } from '../../lib/HarnessLogo';
import { getHarnessIconSpec } from '../../lib/harness-icon-catalog';
import { isHarnessRun } from '../../lib/harness-subagents';
import { RoleGlyph, roleColor, roleIcon } from '../../pages/settings/shared/RoleTile';
import {
  AlertTriangle,
  Check,
  FileText,
  GitBranch,
  Search,
  ShieldCheck,
  Terminal,
} from '../../primitives/icon';

export type SubagentStepToolKind = 'search' | 'file' | 'terminal' | 'git' | 'shield' | 'check';

const KNOWN_MODEL_LABELS: Readonly<Record<string, string>> = {
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-5': 'GPT-5',
  'o4-mini': 'o4-mini',
};

/**
 * Formats a clean, jargon-free model subtitle for Inspector subagent cards (e.g.
 * `google/gemini-2.5-flash` -> `Gemini 2.5 Flash`, `claude-sonnet-4-5` -> `Sonnet 4.5`).
 * Never exposes internal `in-process` or `sub-01` identifiers. An `'inherit'` profile (legacy
 * `'direct-api'`) runs on the parent chat's harness with that harness's own model, so without an
 * explicit `modelId` it shows `inheritLabel` ("Inherit current") instead of its unused profile model.
 */
export function formatSubagentModelLabel(
  modelId?: string,
  profile?: SubagentProfile,
  inheritLabel = '',
): string {
  if (modelId === undefined && profile && isSubagentInheritHarnessId(profile.harnessId)) {
    return inheritLabel;
  }
  const raw = (modelId ?? profile?.modelId ?? '').trim();
  if (!raw) return '';
  const stripped = raw.includes('/') ? (raw.split('/').pop() ?? raw) : raw;
  const known = KNOWN_MODEL_LABELS[stripped.toLowerCase()];
  if (known) return known;
  return stripped
    .replace(/^claude-/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * The line under a subagent's name. For one of the agent's own program the name is its task, so this says which agent
 * it is and its real model ("Explore · DeepSeek V4.1 Flash"); for one of Usagii's it is the model alone: the one it
 * ran on, or the profile's in a run from before that was saved.
 */
export function subagentSubtitle(
  run: SubagentRunState,
  profile: SubagentProfile | undefined,
  inheritLabel: string,
): string {
  if (!isHarnessRun(run)) {
    const inherits = profile && isSubagentInheritHarnessId(profile.harnessId);
    const model = run.ranOn?.modelId;
    // The harness's default model has no name of its own.
    return model && !(inherits && model === SUBAGENT_HARNESS_DEFAULT_MODEL_ID)
      ? formatSubagentModelLabel(model)
      : formatSubagentModelLabel(undefined, profile, inheritLabel);
  }
  const id = run.profileId.replace(/[-_]+/g, ' ');
  const agent =
    id === 'subagent' ? '' : (profile?.name ?? id.charAt(0).toUpperCase() + id.slice(1));
  return [agent, run.modelName ?? formatSubagentModelLabel(run.model)].filter(Boolean).join(' · ');
}

/** Who works: the icon and colour the subagent has in Settings, or the logo of the harness it runs on when the role is
 * tied to one. */
export function SubagentMark(props: {
  readonly run: SubagentRunState;
  readonly profile?: SubagentProfile;
}): JSX.Element {
  const look = () => props.profile ?? { id: props.run.profileId, roleKind: props.run.roleKind };
  const logo = (): string | undefined => {
    const own = props.profile?.harnessId;
    // A role that follows the chat keeps its own icon.
    if (!own || isHarnessRun(props.run) || isSubagentInheritHarnessId(own)) return undefined;
    const id = props.run.ranOn?.harnessId ?? own;
    return getHarnessIconSpec(id).assetPath ? id : undefined;
  };
  return (
    <span
      class="ura-sa-vendor-box ura-role-tint"
      data-role-color={logo() ? undefined : roleColor(look())}
    >
      <Show when={logo()} fallback={<RoleGlyph icon={roleIcon(look())} />}>
        {(id) => <HarnessLogo harnessId={id()} compact />}
      </Show>
    </span>
  );
}

/** Infers the semantic tool-call icon kind for a subagent step or live tool activity. */
export function inferSubagentStepToolKind(
  label: string,
  activity?: string,
  status?: SubagentStepStatus,
): SubagentStepToolKind {
  const text = `${label} ${activity ?? ''}`.toLowerCase();
  if (
    text.includes('search') ||
    text.includes('grep') ||
    text.includes('find') ||
    text.includes('scan') ||
    text.includes('explor') ||
    text.includes('map')
  ) {
    return 'search';
  }
  if (
    text.includes('test') ||
    text.includes('run ') ||
    text.includes('bash') ||
    text.includes('shell') ||
    text.includes('cmd') ||
    text.includes('build') ||
    text.includes('verify')
  ) {
    return 'terminal';
  }
  if (
    text.includes('git') ||
    text.includes('worktree') ||
    text.includes('branch') ||
    text.includes('diff') ||
    text.includes('merge') ||
    text.includes('commit')
  ) {
    return 'git';
  }
  if (
    text.includes('approv') ||
    text.includes('perm') ||
    text.includes('guard') ||
    text.includes('review') ||
    text.includes('audit')
  ) {
    return 'shield';
  }
  if (status === 'completed' && (text.includes('return') || text.includes('summar'))) {
    return 'check';
  }
  return 'file';
}

export function renderSubagentToolIcon(
  kind: SubagentStepToolKind,
  status?: SubagentStepStatus,
): JSX.Element {
  const cls = 'stroke-icon w-3 h-3 shrink-0';
  if (status === 'failed') {
    return <AlertTriangle class={cls} aria-hidden="true" />;
  }
  switch (kind) {
    case 'search':
      return <Search class={cls} aria-hidden="true" />;
    case 'terminal':
      return <Terminal class={cls} aria-hidden="true" />;
    case 'git':
      return <GitBranch class={cls} aria-hidden="true" />;
    case 'shield':
      return <ShieldCheck class={cls} aria-hidden="true" />;
    case 'check':
      return <Check class={cls} aria-hidden="true" />;
    default:
      return <FileText class={cls} aria-hidden="true" />;
  }
}
