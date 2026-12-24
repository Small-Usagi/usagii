/**
 * Settings → Skills: the app's own skills, and the user's in their groups. Each has a page that says when agents may
 * use it; the user's own can also be added, edited and deleted. Edits stay in the page until Save or Ctrl+S, which writes them to every file that holds the
 * skill.
 */
import type { JSX } from '@solidjs/web';
import {
  SKILL_NAME_MAX,
  SKILL_NAME_PATTERN,
  type SkillItem,
  type SkillText,
  type SkillUse,
  skillKey,
} from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import {
  Button,
  Input,
  SegmentedControl,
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
import { GroupRow, groupItems } from './shared/ItemGroups';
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

/** What the user reads about a skill; built-in ones have a text in every language. */
const describe = (t: Translate, skill: SkillItem): string =>
  skill.scope === 'builtin'
    ? t(`skills.builtIn.${skill.name}` as CatalogKey)
    : skill.description.trim();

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
        description:
          skill.scope === 'builtin'
            ? describe(t, skill)
            : t('skills.from.one', { from: fromLabel(t, skill) }),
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

  const [useError, setUseError] = createSignal(false);
  const setUse = async (id: string, use: SkillUse | 'on'): Promise<void> => {
    setUseError(false);
    try {
      const text = await rpc.call('skills.setUse', { id, use });
      if (!alive) return;
      // The choice is in the file, so text that is being edited goes on from the new revision.
      setDrafts((prev) => {
        const draft = prev[id];
        return draft ? { ...prev, [id]: { ...draft, base: text } } : prev;
      });
    } catch {
      if (alive) setUseError(true);
    }
    if (alive) reload();
  };

  const groups = () => setting.value().groups;
  const setGroup = (key: string, group: string | undefined): void => {
    if (!setting.ready()) return;
    const { [key]: _dropped, ...rest } = groups();
    void setting.save({ groups: group ? { ...rest, [key]: group } : rest });
  };
  const builtIn = createMemo(() => skills().filter((skill) => skill.scope === 'builtin'));
  const sorted = createMemo(() =>
    groupItems(
      skills().filter((skill) => skill.scope !== 'builtin'),
      (skill) => (skill.scope === 'plugin' ? undefined : groups()[skill.key]),
    ),
  );
  const groupNames = () => sorted().groups.map((group) => group.name);
  const noteOf = (skill: SkillItem): string => {
    const draft = drafts()[skill.id];
    const description = (draft?.description ?? describe(t, skill)).trim();
    const waits = skill.use === 'ask' && skill.scope !== 'plugin';
    return [
      draft !== undefined && isDirty(draft) ? t('skills.item.unsavedPrefix') : '',
      waits ? t('skills.item.askPrefix') : '',
      skill.scope === 'builtin'
        ? description
        : t('skills.item.note', {
            description: description || t('skills.item.noDescription'),
            from: fromLabel(t, skill),
          }),
    ].join('');
  };
  const SkillList = (props: { label: string; items: readonly SkillItem[] }): JSX.Element => (
    <ItemList
      label={props.label}
      items={props.items.map((skill) => ({
        id: skill.id,
        name: skill.name,
        note: noteOf(skill),
        glyph: Sparkles,
        ...(skill.scope === 'plugin' ? { open: false } : { on: skill.use !== 'off' }),
      }))}
      onOpen={openSkill}
      onSwitch={(id, on) => void setUse(id, on ? 'on' : 'off')}
    />
  );

  return (
    <Show
      when={!adding() && open()}
      fallback={
        <Show
          when={!adding()}
          fallback={
            <AddSkill
              skills={skills()}
              groups={groupNames()}
              onCreated={(name, group) => {
                if (group) setGroup(skillKey(name), group);
                setAdding(false);
                reload();
              }}
            />
          }
        >
          <div class="ura-set-sections ura-set-sections-single">
            <Show when={useError()}>
              <p class="ura-set-error-text" role="status">
                {t('skills.error.use')}
              </p>
            </Show>
            <Show when={builtIn().length > 0}>
              <section class="ura-set-section" aria-labelledby="ura-set-h-usagii-skills">
                <ListHead
                  id="ura-set-h-usagii-skills"
                  title={t('slash.group.usagii')}
                  note={t('settingsShared.group.builtIn')}
                />
                <SkillList label={t('slash.group.usagii')} items={builtIn()} />
              </section>
            </Show>
            <For each={sorted().groups} keyed={(group) => group.name}>
              {(group) => (
                <section class="ura-set-section" aria-label={group().name}>
                  <h3 class="ura-set-section-title">{group().name}</h3>
                  <SkillList label={group().name} items={group().items} />
                </section>
              )}
            </For>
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
              <Show when={sorted().rest.length > 0}>
                <SkillList label={t('skills.list.title')} items={sorted().rest} />
              </Show>
              <Show when={ready()}>
                <DashedAddButton
                  bare
                  label={t('skills.add.label')}
                  empty={skills().length === builtIn().length}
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
          useError={useError()}
          group={groups()[skill().key]}
          groups={groupNames()}
          onRetry={() => openSkill(skill().id)}
          onUse={(use) => void setUse(skill().id, use)}
          onGroup={(group) => setGroup(skill().key, group)}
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
      : skills.some(
            (other) =>
              other.id !== except && other.scope !== 'builtin' && other.name.toLowerCase() === name,
          )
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
  /** Rows between the name and the description. */
  readonly rows?: JSX.Element;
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
      {props.rows}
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
  readonly groups: readonly string[];
  readonly onCreated: (name: string, group: string | undefined) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const [values, setValues] = createSignal<SkillFieldValues>({
    name: '',
    description: '',
    instructions: '',
  });
  const [group, setGroup] = createSignal<string>();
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
      props.onCreated(name, group());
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
            rows={
              <GroupRow
                settingId="skills.group"
                value={group()}
                groups={props.groups}
                description={t('skills.field.group.info')}
                onSave={setGroup}
              />
            }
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
  readonly useError: boolean;
  readonly group: string | undefined;
  readonly groups: readonly string[];
  readonly onRetry: () => void;
  readonly onUse: (use: SkillUse) => void;
  readonly onGroup: (group: string | undefined) => void;
  readonly onPatch: (patch: Partial<Pick<Draft, 'name' | 'description' | 'instructions'>>) => void;
  readonly onDiscard: () => void;
  readonly onSave: (fields: SkillFieldValues) => void;
  readonly deleting: boolean;
  readonly onDelete: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const problems = () =>
    props.draft ? fieldProblems(t, props.draft, props.skills, props.skill.id) : {};
  const builtIn = (): boolean => props.skill.scope === 'builtin';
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
            label={t('skills.use.label')}
            description={
              <span role="status">
                <Show
                  when={props.useError}
                  fallback={t(`skills.use.${props.skill.use}.info`, { name: props.skill.name })}
                >
                  <span class="ura-set-error-text">{t('skills.error.use')}</span>
                </Show>
              </span>
            }
            settingId="skills.use"
            leading={rowIcon(Power)}
          >
            <SegmentedControl<SkillUse>
              ariaLabel={t('skills.use.label')}
              value={props.skill.use}
              options={(['auto', 'ask', 'off'] as const).map((value) => ({
                value,
                label: t(`skills.use.${value}`),
              }))}
              onChange={props.onUse}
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
              <Show
                when={!builtIn()}
                fallback={
                  <div class="ura-set-command-prompt">
                    <Textarea
                      label={t('skills.field.instructions.label')}
                      mono
                      readOnly
                      value={draft().instructions}
                      helperText={t('skills.builtIn.readOnly')}
                      onInput={() => undefined}
                    />
                  </div>
                }
              >
                <SkillFields
                  rows={
                    <GroupRow
                      settingId="skills.group"
                      value={props.group}
                      groups={props.groups}
                      description={t('skills.field.group.info')}
                      onSave={props.onGroup}
                    />
                  }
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
              </Show>
            )}
          </Show>
        </PropertyGroup>
        <Show when={!builtIn()}>
          <p class="ura-set-section-note">{t('skills.use.note')}</p>
        </Show>
      </section>
      <Show when={!builtIn()}>
        <ResetSection
          id="skill"
          action="delete"
          label={t('skills.delete.label')}
          description={deleteNote()}
          ariaLabel={t('skills.delete.aria', { name: props.skill.name })}
          disabled={props.deleting || props.saving}
          onConfirm={props.onDelete}
        />
      </Show>
    </div>
  );
}
