import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import {
  EmptyState,
  HoldToConfirmButton,
  IconButton,
  InlineAlert,
  PillButton,
  Textarea,
  TitleInput,
  usePrimitiveTranslate,
} from '../../primitives';
import { Workflow, X } from '../../primitives/icon';
import { AutomationAdvanced } from './AutomationAdvanced';
import { AutomationTargetFields } from './AutomationTargetFields';
import { AutomationTrigger } from './AutomationTrigger';
import type { AutomationForm } from './form';
import { type FormProblems, problemsOf, triggerOf } from './form-rule';
import { failureText, triggerText } from './labels';
import { type AutomationEditor, useAutomations } from './useAutomationsStore';

/** What the engine fills in, in the order people reach for them. */
const VARIABLES = [
  'project.name',
  'project.path',
  'git.branch',
  'git.headSha',
  'session.title',
  'trigger.type',
  'timestamp',
] as const;
const TEXT_ID = 'automation-text';

function TextSection(props: {
  readonly form: AutomationForm;
  readonly error: string | undefined;
  readonly onEdit: (change: (form: AutomationForm) => AutomationForm) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const action = (): 'prompt' | 'shell' | 'script' =>
    props.form.action === 'workflow' ? 'prompt' : props.form.action;
  const text = (): string => {
    if (action() === 'prompt') return props.form.prompt;
    return action() === 'shell' ? props.form.command : props.form.code;
  };
  const write = (next: string): void =>
    props.onEdit((form) => {
      if (action() === 'prompt') return { ...form, prompt: next };
      return action() === 'shell' ? { ...form, command: next } : { ...form, code: next };
    });
  const insert = (name: string): void => {
    const field = document.querySelector<HTMLTextAreaElement>(`#${TEXT_ID}`);
    const value = `{{${name}}}`;
    const before = text();
    const start = field?.selectionStart ?? before.length;
    const end = field?.selectionEnd ?? start;
    write(before.slice(0, start) + value + before.slice(end));
    const caret = start + value.length;
    // After the new text is in the field.
    queueMicrotask(() => {
      field?.focus();
      field?.setSelectionRange(caret, caret);
    });
  };

  return (
    <div class="ura-auto-stack">
      <Textarea
        id={TEXT_ID}
        label={t(`automation.text.${action()}`)}
        hideLabel
        mono={action() !== 'prompt'}
        value={text()}
        placeholder={t(`automation.placeholder.${action()}`)}
        error={props.error}
        onInput={write}
      />
      <Show when={action() !== 'script'}>
        <fieldset class="ura-auto-variables" aria-label={t('automation.variables')}>
          <For each={VARIABLES}>
            {(name) => (
              <PillButton size="xs" variant="secondary" onClick={() => insert(name)}>
                {name}
              </PillButton>
            )}
          </For>
        </fieldset>
      </Show>
      <Show when={action() !== 'prompt'}>
        <InlineAlert
          tone="warning"
          message={t(
            action() === 'shell' ? 'automation.warning.shell' : 'automation.warning.script',
          )}
        />
      </Show>
    </div>
  );
}

function BuilderForm(props: { readonly editor: AutomationEditor }): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, closeBuilder } = useAutomations();
  const form = (): AutomationForm => props.editor.form;
  const problems = createMemo(() => problemsOf(form()));
  const [saving, setSaving] = createSignal(false);
  // Empty fields only count as wrong once the user tried to save.
  const [tried, setTried] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  const dirty = createMemo(() => store.isDirty(props.editor));
  const shown = createMemo((): FormProblems => {
    if (tried()) return problems();
    const { text: _text, conditions: _conditions, session, ...rest } = problems();
    return session && session !== 'automation.problem.no_session' ? { ...rest, session } : rest;
  });
  const fallbackName = (): string => triggerText(t, triggerOf(form()));

  const edit = (change: (form: AutomationForm) => AutomationForm): void => {
    setFailed(null);
    store.edit(change);
  };
  const save = async (): Promise<void> => {
    setTried(true);
    if (Object.keys(problems()).length > 0) return;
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
    return dirty() ? t('automation.unsaved') : '';
  };

  const dismiss = (): void => {
    store.closeEditor();
    closeBuilder();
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
      </header>
      <div class="ura-auto-sections scrollbar-ura">
        <div class="ura-auto-measure">
          <section class="ura-auto-section">
            <h3 class="ura-auto-heading">{t('automation.section.when')}</h3>
            <div class="ura-auto-card">
              <AutomationTrigger form={form()} problems={shown()} onEdit={edit} />
            </div>
          </section>
          <section class="ura-auto-section">
            <h3 class="ura-auto-heading">{t('automation.section.where')}</h3>
            <div class="ura-auto-card">
              <AutomationTargetFields form={form()} problems={shown()} onEdit={edit} />
            </div>
          </section>
          <section class="ura-auto-section">
            <h3 class="ura-auto-heading">{t(`automation.text.${form().action}`)}</h3>
            <div class="ura-auto-card">
              <Show
                when={form().action !== 'workflow'}
                fallback={<p class="ura-auto-hint">{t('automation.workflowKept')}</p>}
              >
                <TextSection
                  form={form()}
                  error={((key) => key && t(key))(shown().text)}
                  onEdit={edit}
                />
              </Show>
            </div>
          </section>
          <section class="ura-auto-section">
            <AutomationAdvanced
              form={form()}
              problems={shown()}
              testId={dirty() ? null : props.editor.id}
              onEdit={edit}
            />
          </section>
          <Show when={props.editor.id !== null && props.editor.proposalId === null}>
            <section class="ura-auto-section">
              <HoldToConfirmButton
                label={t('automation.delete')}
                onConfirm={async () => {
                  const code = await store.remove(props.editor.id ?? '');
                  setFailed(code);
                  if (code) return false;
                  dismiss();
                  return true;
                }}
              />
            </section>
          </Show>
        </div>
      </div>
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
      <footer class="ura-auto-foot">
        <span class="ura-auto-status" role="status">
          {status()}
        </span>
        <PillButton
          size="md"
          variant="ghost"
          onClick={() => {
            store.closeEditor();
            closeBuilder();
          }}
        >
          {t(dirty() || props.editor.id === null ? 'automation.discard' : 'primitive.close')}
        </PillButton>
        <PillButton size="md" variant="primary" type="submit" loading={saving()}>
          {t(props.editor.id === null ? 'automation.create' : 'automation.save')}
        </PillButton>
      </footer>
    </form>
  );
}

/**
 * @feature AutomationBuilder
 * @invariants
 * - Edits one automation, a new one, or an agent's proposal, with the same fields. Only Save changes anything outside.
 * - Shows the name, what starts it, where it works and who does it, and what it does; everything else is in Advanced.
 * - A field reports an error once it is certainly wrong; one that is only still empty waits for Save.
 * @consumers `shellAutomations.tsx` (the `automation-builder` pane)
 */
export function AutomationBuilder(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store } = useAutomations();
  const key = createMemo(() => {
    const editor = store.editor();
    return editor && (editor.proposalId ?? editor.id ?? 'new');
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
          icon={<Workflow class="stroke-icon w-5 h-5" aria-hidden="true" />}
          description={t('automation.pickOne')}
        />
      }
    >
      <Show when={store.editor()}>{(editor) => <BuilderForm editor={editor()} />}</Show>
    </Show>
  );
}
