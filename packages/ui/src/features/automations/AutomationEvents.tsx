import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import type { AUTOMATION_EVENTS } from '@usagii/shared';
import type { CatalogKey } from '../../i18n/types';
import { ChoiceNote, PillChoice, usePrimitiveTranslate } from '../../primitives';
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  Download,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  MessageSquare,
  Power,
  RefreshCw,
  X,
} from '../../primitives/icon';

type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];

const GROUPS = ['app', 'git', 'session', 'subagent'] as const;
/** In the order they are shown. `short` leaves out what the group already says. */
const EVENTS: Record<AutomationEvent, { readonly icon: typeof Bot; readonly short?: CatalogKey }> =
  {
    'app.startup': { icon: Power, short: 'automation.short.starts' },
    'app.updated': { icon: RefreshCw, short: 'automation.short.updated' },
    'git.push': { icon: ArrowUp },
    'git.pull': { icon: ArrowDown },
    'git.commit': { icon: GitCommitHorizontal },
    'git.merge': { icon: GitMerge },
    'git.fetch': { icon: Download },
    'git.branch_switch': { icon: GitBranch },
    'session.created': { icon: MessageSquare, short: 'automation.short.started' },
    'session.completed': { icon: Check },
    'session.failed': { icon: X },
    'subagent.spawned': { icon: Bot, short: 'automation.short.started' },
    'subagent.completed': { icon: Check, short: 'automation.short.finished' },
  };
const NAMES = Object.keys(EVENTS) as AutomationEvent[];

/**
 * @feature AutomationEvents
 * @invariants
 * - Every event is in view, in a row for what it comes from. The note below says when the chosen one happens, and
 *   has to match `AutomationTriggers` and `GitWatch` in the engine.
 * @consumers `AutomationTrigger.tsx`
 */
export function AutomationEvents(props: {
  readonly value: AutomationEvent;
  readonly onChange: (event: AutomationEvent) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-auto-stage">
      <div class="ura-auto-stage-main">
        <PillChoice
          ariaLabel={t('automation.kind.event')}
          groups={GROUPS.map((group) => ({
            label: t(`automation.group.${group}`),
            options: NAMES.filter((event) => event.startsWith(`${group}.`)).map((event) => ({
              value: event,
              label: t(EVENTS[event].short ?? `automation.event.${event}`),
              ariaLabel: t(`automation.event.${event}`),
            })),
          }))}
          value={props.value}
          onChange={props.onChange}
        />
      </div>
      <div class="ura-auto-runs">
        <ChoiceNote
          title={t(`automation.event.${props.value}`)}
          text={t(`automation.eventWhen.${props.value}`)}
          icon={() => <Dynamic component={EVENTS[props.value].icon} class="stroke-icon" />}
        />
      </div>
    </div>
  );
}
