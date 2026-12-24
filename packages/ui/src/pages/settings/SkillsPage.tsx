/**
 * Settings → Skills: the user's skills found on disk, switched on or off here, and added, edited or
 * deleted on a page each. Edits stay in the page until Save or Ctrl+S, which writes them to every file that holds the
 * skill.
 */
import type { JSX } from '@solidjs/web';
import { SKILL_NAME_MAX, SKILL_NAME_PATTERN, type SkillItem, type SkillText } from '@usagii/shared';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import {
  Button,
  Input,
  Switch,
  Textarea,
  usePrimitiveTranslate,
} from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import { AppCallError, useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import { DashedAddButton } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { FolderOpen, Power, Sparkles } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { ItemList, ListHead, useSubpage } from './shared/ItemList';
import { ResetSection, rowIcon } from './shared/SettingsRows';

type Translate = ReturnType<typeof usePrimitiveTranslate>;
type SkillOrigin = SkillItem['origins'][number];

interface Draft {
  /** The text as it is on disk; `revision` is what a save is checked against. */
  readonly base: SkillText;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

type SkillFieldValues = Pick<Draft, 'name' | 'description' | 'instructions'>;

const DESCRIPTION_MAX = 4096;
const INSTRUCTIONS_MAX = 262_144;

const ORIGIN_KEYS: Record<SkillOrigin, CatalogKey> = {
  usagii: 'skills.origin.usagii',
  shared: 'skills.origin.shared',
  claude: 'skills.origin.claude',
  codex: 'skills.origin.codex',
  opencode: 'skills.origin.opencode',
  cursor: 'skills.origin.cursor',
};

const ERROR_KEYS: Record<string, CatalogKey> = {
  invalid_name: 'skills.error.invalid_name',
  already_exists: 'skills.error.already_exists',
  empty_description: 'skills.error.empty_description',
  description_too_long: 'skills.error.description_too_long',
  empty_instructions: 'skills.error.empty_instructions',
  instructions_too_long: 'skills.error.instructions_too_long',
  conflict: 'skills.error.conflict',
  not_found: 'skills.error.not_found',
  delete_failed: 'skills.error.delete',
};

const errorKey = (code: string): CatalogKey => ERROR_KEYS[code] ?? 'skills.error.failed';
const codeOf = (error: unknown): string => (error instanceof AppCallError ? error.code : 'failed');

/** "Claude Code and Codex" from the folders a skill was found in. */
function fromLabel(t: Translate, skill: Pick<SkillItem, 'origins' | 'pluginName'>): string {
  if (skill.pluginName) return t('skills.from.plugin', { name: skill.pluginName });
  const names = skill.origins.map((origin) => t(ORIGIN_KEYS[origin]));
  return names.reduce((acc, name) => (acc ? t('skills.from.two', { a: acc, b: name }) : name), '');
}

const isDirty = (draft: Draft): boolean =>
  draft.name !== draft.base.name ||
  draft.description !== draft.base.description ||
  draft.instructions !== draft.base.instructions;

/** Settings → Skills. */
export function SkillsPage(): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const setting = useAppSetting('skills');
  const [skills, setSkills] = createSignal<readonly SkillItem[]>([]);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [folderError, setFolderError] = createSignal<string | null>(null);
  const [openId, setOpenId] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [drafts, setDrafts] = createSignal<Readonly<Record<string, Draft>>>({});
  const [opening, setOpening] = createSignal(false);
  const [openError, setOpenError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  let alive = true;
  let loadSeq = 0;

  const reload = (): void => {
    const seq = ++loadSeq;
    void rpc.call('skills.list', {}).then(
      ({ skills: list }) => {
        if (!alive || seq !== loadSeq) return;
        setSkills(list);
        setReady(true);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!alive || seq !== loadSeq) return;
        setLoadError(codeOf(error));
      },
    );
  };

  let openSeq = 0;
  const openSkill = (id: string): void => {
    const seq = ++openSeq;
    setOpenId(id);
    setOpenError(null);
    setSaveError(null);
    if (drafts()[id]) {
      setOpening(false);
      return;
    }
    setOpening(true);
    void rpc.call('skills.read', { id }).then(
      (text) => {
        if (!alive) return;
        setDrafts((prev) =>
          prev[id]
            ? prev
            : {
                ...prev,
                [id]: {
                  base: text,
                  name: text.name,
                  description: text.description,
                  instructions: text.instructions,
                },
              },
        );
        if (seq === openSeq && openId() === id) setOpening(false);
      },
      (error: unknown) => {
        if (!alive || seq !== openSeq || openId() !== id) return;
        setOpenError(codeOf(error));
        setOpening(false);
      },
    );
  };

  const stopChanges = rpc.on('skills.changed', () => reload());
  const stopReconnect = rpc.onReconnect(() => reload());
  reload();
  onCleanup(() => {
    alive = false;
    stopChanges();
    stopReconnect();
  });

  const open = createMemo(() => {
    const id = openId();
    return id === null ? undefined : skills().find((skill) => skill.id === id);
  });

  useSubpage(
    () => {
      if (adding())
        return { title: t('skills.add.title'), description: t('skills.add.description') };
      const skill = open();
      if (!skill) return null;
      return {
        title: skill.name,
        description: t('skills.from.one', { from: fromLabel(t, skill) }),
      };
    },
    () => {
      setAdding(false);
      openSeq += 1;
      setOpenId(null);
      setOpening(false);
      setOpenError(null);
      setSaveError(null);
    },
  );

  const patchDraft = (
    id: string,
    patch: Partial<Pick<Draft, 'name' | 'description' | 'instructions'>>,
  ): void => {
    setSaveError(null);
    setDrafts((prev) => {
      const current = prev[id];
      if (!current) return prev;
      return { ...prev, [id]: { ...current, ...patch } };
    });
  };

  const discardDraft = (id: string): void => {
    setSaveError(null);
    setDrafts((prev) => {
      const current = prev[id];
      if (!current) return prev;
      return {
        ...prev,
        [id]: {
          base: current.base,
          name: current.base.name,
          description: current.base.description,
          instructions: current.base.instructions,
        },
      };
    });
  };

  const saveDraft = async (
    id: string,
    fields: { name: string; description: string; instructions: string },
  ): Promise<void> => {
    const draft = drafts()[id];
    if (!draft || saving()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await rpc.call('skills.save', {
        id,
        revision: draft.base.revision,
        name: fields.name,
        description: fields.description,
        instructions: fields.instructions,
      });
      if (!alive) return;
      setDrafts((prev) => ({
        ...prev,
        [id]: {
          base: saved,
          name: saved.name,
          description: saved.description,
          instructions: saved.instructions,
        },
      }));
      reload();
    } catch (error) {
      if (alive && openId() === id) setSaveError(codeOf(error));
    } finally {
      if (alive) setSaving(false);
    }
  };

  const remove = async (id: string): Promise<void> => {
    if (deleting()) return;
    setDeleting(true);
    setSaveError(null);
    let failed: string | null = null;
    try {
      await rpc.call('skills.delete', { id });
    } catch (error) {
      failed = codeOf(error);
    }
    if (!alive) return;
    setDeleting(false);
    if (failed !== null && failed !== 'not_found') {
      setSaveError('delete_failed');
      return;
    }
    setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== id)));
    if (openId() === id) setOpenId(null);
    reload();
  };

  const openFolder = async (): Promise<void> => {
    setFolderError(null);
    try {
      await rpc.call('skills.openFolder', {});
    } catch (error) {
      setFolderError(codeOf(error));
    }
  };

  const isOn = (key: string): boolean => setting.value().enabled[key] ?? true;
  const setOn = (key: string, on: boolean): void => {
    if (!setting.ready()) return;
    void setting.save({ enabled: { ...setting.value().enabled, [key]: on } });
  };

  return (
    <Show
      when={!adding() && open()}
      fallback={
        <Show
          when={!adding()}
          fallback={
            <AddSkill
              skills={skills()}
              onCreated={() => {
                setAdding(false);
                reload();
              }}
            />
          }
        >
          <div class="ura-set-sections ura-set-sections-single">
            <section class="ura-set-section" aria-labelledby="ura-set-h-skills">
              <ListHead
                id="ura-set-h-skills"
                title={t('skills.list.title')}
                note={t('skills.list.note')}
              >
                <Button
                  variant="ghost"
                  leadingIcon={<FolderOpen class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => void openFolder()}
                >
                  {t('skills.openFolder')}
                </Button>
              </ListHead>
              <Show when={loadError()}>
                {(code) => (
                  <p class="ura-set-error-text" role="status">
                    {t(errorKey(code()))}
                  </p>
                )}
              </Show>
              <Show when={folderError()}>
                <p class="ura-set-error-text" role="status">
                  {t('skills.error.open_folder')}
                </p>
              </Show>
              <Show when={skills().length > 0}>
                <ItemList
                  label={t('skills.list.title')}
                  items={skills().map((skill) => {
                    const draft = drafts()[skill.id];
                    const unsaved = draft !== undefined && isDirty(draft);
                    const description = (draft?.description ?? skill.description).trim();
                    const pluginSkill = skill.scope === 'plugin';
                    return {
                      id: skill.id,
                      name: skill.name,
                      note: `${unsaved ? t('skills.item.unsavedPrefix') : ''}${t(
                        'skills.item.note',
                        {
                          description: description || t('skills.item.noDescription'),
                          from: fromLabel(t, skill),
                        },
                      )}`,
                      glyph: Sparkles,
                      ...(pluginSkill ? { open: false } : { on: isOn(skill.key) }),
                    };
                  })}
                  onOpen={openSkill}
                  onSwitch={(id, on) => {
                    const skill = skills().find((entry) => entry.id === id);
                    if (skill && skill.scope !== 'plugin') setOn(skill.key, on);
                  }}
                />
              </Show>
              <Show when={ready()}>
                <DashedAddButton
                  bare
                  label={t('skills.add.label')}
                  empty={skills().length === 0}
                  emptyTitle={t('skills.empty.title')}
                  emptyDescription={t('skills.empty')}
                  onClick={() => setAdding(true)}
                />
              </Show>
            </section>
          </div>
        </Show>
      }
    >
      {(skill) => (
        <SkillEditor
          skill={skill()}
          skills={skills()}
          draft={drafts()[skill().id]}
          opening={opening()}
          loadError={openError()}
          saving={saving()}
          saveError={saveError()}
          on={isOn(skill().key)}
          onRetry={() => openSkill(skill().id)}
          onSwitch={(on) => setOn(skill().key, on)}
          onPatch={(patch) => patchDraft(skill().id, patch)}
          onDiscard={() => discardDraft(skill().id)}
          onSave={(fields) => void saveDraft(skill().id, fields)}
          deleting={deleting()}
          onDelete={() => void remove(skill().id)}
        />
      )}
    </Show>
  );
}

/** What is wrong with each field; empty when it can be saved. `except` is the skill being edited. */
function fieldProblems(
  t: Translate,
  values: SkillFieldValues,
  skills: readonly SkillItem[],
  except?: string,
): Partial<Record<keyof SkillFieldValues, string>> {
  const name = values.name.trim();
  const nameKey: CatalogKey | undefined =
    !SKILL_NAME_PATTERN.test(name) || name.length > SKILL_NAME_MAX
      ? 'skills.error.invalid_name'
      : skills.some((other) => other.id !== except && other.name.toLowerCase() === name)
        ? 'skills.error.already_exists'
        : undefined;
  const textKey = (
    text: string,
    max: number,
    empty: CatalogKey,
    long: CatalogKey,
  ): CatalogKey | undefined => (text.trim() === '' ? empty : text.length > max ? long : undefined);
  const descriptionKey = textKey(
    values.description,
    DESCRIPTION_MAX,
    'skills.error.empty_description',
    'skills.error.description_too_long',
  );
  const instructionsKey = textKey(
    values.instructions,
    INSTRUCTIONS_MAX,
    'skills.error.empty_instructions',
    'skills.error.instructions_too_long',
  );
  return {
    ...(nameKey ? { name: t(nameKey) } : {}),
    ...(descriptionKey ? { description: t(descriptionKey) } : {}),
    ...(instructionsKey ? { instructions: t(instructionsKey) } : {}),
  };
}

/** Name, description and instructions; `children` come under the instructions. */
function SkillFields(props: {
  readonly values: SkillFieldValues;
  readonly problems: Partial<Record<keyof SkillFieldValues, string>>;
  readonly instructionsNote: string;
  readonly disabled?: boolean;
  readonly onPatch: (patch: Partial<SkillFieldValues>) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly children?: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <>
      <div class="ura-set-command-prompt">
        <Input
          label={t('skills.field.name.label')}
          value={props.values.name}
          spellcheck={false}
          disabled={props.disabled}
          helperText={t('skills.field.name.helper')}
          error={props.problems.name}
          onInput={(value) => props.onPatch({ name: value })}
          onKeyDown={props.onKeyDown}
        />
      </div>
      <div class="ura-set-command-prompt ura-set-short-text">
        <Textarea
          label={t('skills.field.description.label')}
          value={props.values.description}
          disabled={props.disabled}
          helperText={t('skills.field.description.helper')}
          error={props.problems.description}
          onInput={(value) => props.onPatch({ description: value })}
          onKeyDown={props.onKeyDown}
        />
      </div>
      <div class="ura-set-command-prompt">
        <Textarea
          label={t('skills.field.instructions.label')}
          mono
          spellcheck={false}
          value={props.values.instructions}
          disabled={props.disabled}
          helperText={props.instructionsNote}
          error={props.problems.instructions}
          onInput={(value) => props.onPatch({ instructions: value })}
          onKeyDown={props.onKeyDown}
        />
        {props.children}
      </div>
    </>
  );
}

function AddSkill(props: {
  readonly skills: readonly SkillItem[];
  readonly onCreated: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const [values, setValues] = createSignal<SkillFieldValues>({
    name: '',
    description: '',
    instructions: '',
  });
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const problems = () => fieldProblems(t, values(), props.skills);
  const submit = async (): Promise<void> => {
    setTried(true);
    if (busy() || Object.keys(problems()).length > 0) return;
    setBusy(true);
    setSaveError(null);
    try {
      const { name, description, instructions } = values();
      await rpc.call('skills.create', {
        name: name.trim(),
        description: description.trim(),
        instructions,
      });
      props.onCreated();
    } catch (error) {
      setSaveError(codeOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form ura-set-page-in">
      <section class="ura-set-section" aria-labelledby="ura-set-h-new-skill">
        <h3 id="ura-set-h-new-skill" class="ura-set-section-title">
          {t('skills.section.title')}
        </h3>
        <PropertyGroup label={t('skills.section.title')}>
          <SkillFields
            values={values()}
            problems={tried() ? problems() : {}}
            instructionsNote={t('skills.field.instructions.helper')}
            disabled={busy()}
            onPatch={(patch) => {
              setSaveError(null);
              setValues((prev) => ({ ...prev, ...patch }));
            }}
            onKeyDown={(event) => {
              if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey)) return;
              event.preventDefault();
              void submit();
            }}
          />
        </PropertyGroup>
      </section>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status">
          <Show when={saveError()} fallback={t('skills.add.footer')}>
            {(code) => <span class="ura-set-error-text">{t(errorKey(code()))}</span>}
          </Show>
        </p>
        <Button variant="primary" disabled={busy()} onClick={() => void submit()}>
          {t('skills.add.save')}
        </Button>
      </footer>
    </div>
  );
}

function SkillEditor(props: {
  readonly skill: SkillItem;
  readonly skills: readonly SkillItem[];
  readonly draft: Draft | undefined;
  readonly opening: boolean;
  readonly loadError: string | null;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly on: boolean;
  readonly onRetry: () => void;
  readonly onSwitch: (on: boolean) => void;
  readonly onPatch: (patch: Partial<Pick<Draft, 'name' | 'description' | 'instructions'>>) => void;
  readonly onDiscard: () => void;
  readonly onSave: (fields: SkillFieldValues) => void;
  readonly deleting: boolean;
  readonly onDelete: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const problems = () =>
    props.draft ? fieldProblems(t, props.draft, props.skills, props.skill.id) : {};
  const dirty = (): boolean => props.draft !== undefined && isDirty(props.draft);
  const canSave = (): boolean => dirty() && !props.saving && Object.keys(problems()).length === 0;
  const save = (): void => {
    const draft = props.draft;
    if (!draft || !canSave()) return;
    props.onSave({
      name: draft.name.trim(),
      description: draft.description.trim(),
      instructions: draft.instructions,
    });
  };
  const saveKey = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    save();
  };
  const deleteNote = (): string => {
    const copies = props.draft?.base.copies ?? 1;
    return copies > 1
      ? t('skills.delete.infoCopies', { count: copies, from: fromLabel(t, props.skill) })
      : t('skills.delete.info', { from: fromLabel(t, props.skill) });
  };
  const copyNote = (): string => {
    const copies = props.draft?.base.copies ?? 1;
    return copies > 1
      ? t('skills.field.instructions.helperCopies', { count: copies })
      : t('skills.field.instructions.helper');
  };

  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-page-in">
      <section class="ura-set-section" aria-labelledby="ura-set-h-skill">
        <h3 id="ura-set-h-skill" class="ura-set-section-title">
          {t('skills.section.title')}
        </h3>
        <PropertyGroup label={t('skills.section.title')}>
          <PropertyRow
            label={t('skills.on.label', { name: props.skill.name })}
            description={t('skills.on.info')}
            settingId="skills.on"
            leading={rowIcon(Power)}
          >
            <Switch
              ariaLabel={t('skills.on.label', { name: props.skill.name })}
              checked={props.on}
              onChange={(on) => props.onSwitch(on)}
            />
          </PropertyRow>
          <Show
            when={props.draft}
            fallback={
              <Show
                when={props.opening}
                fallback={
                  <div class="ura-set-command-prompt" role="status">
                    <p class="ura-set-error-text">{t(errorKey(props.loadError ?? 'failed'))}</p>
                    <Button variant="secondary" onClick={() => props.onRetry()}>
                      {t('settingsShared.retry')}
                    </Button>
                  </div>
                }
              >
                <p class="ura-set-section-note" role="status">
                  {t('skills.loading')}
                </p>
              </Show>
            }
          >
            {(draft) => (
              <>
                <SkillFields
                  values={draft()}
                  problems={problems()}
                  instructionsNote={copyNote()}
                  onPatch={props.onPatch}
                  onKeyDown={saveKey}
                >
                  <Show when={props.saveError}>
                    {(code) => (
                      <p class="ura-set-error-text" role="status">
                        {t(errorKey(code()))}
                      </p>
                    )}
                  </Show>
                  <Collapse open={dirty()} fade>
                    <div class="ura-set-repo-actions">
                      <span class="ura-set-section-note" role="status">
                        {dirty() ? t('skills.status.unsaved') : ''}
                      </span>
                      <Button variant="ghost" onClick={() => props.onDiscard()}>
                        {t('skills.discard')}
                      </Button>
                      <Button variant="primary" disabled={!canSave()} onClick={save}>
                        {t('skills.save')}
                      </Button>
                    </div>
                  </Collapse>
                </SkillFields>
              </>
            )}
          </Show>
        </PropertyGroup>
      </section>
      <ResetSection
        id="skill"
        action="delete"
        label={t('skills.delete.label')}
        description={deleteNote()}
        ariaLabel={t('skills.delete.aria', { name: props.skill.name })}
        disabled={props.deleting || props.saving}
        onConfirm={props.onDelete}
      />
    </div>
  );
}
