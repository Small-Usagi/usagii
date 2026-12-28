import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import type { AUTOMATION_HOOKS } from '@usagii/shared';
import type { CatalogKey } from '../../i18n/types';
import {
  ChoiceNote,
  Collapse,
  StepChoice,
  TokenPicker,
  usePrimitiveTranslate,
} from '../../primitives';
import { Archive, Check, MessageSquare, Square, Wrench, X } from '../../primitives/icon';
import { type AutomationForm, matchesTools } from './form';

type AutomationHook = (typeof AUTOMATION_HOOKS)[number];

/** In the order they happen in a turn. */
const HOOKS: Record<AutomationHook, { readonly icon: typeof Check; readonly hint?: CatalogKey }> = {
  'hook.before_prompt': { icon: MessageSquare, hint: 'automation.hook.canStop' },
  'hook.before_tool': { icon: Wrench, hint: 'automation.hook.canStop' },
  'hook.after_tool': { icon: Check },
  'hook.after_tool_failure': { icon: X },
  'hook.pre_compact': { icon: Archive },
  'hook.turn_stop': { icon: Square, hint: 'automation.hook.canDelay' },
};
const NAMES = Object.keys(HOOKS) as AutomationHook[];
/** The names `toolNames` in the engine knows for every agent. */
const TOOLS = ['fs_write', 'apply_patch', 'terminal_exec', 'fs_read'];
/** The longest `toolMatcher` the schema takes. */
const MATCHER_LENGTH = 256;

/**
 * @feature AutomationHooks
 * @invariants
 * - The hooks as steps of a turn. The note below says when the chosen one happens, and has to match
 *   `AutomationTriggers` in the engine.
 * - Tools are only asked for on hooks about tools; none chosen means every tool.
 * @consumers `AutomationTrigger.tsx`
 */
export function AutomationHooks(props: {
  readonly form: AutomationForm;
  readonly onHook: (hook: AutomationHook) => void;
  readonly onTools: (toolMatcher: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const tools = (): string[] =>
    props.form.toolMatcher
      .split('|')
      .map((name) => name.trim())
      .filter(Boolean);
  return (
    <div class="ura-auto-stage">
      <div class="ura-auto-stage-main">
        <StepChoice
          ariaLabel={t('automation.kind.hook')}
          options={NAMES.map((hook) => {
            const hint = HOOKS[hook].hint;
            return { value: hook, label: t(`automation.${hook}`), hint: hint && t(hint) };
          })}
          value={props.form.hook}
          onChange={props.onHook}
        />
      </div>
      <div class="ura-auto-runs">
        <ChoiceNote
          title={t(`automation.${props.form.hook}`)}
          text={t(`automation.hookWhen.${props.form.hook}`)}
          icon={() => <Dynamic component={HOOKS[props.form.hook].icon} class="stroke-icon" />}
        />
      </div>
      <Collapse open={matchesTools(props.form)}>
        <div class="ura-auto-runs">
          <TokenPicker
            label={t('automation.tools')}
            summary={
              tools().length === 0
                ? t('automation.tools.every')
                : t('automation.tools.chosen', { count: tools().length })
            }
            common={TOOLS}
            value={tools()}
            addLabel={t('automation.tools.other')}
            inputLabel={t('automation.tools.name')}
            maxLength={Math.max(
              0,
              MATCHER_LENGTH - props.form.toolMatcher.length - (props.form.toolMatcher ? 1 : 0),
            )}
            onChange={(names) => props.onTools(names.join('|'))}
          />
        </div>
      </Collapse>
    </div>
  );
}
