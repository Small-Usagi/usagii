/** One project's AGENTS.md and environment variables. Both belong to the project alone, the app has no value for them. */
import type { JSX } from '@solidjs/web';
import { projectEnvNameProblem } from '@usagii/shared';
import { createSignal, onCleanup, Show, untrack } from 'solid-js';
import { useInstructionTags } from '../../../features/composer/instruction-tags';
import type { CatalogKey } from '../../../i18n/types';
import { AppCallError, useAppRpc } from '../../../lib/app-rpc';
import { Button } from '../../../primitives/controls/Button';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { FileText } from '../../../primitives/icon';
import { MarkdownEditor } from '../../../primitives/markdown-editor';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { useLeaveGuard } from '../../../primitives/tabs';
import { onSaveKey } from '../shared/ItemEditor';
import { rowIcon } from '../shared/SettingsRows';
import { VariableList } from '../shared/VariableList';

const codeOf = (error: unknown): string => (error instanceof AppCallError ? error.code : 'failed');

const RULES_ERRORS: Readonly<Record<string, CatalogKey>> = {
  changed_on_disk: 'projectPage.rules.error.changed_on_disk',
  rules_too_long: 'projectPage.rules.error.rules_too_long',
  folder_missing: 'projectPage.rules.error.folder_missing',
  outside_project: 'projectPage.rules.error.outside_project',
};

/** The section with the repo's rules file. It is only written on Save, unlike the settings around it. */
export function RulesSection(props: {
  readonly id: string;
  readonly title: string;
  readonly project: string;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const project = untrack(() => props.project);
  const [saved, setSaved] = createSignal<{ text: string | null; revision: string } | null>(null);
  /** What the editor shows; `null` while there is no file and nobody started one. */
  const [draft, setDraft] = createSignal<string | null>(null);
  const [error, setError] = createSignal<{ readonly on: 'load' | 'save'; readonly code: string }>();
  const [saving, setSaving] = createSignal(false);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const load = (): void => {
    void rpc.call('project.rules', { project }).then(
      (file) => {
        if (!alive) return;
        setSaved(file);
        setDraft(file.text);
        setError(undefined);
      },
      (cause: unknown) => {
        if (alive) setError({ on: 'load', code: codeOf(cause) });
      },
    );
  };
  load();

  const dirty = (): boolean => saved() !== null && draft() !== saved()?.text;
  const addon = useInstructionTags(() => project);
  const canSave = (): boolean =>
    dirty() && !saving() && (saved()?.text !== null || draft()?.trim() !== '');

  const save = async (): Promise<boolean> => {
    const before = saved();
    const text = draft();
    if (!before || text === null || !canSave()) return false;
    setSaving(true);
    try {
      const file = await rpc.call('project.saveRules', {
        project,
        text,
        revision: before.revision,
      });
      if (alive) {
        setSaved(file);
        setError(undefined);
      }
      return true;
    } catch (cause) {
      if (alive) setError({ on: 'save', code: codeOf(cause) });
      return false;
    } finally {
      if (alive) setSaving(false);
    }
  };
  useLeaveGuard(dirty, save, saving);
  const errorText = () => {
    const failed = error();
    if (!failed) return undefined;
    return t(
      RULES_ERRORS[failed.code] ??
        (failed.on === 'load' ? 'settingsShared.loadFailed' : 'settingsShared.saveFailed'),
    );
  };

  return (
    <section id={props.id} class="ura-set-section" aria-labelledby={`${props.id}-title`}>
      <h3 id={`${props.id}-title`} class="ura-set-section-title">
        {props.title}
      </h3>
      <PropertyGroup label={props.title}>
        <PropertyRow
          label={t('projectPage.rules.label')}
          description={
            <span role="status">
              <Show
                when={errorText()}
                fallback={t(draft() === null ? 'projectPage.rules.none' : 'projectPage.rules.info')}
              >
                {(message) => <span class="ura-set-error-text">{message()}</span>}
              </Show>
            </span>
          }
          settingId="project.rules"
          leading={rowIcon(FileText)}
        >
          <Show when={error()?.on === 'load' || error()?.code === 'changed_on_disk'}>
            <Button variant="secondary" onClick={load}>
              {t('projectPage.rules.reload')}
            </Button>
          </Show>
          <Show when={saved() !== null && draft() === null}>
            <Button variant="secondary" onClick={() => setDraft('')}>
              {t('projectPage.rules.create')}
            </Button>
          </Show>
        </PropertyRow>
      </PropertyGroup>
      <div class="ura-set-rules-editor">
        <Collapse open={draft() !== null} fade>
          <div>
            <MarkdownEditor
              label={t('projectPage.rules.label')}
              placeholder={t('projectPage.rules.placeholder')}
              value={draft() ?? ''}
              addon={addon}
              onInput={(text) => setDraft(text)}
              onKeyDown={onSaveKey(() => void save())}
            />
            <Collapse open={dirty()} fade>
              <div class="ura-set-repo-actions">
                <span class="ura-set-section-note" role="status">
                  {dirty() ? t('projectPage.rules.unsaved') : ''}
                </span>
                <Button variant="ghost" onClick={() => setDraft(saved()?.text ?? null)}>
                  {t('projectPage.rules.discard')}
                </Button>
                <Button
                  variant="primary"
                  disabled={!canSave()}
                  loading={saving()}
                  onClick={() => void save()}
                >
                  {t('projectPage.rules.save')}
                </Button>
              </div>
            </Collapse>
          </div>
        </Collapse>
      </div>
    </section>
  );
}

/** A project's environment variables. Values are sent to the engine once and never come back. */
export function VariableRows(props: { readonly project: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const project = untrack(() => props.project);
  const [env, setEnv] = createSignal<{
    readonly names: readonly string[];
    readonly missing: readonly string[];
  }>({ names: [], missing: [] });
  const [loadFailed, setLoadFailed] = createSignal(false);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const load = (): void => {
    void rpc.call('project.env', { project }).then(
      (result) => {
        if (!alive) return;
        setEnv(result);
        setLoadFailed(false);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
  };
  load();

  return (
    <VariableList
      label={t('projectPage.env.label')}
      description={t('projectPage.env.info')}
      settingId="project.env"
      names={env().names}
      missing={env().missing}
      check={projectEnvNameProblem}
      failed={loadFailed()}
      onRetry={load}
      onSave={async (change) => {
        try {
          const result = await rpc.call('project.setEnv', { project, ...change });
          if (alive) setEnv(result);
          return null;
        } catch (cause) {
          return codeOf(cause);
        }
      }}
      onRemove={(name) => {
        void rpc.call('project.removeEnv', { project, name }).then(
          (result) => {
            if (alive) setEnv(result);
          },
          () => load(),
        );
      }}
    />
  );
}
