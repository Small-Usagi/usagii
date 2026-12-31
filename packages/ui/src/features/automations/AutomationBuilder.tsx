import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import {
  EmptyState,
  HoldToConfirmButton,
  IconButton,
  InlineAlert,
  PillButton,
  UnstyledButton,
  usePrimitiveTranslate,
} from '../../primitives';
import { TitleInput } from '../../primitives/form';
import {
  AiScheduling,
  ArrowRight,
  Clock,
  Folder,
  History,
  Pin,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  X,
} from '../../primitives/icon';
import { AutomationAdvanced } from './AutomationAdvanced';
import { AutomationPrompt } from './AutomationPrompt';
import { AutomationTargetFields } from './AutomationTargetFields';
import { AutomationTrigger } from './AutomationTrigger';
import { type AutomationForm, advancedCount, IN_TRIGGER_PROJECT, NO_PROJECT } from './form';
import { type FormProblems, problemsOf, triggerOf } from './form-rule';
import { failureText, triggerText } from './labels';
import { type AutomationEditor, useAutomations } from './useAutomationsStore';

type TabId = 'when' | 'where' | 'prompt' | 'advanced';
const TAB_ORDER: readonly TabId[] = ['when', 'where', 'prompt', 'advanced'];
const TAB_ICONS = {
  when: Clock,
  where: Pin,
  prompt: SquarePen,
  advanced: SlidersHorizontal,
} as const;

function BuilderForm(props: { readonly editor: AutomationEditor }): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, projects, closeBuilder } = useAutomations();
  const form = (): AutomationForm => props.editor.form;
  const problems = createMemo(() => problemsOf(form()));
  const [saving, setSaving] = createSignal(false);
  // Empty fields only count as wrong once the user tried to save.
  const [tried, setTried] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<TabId>('when');
  const [dir, setDir] = createSignal(1);
  const dirty = createMemo(() => store.isDirty(props.editor));
  const shown = createMemo((): FormProblems => {
    if (tried()) return problems();
    const { text: _text, conditions: _conditions, session, ...rest } = problems();
    return session && session !== 'automation.problem.no_session' ? { ...rest, session } : rest;
  });
  const fallbackName = (): string => triggerText(t, triggerOf(form()));
  const count = createMemo(() => advancedCount(form()));
  const triggerSummary = createMemo(() => triggerText(t, triggerOf(form())));
  const projectSummary = createMemo(() => {
    const scope = form().project;
    if (scope === IN_TRIGGER_PROJECT) return t('automation.project.same');
    if (scope === NO_PROJECT) return t('automation.project.none');
    return (
      projects().find((project) => project.id === scope)?.name ??
      form().names.project ??
      t('automation.unnamed.project')
    );
  });
  const tabLabel = (id: TabId): string => {
    if (id === 'when') return t('automation.section.when');
    if (id === 'where') return t('automation.tab.where');
    if (id === 'prompt') return t(`automation.text.${form().action}`);
    return t('automation.advancedTab');
  };
  const tabBaseId = `auto-builder-${createUniqueId()}`;
  const tabRefs: Array<HTMLButtonElement | undefined> = [];
  let bodyEl: HTMLDivElement | undefined;

  const edit = (change: (form: AutomationForm) => AutomationForm): void => {
    setFailed(null);
    store.edit(change);
  };
  const tabFor = (found: FormProblems): TabId => {
    if (found.conditions || found.cron) return 'advanced';
    if (found.text) return 'prompt';
    if (found.project || found.session || found.agent) return 'where';
    if (found.schedule) return 'when';
    return tab();
  };
  const saved = (): boolean =>
    props.editor.fresh ||
    (props.editor.id !== null && props.editor.proposalId === null && !dirty());
  const save = async (): Promise<void> => {
    if (saving() || saved()) return;
    setTried(true);
    const found = problems();
    if (Object.keys(found).length > 0) {
      goTab(tabFor(found));
      return;
    }
    setSaving(true);
    const code = await store.save(fallbackName());
    setSaving(false);
    setFailed(code);
    if (code) return;
    setTried(false);
  };
  const status = (): string => {
    if (props.editor.fresh) return t('automation.saved');
    if (props.editor.proposalId) return t('automation.fromAgent');
    if (props.editor.id === null || dirty()) return t('automation.unsaved');
    return t('automation.saved');
  };
  const dismiss = (): void => {
    store.closeEditor();
    closeBuilder();
  };
  const goTab = (next: TabId, focus = false): void => {
    const at = TAB_ORDER.indexOf(next);
    const current = TAB_ORDER.indexOf(tab());
    if (at === current) return;
    setDir(at > current ? 1 : -1);
    setTab(next);
    if (bodyEl) bodyEl.scrollTop = 0;
    if (focus) tabRefs[at]?.focus();
  };
  const onTabKey = (event: KeyboardEvent): void => {
    const at = TAB_ORDER.indexOf(tab());
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (at + 1) % TAB_ORDER.length;
    else if (event.key === 'ArrowLeft') next = (at - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TAB_ORDER.length - 1;
    if (next === null) return;
    event.preventDefault();
    goTab(TAB_ORDER[next] ?? 'when', true);
  };

  return (
    <form
      class="ura-auto-builder"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header class="ura-auto-header">
        <div class="ura-auto-title-row">
          <div class="ura-auto-title">
            <TitleInput
              label={t('automation.name')}
              value={form().name}
              placeholder={fallbackName()}
              onInput={(name) => edit((current) => ({ ...current, name: name.slice(0, 128) }))}
            />
          </div>
          <IconButton
            size="sm"
            ariaLabel={t('primitive.close')}
            title={t('primitive.close')}
            icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={dismiss}
          />
        </div>
        <div class="ura-auto-summary">
          <UnstyledButton
            variant="auto-sum-chip"
            title={t('automation.section.when')}
            onClick={() => goTab('when')}
          >
            <Clock class="stroke-icon w-3 h-3" aria-hidden="true" />
            <span>{triggerSummary()}</span>
          </UnstyledButton>
          <span class="ura-auto-sum-sep" aria-hidden="true">
            <ArrowRight class="stroke-icon w-2.5 h-2.5" />
          </span>
          <UnstyledButton
            variant="auto-sum-chip"
            title={t('automation.project')}
            onClick={() => goTab('where')}
          >
            <Folder class="stroke-icon w-3 h-3" aria-hidden="true" />
            <span>{projectSummary()}</span>
          </UnstyledButton>
          <Show when={form().action === 'prompt'}>
            <span class="ura-auto-sum-sep" aria-hidden="true">
              <ArrowRight class="stroke-icon w-2.5 h-2.5" />
            </span>
            <UnstyledButton
              variant="auto-sum-chip"
              title={t('automation.session')}
              onClick={() => goTab('where')}
            >
              <History class="stroke-icon w-3 h-3" aria-hidden="true" />
              <span>{t(`automation.session.${form().session}`)}</span>
            </UnstyledButton>
          </Show>
        </div>
      </header>

      <div class="ura-auto-tabbar">
        <div
          class="ura-auto-tabs"
          role="tablist"
          aria-label={t('automation.name')}
          style={{ '--ura-auto-tab-index': String(TAB_ORDER.indexOf(tab())) }}
        >
          <span class="ura-auto-tab-indicator" aria-hidden="true" />
          <For each={TAB_ORDER}>
            {(id) => {
              const Icon = TAB_ICONS[id];
              return (
                <UnstyledButton
                  variant="auto-tab"
                  role="tab"
                  id={`${tabBaseId}-tab-${id}`}
                  aria-controls={`${tabBaseId}-panel-${id}`}
                  aria-selected={tab() === id ? 'true' : 'false'}
                  tabindex={tab() === id ? 0 : -1}
                  ref={(el) => {
                    tabRefs[TAB_ORDER.indexOf(id)] = el;
                  }}
                  onClick={() => goTab(id)}
                  onKeyDown={onTabKey}
                >
                  <Icon class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                  {tabLabel(id)}
                  <Show when={id === 'advanced' && count() > 0}>
                    <span class="ura-auto-tab-badge">{count()}</span>
                  </Show>
                </UnstyledButton>
              );
            }}
          </For>
        </div>
      </div>

      <div class="ura-auto-tabbody scrollbar-ura" ref={(el) => (bodyEl = el)}>
        <Show when={tab() === 'when'}>
          <div
            class="ura-auto-panel"
            role="tabpanel"
            id={`${tabBaseId}-panel-when`}
            aria-labelledby={`${tabBaseId}-tab-when`}
            style={{ '--ura-auto-panel-dir': String(dir()) }}
          >
            <AutomationTrigger form={form()} problems={shown()} onEdit={edit} />
          </div>
        </Show>
        <Show when={tab() === 'where'}>
          <div
            class="ura-auto-panel"
            role="tabpanel"
            id={`${tabBaseId}-panel-where`}
            aria-labelledby={`${tabBaseId}-tab-where`}
            style={{ '--ura-auto-panel-dir': String(dir()) }}
          >
            <AutomationTargetFields form={form()} problems={shown()} onEdit={edit} />
          </div>
        </Show>
        <Show when={tab() === 'prompt'}>
          <div
            class="ura-auto-panel"
            role="tabpanel"
            id={`${tabBaseId}-panel-prompt`}
            aria-labelledby={`${tabBaseId}-tab-prompt`}
            style={{ '--ura-auto-panel-dir': String(dir()) }}
          >
            <AutomationPrompt
              form={form()}
              error={((key) => key && t(key))(shown().text)}
              onEdit={edit}
            />
          </div>
        </Show>
        <Show when={tab() === 'advanced'}>
          <div
            class="ura-auto-panel"
            role="tabpanel"
            id={`${tabBaseId}-panel-advanced`}
            aria-labelledby={`${tabBaseId}-tab-advanced`}
            style={{ '--ura-auto-panel-dir': String(dir()) }}
          >
            <AutomationAdvanced
              form={form()}
              problems={shown()}
              testId={dirty() ? null : props.editor.id}
              onEdit={edit}
            />
          </div>
        </Show>
      </div>

      <div class="ura-auto-foot-wrap">
        <Show when={failed()}>
          {(code) => (
            <div class="ura-auto-failed">
              <InlineAlert message={failureText(t, code())} />
            </div>
          )}
        </Show>
        <Show when={shown().other}>
          {(key) => (
            <div class="ura-auto-failed">
              <InlineAlert message={t(key())} />
            </div>
          )}
        </Show>
        <div class="ura-auto-foot">
          <Show when={props.editor.id !== null && props.editor.proposalId === null}>
            <HoldToConfirmButton
              iconOnly="circle"
              icon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
              label={t('automation.delete')}
              onConfirm={async () => {
                const code = await store.remove(props.editor.id ?? '');
                setFailed(code);
                if (code) return false;
                dismiss();
                return true;
              }}
            />
          </Show>
          <span class="ura-auto-status" role="status" data-saved={saved() ? 'true' : undefined}>
            <span class="ura-auto-status-dot" aria-hidden="true" />
            <span class="ura-auto-status-text" title={status()}>
              {status()}
            </span>
          </span>
          <div class="ura-auto-foot-actions">
            <PillButton size="md" variant="ghost" onClick={dismiss}>
              {t(dirty() || props.editor.id === null ? 'automation.discard' : 'primitive.close')}
            </PillButton>
            <PillButton
              size="md"
              variant="primary"
              type="submit"
              disabled={saved()}
              loading={saving()}
            >
              {t(props.editor.id === null ? 'automation.create' : 'automation.save')}
            </PillButton>
          </div>
        </div>
      </div>
    </form>
  );
}

/**
 * @feature AutomationBuilder
 * @invariants
 * - Edits one automation, a new one, or an agent's proposal, with the same fields. Only Save changes anything outside.
 * - The header shows the name and a live summary of when, where and the session. Four tabs (When, Where, Prompt,
 *   Advanced) each hold one part of the rule; the prompt tab is the shared Markdown editor.
 * - The footer floats over the tab body: Hold to delete at the far left (when the rule exists), the status, then
 *   Discard or Close beside Create or Save. Save is off while nothing changed.
 * @consumers `shellAutomations.tsx` (`SecondaryDrawerHost` detail wing)
 */
export function AutomationBuilder(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store } = useAutomations();
  let lastRawKey: string | null = null;
  let sessionCount = 0;
  const key = createMemo<string | null>((prev) => {
    const editor = store.editor();
    if (!editor) {
      lastRawKey = null;
      return null;
    }
    const raw = editor.proposalId ?? editor.id ?? 'new';
    if (prev && editor.fresh && lastRawKey !== raw) {
      lastRawKey = raw;
      return prev;
    }
    if (raw !== lastRawKey) {
      lastRawKey = raw;
      sessionCount += 1;
      return `${raw}:${sessionCount}`;
    }
    return prev ?? `${raw}:${sessionCount}`;
  });
  // A pane that is open again after a restart has no list yet.
  createEffect(
    () => undefined,
    () => store.load(),
  );
  return (
    <Show
      when={key()}
      keyed
      fallback={
        <EmptyState
          icon={<AiScheduling class="stroke-icon w-5 h-5" aria-hidden="true" />}
          description={t('automation.pickOne')}
        />
      }
    >
      <Show when={store.editor()}>{(editor) => <BuilderForm editor={editor()} />}</Show>
    </Show>
  );
}
