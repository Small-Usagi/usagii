/**
 * Settings → Skills: the app's own skills, and the user's in their groups. Each has a page that says when agents may
 * use it; the user's own can also be added, edited and deleted. Edits stay in the page until Save or Ctrl+S, which
 * writes them to every file that holds the skill.
 */
import type { JSX } from '@solidjs/web';
import {
  AGENT_SKILLS_MAX,
  SKILL_NAME_MAX,
  SKILL_NAME_PATTERN,
  type SkillItem,
  type SkillText,
  type SkillUse,
  skillKey,
} from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { AppCallError, useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import { DashedAddButton } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { PropertyRow } from '../../primitives/form';
import { FolderOpen, Power, Sparkles } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { useLeaveGuard } from '../../primitives/tabs';
import { ItemIdentity, ItemOptions, ItemSaveBar, ItemText, onSaveKey } from './shared/ItemEditor';
import { type GroupChoice, GroupRow, groupChoices, groupItems } from './shared/ItemGroups';
import { ItemList, ListHead, useSubpage } from './shared/ItemList';
import { ResetSection, rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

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

const draftOf = (base: SkillText): Draft => ({
  base,
  name: base.name,
  description: base.description,
  instructions: base.instructions,
});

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
  const [draft, setDraft] = createSignal<Draft | null>(null);
  const [opening, setOpening] = createSignal(false);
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
    setSaveError(null);
    setDraft(null);
    setOpening(true);
    void rpc.call('skills.read', { id }).then(
      (text) => {
        if (!alive || seq !== openSeq || openId() !== id) return;
        setDraft(draftOf(text));
        setOpening(false);
      },
      () => {
        if (!alive || seq !== openSeq || openId() !== id) return;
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
      return skill.scope === 'builtin'
        ? { title: skill.name, description: describe(t, skill) }
        : {
            title: t('skills.edit.title'),
            description: t('skills.from.one', { from: fromLabel(t, skill) }),
          };
    },
    () => {
      setAdding(false);
      openSeq += 1;
      setOpenId(null);
      setDraft(null);
      setOpening(false);
      setSaveError(null);
    },
  );

  const patchDraft = (patch: Partial<SkillFieldValues>): void => {
    setSaveError(null);
    setDraft((prev) => prev && { ...prev, ...patch });
  };

  const discardDraft = (): void => {
    setSaveError(null);
    setDraft((prev) => prev && draftOf(prev.base));
  };

  const saveDraft = async (id: string, fields: SkillFieldValues): Promise<boolean> => {
    const sent = draft();
    if (!sent || saving()) return false;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await rpc.call('skills.save', {
        id,
        revision: sent.base.revision,
        name: fields.name,
        description: fields.description,
        instructions: fields.instructions,
      });
      if (!alive) return true;
      // Letters typed during the save go on from the new file.
      setDraft((now) => (now === sent || !now ? now && draftOf(saved) : { ...now, base: saved }));
      reload();
      return true;
    } catch (error) {
      if (alive && openId() === id) setSaveError(codeOf(error));
      return false;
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
    if (openId() === id) {
      setOpenId(null);
      setDraft(null);
    }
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
      setDraft((now) => (now && openId() === id ? { ...now, base: text } : now));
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
  /** Automatic skills past what an agent is told about; those of other apps' folders are found by those apps. */
  const leftOut = createMemo(
    () =>
      skills().filter(
        (skill) =>
          skill.use === 'auto' && skill.scope !== 'plugin' && skill.origins.includes('usagii'),
      ).length - AGENT_SKILLS_MAX,
  );
  const loading = (): boolean => !ready() && loadError() === null;
  const builtIn = createMemo(() => skills().filter((skill) => skill.scope === 'builtin'));
  const sorted = createMemo(() =>
    groupItems(
      skills().filter((skill) => skill.scope !== 'builtin'),
      (skill) => (skill.scope === 'plugin' ? undefined : groups()[skill.key]),
    ),
  );
  const choices = () => groupChoices(sorted().groups);
  const noteOf = (skill: SkillItem): string => {
    const description = describe(t, skill);
    const waits = skill.use === 'ask' && skill.scope !== 'plugin';
    return [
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
              groups={choices()}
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
            <Show when={leftOut() > 0}>
              <p class="ura-set-section-note" role="status">
                {t('skills.leftOut', { max: AGENT_SKILLS_MAX, count: leftOut() })}
              </p>
            </Show>
            <Show when={loading() || builtIn().length > 0}>
              <section class="ura-set-section" aria-labelledby="ura-set-h-usagii-skills">
                <ListHead
                  first
                  id="ura-set-h-usagii-skills"
                  title={t('slash.group.usagii')}
                  note={t('settingsShared.group.builtIn')}
                />
                <Show when={!loading()} fallback={<ListSkeleton />}>
                  <SkillList label={t('slash.group.usagii')} items={builtIn()} />
                </Show>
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
                first={!loading() && builtIn().length === 0}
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
              <Show when={loading()}>
                <ListSkeleton />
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
          draft={draft()}
          opening={opening()}
          saving={saving()}
          saveError={saveError()}
          useError={useError()}
          group={groups()[skill().key]}
          groups={choices()}
          onRetry={() => openSkill(skill().id)}
          onUse={(use) => void setUse(skill().id, use)}
          onGroup={(group) => setGroup(skill().key, group)}
          onPatch={patchDraft}
          onDiscard={discardDraft}
          onSave={(fields) => saveDraft(skill().id, fields)}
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

/** The card with the name and the description. */
function SkillIdentity(props: {
  readonly values: SkillFieldValues;
  readonly problems: Partial<Record<keyof SkillFieldValues, string>>;
  readonly isNew?: boolean;
  readonly disabled?: boolean;
  readonly onPatch: (patch: Partial<SkillFieldValues>) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <ItemIdentity
      label={t('skills.section.title')}
      settingId="skills"
      sign="$"
      name={{
        label: t('skills.field.name.label'),
        info: t('skills.field.name.helper'),
        value: props.values.name,
        placeholder: t('skills.field.name.placeholder'),
        error: props.problems.name,
        onInput: (name) => props.onPatch({ name }),
      }}
      description={{
        label: t('skills.field.description.label'),
        info: t('skills.field.description.helper'),
        value: props.values.description,
        error: props.problems.description,
        onInput: (description) => props.onPatch({ description }),
      }}
      isNew={props.isNew}
      disabled={props.disabled}
      onKeyDown={props.onKeyDown}
    />
  );
}

function AddSkill(props: {
  readonly skills: readonly SkillItem[];
  readonly groups: readonly GroupChoice[];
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
  const shown = () => (tried() ? problems() : {});
  const patch = (next: Partial<SkillFieldValues>): void => {
    setSaveError(null);
    setValues((prev) => ({ ...prev, ...next }));
  };
  const submit = async (): Promise<boolean> => {
    setTried(true);
    if (busy() || Object.keys(problems()).length > 0) return false;
    setBusy(true);
    setSaveError(null);
    try {
      const { name, description, instructions } = values();
      await rpc.call('skills.create', {
        name: name.trim(),
        description: description.trim(),
        instructions,
      });
      props.onCreated(name.trim(), group());
      return true;
    } catch (error) {
      setSaveError(codeOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const saveKey = onSaveKey(() => void submit());
  useLeaveGuard(() => Object.values(values()).some((text) => text.trim() !== ''), submit, busy);
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form">
      <SkillIdentity
        isNew
        values={values()}
        problems={shown()}
        disabled={busy()}
        onPatch={patch}
        onKeyDown={saveKey}
      />
      <ItemOptions>
        <GroupRow
          settingId="skills.group"
          value={group()}
          groups={props.groups}
          description={t('skills.field.group.info')}
          onSave={setGroup}
        />
      </ItemOptions>
      <ItemText
        field={{
          label: t('skills.field.instructions.label'),
          info: t('skills.field.instructions.helper'),
          value: values().instructions,
          error: shown().instructions,
          onInput: (instructions) => patch({ instructions }),
        }}
        disabled={busy()}
        onKeyDown={saveKey}
      />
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
  /** Null until the skill's file is read. */
  readonly draft: Draft | null;
  readonly opening: boolean;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly useError: boolean;
  readonly group: string | undefined;
  readonly groups: readonly GroupChoice[];
  readonly onRetry: () => void;
  readonly onUse: (use: SkillUse) => void;
  readonly onGroup: (group: string | undefined) => void;
  readonly onPatch: (patch: Partial<SkillFieldValues>) => void;
  readonly onDiscard: () => void;
  readonly onSave: (fields: SkillFieldValues) => Promise<boolean>;
  readonly deleting: boolean;
  readonly onDelete: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const builtIn = (): boolean => props.skill.scope === 'builtin';
  const problems = () =>
    props.draft && !builtIn() ? fieldProblems(t, props.draft, props.skills, props.skill.id) : {};
  const dirty = (): boolean => props.draft !== null && isDirty(props.draft);
  const canSave = (): boolean => dirty() && !props.saving && Object.keys(problems()).length === 0;
  const save = async (): Promise<boolean> => {
    const draft = props.draft;
    if (!draft || !canSave()) return false;
    return props.onSave({
      name: draft.name.trim(),
      description: draft.description.trim(),
      instructions: draft.instructions,
    });
  };
  const saveKey = onSaveKey(() => void save());
  useLeaveGuard(dirty, save, () => props.saving);
  const copies = (): number => props.draft?.base.copies ?? 1;
  const deleteNote = (): string =>
    copies() > 1
      ? t('skills.delete.infoCopies', { count: copies(), from: fromLabel(t, props.skill) })
      : t('skills.delete.info', { from: fromLabel(t, props.skill) });
  const textNote = (): string => {
    if (builtIn()) return t('skills.builtIn.readOnly');
    return copies() > 1
      ? t('skills.field.instructions.helperCopies', { count: copies() })
      : t('skills.field.instructions.helper');
  };
  const errorText = (): string | undefined =>
    props.saveError === null ? undefined : t(errorKey(props.saveError));

  return (
    <div class="ura-set-sections ura-set-sections-single">
      <Show
        when={props.draft}
        fallback={
          <Show
            when={props.opening}
            fallback={
              <div class="ura-set-command-prompt" role="status">
                <p class="ura-set-error-text">{t('skills.error.load')}</p>
                <Button variant="secondary" onClick={() => props.onRetry()}>
                  {t('settingsShared.retry')}
                </Button>
              </div>
            }
          >
            <ListSkeleton count={2} />
          </Show>
        }
      >
        {(draft) => (
          <Show when={!builtIn()}>
            <SkillIdentity
              values={draft()}
              problems={problems()}
              onPatch={props.onPatch}
              onKeyDown={saveKey}
            />
          </Show>
        )}
      </Show>
      <ItemOptions note={builtIn() ? undefined : t('skills.use.note')}>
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
        <Show when={!builtIn()}>
          <GroupRow
            settingId="skills.group"
            value={props.group}
            groups={props.groups}
            description={t('skills.field.group.info')}
            onSave={props.onGroup}
          />
        </Show>
      </ItemOptions>
      <Show when={props.draft}>
        {(draft) => (
          <ItemText
            field={{
              label: t('skills.field.instructions.label'),
              info: textNote(),
              value: draft().instructions,
              error: problems().instructions,
              onInput: (instructions) => props.onPatch({ instructions }),
            }}
            readOnly={builtIn()}
            onKeyDown={saveKey}
          />
        )}
      </Show>
      <Show when={!builtIn()}>
        <Show when={!dirty() && errorText()}>
          <p class="ura-set-error-text" role="status">
            {errorText()}
          </p>
        </Show>
        <ResetSection
          id="skill"
          action="delete"
          label={t('skills.delete.label')}
          description={deleteNote()}
          ariaLabel={t('skills.delete.aria', { name: props.skill.name })}
          disabled={props.deleting || props.saving}
          onConfirm={props.onDelete}
        />
        <ItemSaveBar
          dirty={dirty()}
          canSave={canSave()}
          error={errorText()}
          onDiscard={props.onDiscard}
          onSave={() => void save()}
        />
      </Show>
    </div>
  );
}
