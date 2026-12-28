import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { InlineAlert, PillButton, Textarea, usePrimitiveTranslate } from '../../primitives';
import {
  type MarkdownAddon,
  MarkdownEditor,
  type MarkdownEditorApi,
} from '../../primitives/markdown-editor';
import type { AutomationForm } from './form';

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

/**
 * @feature AutomationPrompt
 * @invariants
 * - A prompt is written in the shared `<MarkdownEditor />`: formatting toolbar, Write / Preview, and one button per
 *   value the engine fills in. A command is a monospace field and a script is plain code; both carry a warning.
 * - The field reports an error from `problems` and never sends anything by itself.
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationPrompt(props: {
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
  const addon = (editor: MarkdownEditorApi): MarkdownAddon => ({
    view: () => (
      <div class="ura-auto-vars">
        <span class="ura-auto-vars-label">{t('automation.variables')}</span>
        <fieldset class="ura-auto-vars-row" aria-label={t('automation.variables')}>
          <For each={VARIABLES}>
            {(name) => (
              <PillButton
                size="xs"
                variant="secondary"
                onClick={() => editor.insert(`{{${name}}}`)}
              >
                {name}
              </PillButton>
            )}
          </For>
        </fieldset>
      </div>
    ),
  });
  const insert = (name: string): void => {
    const field = document.querySelector<HTMLTextAreaElement>(`#${TEXT_ID}`);
    const token = `{{${name}}}`;
    const before = text();
    const start = field?.selectionStart ?? before.length;
    const end = field?.selectionEnd ?? start;
    write(before.slice(0, start) + token + before.slice(end));
    const caret = start + token.length;
    queueMicrotask(() => {
      field?.focus();
      field?.setSelectionRange(caret, caret);
    });
  };

  return (
    <Show
      when={props.form.action !== 'workflow'}
      fallback={<p class="ura-auto-hint">{t('automation.workflowKept')}</p>}
    >
      <div class="ura-auto-prompt-panel">
        <h2 class="ura-auto-prompt-title">{t(`automation.text.${action()}`)}</h2>
        <Show
          when={action() === 'prompt'}
          fallback={
            <Textarea
              id={TEXT_ID}
              label={t(`automation.text.${action()}`)}
              hideLabel
              mono
              value={text()}
              placeholder={t(`automation.placeholder.${action()}`)}
              error={props.error}
              onInput={write}
            />
          }
        >
          <div class="ura-auto-prompt-editor">
            <MarkdownEditor
              label={t('automation.text.prompt')}
              value={props.form.prompt}
              placeholder={t('automation.placeholder.prompt')}
              addon={addon}
              error={props.error}
              onInput={write}
            />
          </div>
        </Show>
        <Show when={action() === 'shell'}>
          <div class="ura-auto-vars">
            <span class="ura-auto-vars-label">{t('automation.variables')}</span>
            <fieldset class="ura-auto-vars-row" aria-label={t('automation.variables')}>
              <For each={VARIABLES}>
                {(name) => (
                  <PillButton size="xs" variant="secondary" onClick={() => insert(name)}>
                    {name}
                  </PillButton>
                )}
              </For>
            </fieldset>
          </div>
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
    </Show>
  );
}
