import type { JSX } from '@solidjs/web';
import type { AutomationProposal, AutomationRuleDraft } from '@usagii/shared';
import { createEffect, createSignal, For, Show, useContext } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { Badge, InlineAlert, PillButton, usePrimitiveTranslate } from '../../primitives';
import { CircleCheck, Minus } from '../../primitives/icon';
import { KindIcon } from './KindIcon';
import {
  accessText,
  failureText,
  modelText,
  momentText,
  predicateText,
  triggerText,
  whereText,
} from './labels';
import { AutomationsContext, type AutomationsHost } from './useAutomationsStore';

const OPERATION: Readonly<Record<'create' | 'update' | 'delete', CatalogKey>> = {
  create: 'automation.proposal.create',
  update: 'automation.proposal.update',
  delete: 'automation.proposal.delete',
};

function Row(props: { readonly label: string; readonly children: JSX.Element }): JSX.Element {
  return (
    <>
      <dt>{props.label}</dt>
      <dd>{props.children}</dd>
    </>
  );
}

function RuleFacts(props: {
  readonly rule: AutomationRuleDraft;
  readonly proposal: AutomationProposal;
  readonly host: AutomationsHost;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const model = (): string | null => {
    if (props.rule.action.type !== 'prompt') return null;
    const { harnessId, modelId } = props.proposal.resolved;
    const choice =
      props.rule.target.model ??
      (harnessId ? { harnessId, modelId, providerId: null, effort: 'default' as const } : null);
    return choice ? modelText(t, props.host.models, choice) : null;
  };
  const conditions = (): string =>
    props.rule.conditions.predicates
      .map((predicate) =>
        predicateText(
          t,
          predicate,
          (id) => props.host.projects().find((project) => project.id === id)?.name,
        ),
      )
      .join(props.rule.conditions.matchMode === 'all' ? ', ' : ' / ');
  const command = (): string | null => {
    const { action } = props.rule;
    if (action.type === 'shell') return action.command;
    return action.type === 'script' ? action.code : null;
  };

  return (
    <dl class="ura-auto-facts">
      <Row label={t('automation.proposal.when')}>{triggerText(t, props.rule.trigger)}</Row>
      <Show when={props.proposal.nextRuns.length > 0}>
        <Row label={t('automation.nextRuns')}>
          <For each={props.proposal.nextRuns}>
            {(at) => <span class="ura-auto-fact-line">{momentText(at)}</span>}
          </For>
        </Row>
      </Show>
      <Row label={t('automation.proposal.where')}>
        {whereText(t, props.rule, props.proposal.resolved)}
      </Row>
      <Show when={model()}>{(name) => <Row label={t('automation.model')}>{name()}</Row>}</Show>
      <Show when={props.rule.action.type === 'prompt'}>
        <Row label={t('automation.proposal.access')}>
          {accessText(t, props.rule.target.workspaceMode)}
        </Row>
      </Show>
      <Show when={props.rule.conditions.predicates.length > 0}>
        <Row label={t('automation.proposal.onlyIf')}>{conditions()}</Row>
      </Show>
      <Row label={t(`automation.text.${props.rule.action.type}`)}>
        <Show
          when={command()}
          fallback={props.rule.action.type === 'prompt' ? props.rule.action.prompt : null}
        >
          {(code) => <code class="ura-auto-code">{code()}</code>}
        </Show>
      </Row>
    </dl>
  );
}

/**
 * @feature AutomationProposalCard
 * @invariants
 * - Shows the whole automation an agent suggests, by name and in words, before anything is saved: what starts it, where
 *   it works, what it may do and what it runs. A command, script or full access also shows a warning.
 * - Only the user's click on Approve saves it. Edit opens the same rule in the builder, where saving approves it.
 * - An answered card shrinks to one line, also after a reload.
 * @consumers `AutomationProposals`
 */
export function AutomationProposalCard(props: {
  readonly proposal: AutomationProposal;
  readonly host: AutomationsHost;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  const shown = (): AutomationRuleDraft | null => props.proposal.rule ?? props.proposal.before;
  const name = (): string => shown()?.name ?? '';
  const operation = (): CatalogKey => {
    const { operation: kind, rule } = props.proposal;
    if (kind !== 'toggle') return OPERATION[kind];
    return rule?.enabled ? 'automation.proposal.turnOn' : 'automation.proposal.turnOff';
  };
  const canEdit = (): boolean =>
    props.proposal.operation === 'create' || props.proposal.operation === 'update';

  const answer = async (decision: 'approve' | 'dismiss'): Promise<void> => {
    setBusy(true);
    const code = await props.host.store.resolve(props.proposal.id, decision);
    setFailed(code);
    setBusy(false);
  };

  return (
    <Show
      when={props.proposal.status === 'pending'}
      fallback={
        <div class="ura-auto-card ura-auto-answered" data-proposal-status={props.proposal.status}>
          <Show
            when={props.proposal.status === 'approved'}
            fallback={<Minus class="stroke-icon ura-auto-glyph" aria-hidden="true" />}
          >
            <CircleCheck
              class="stroke-icon ura-auto-glyph"
              data-run-status="succeeded"
              aria-hidden="true"
            />
          </Show>
          <span>
            {t(
              props.proposal.status === 'approved'
                ? 'automation.proposal.approved'
                : 'automation.proposal.dismissed',
              { name: name() },
            )}
          </span>
        </div>
      }
    >
      <article class="ura-auto-card" data-proposal-status="pending" aria-label={name()}>
        <header class="ura-auto-card-head">
          <KindIcon kind={shown()?.trigger.kind ?? 'schedule'} />
          <span class="ura-auto-card-name">{name()}</span>
          <Badge showIcon={false}>{t(operation())}</Badge>
        </header>
        <p class="ura-auto-reason">{props.proposal.reason}</p>
        <Show when={shown()}>
          {(rule) => <RuleFacts rule={rule()} proposal={props.proposal} host={props.host} />}
        </Show>
        <For each={props.proposal.warnings}>
          {(warning) => <InlineAlert tone="warning" message={t(`automation.warning.${warning}`)} />}
        </For>
        <Show when={failed()}>{(code) => <InlineAlert message={failureText(t, code())} />}</Show>
        <footer class="ura-auto-card-actions">
          <PillButton
            size="sm"
            variant="ghost"
            disabled={busy()}
            onClick={() => void answer('dismiss')}
          >
            {t('automation.proposal.dismiss')}
          </PillButton>
          <Show when={canEdit()}>
            <PillButton
              size="sm"
              variant="secondary"
              disabled={busy()}
              onClick={() => {
                props.host.store.openProposal(props.proposal);
                props.host.showBuilder();
              }}
            >
              {t('automation.proposal.edit')}
            </PillButton>
          </Show>
          <PillButton
            size="sm"
            variant={props.proposal.operation === 'delete' ? 'destructive' : 'primary'}
            disabled={busy()}
            onClick={() => void answer('approve')}
          >
            {t(
              props.proposal.operation === 'create' && props.proposal.rule?.enabled
                ? 'automation.proposal.approveNew'
                : 'automation.proposal.approve',
            )}
          </PillButton>
        </footer>
      </article>
    </Show>
  );
}

/** What agents suggested in one turn. Draws nothing where the shell offers no automations. */
export function AutomationProposals(props: {
  readonly threadId: string | null;
  readonly turnId: string;
}): JSX.Element {
  const host = useContext(AutomationsContext);
  createEffect(
    () => props.threadId,
    (threadId) => {
      if (threadId) host?.store.loadProposals(threadId);
    },
  );
  return (
    <Show when={host}>
      {(ready) => (
        <For each={ready().store.proposalsFor(props.turnId)} keyed={(proposal) => proposal.id}>
          {(proposal) => <AutomationProposalCard proposal={proposal()} host={ready()} />}
        </For>
      )}
    </Show>
  );
}
