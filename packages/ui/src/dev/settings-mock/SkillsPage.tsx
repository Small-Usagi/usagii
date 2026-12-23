/**
 * Skills mock: found on disk (`skills.list`), switched on or off here, and edited on a page each. A skill is a file, so
 * edits are only written on Save. `&skills=none` shows it empty.
 */
import { createMemo, createSignal, createStore, Show } from 'solid-js';
import { Button, Input, Switch, Textarea } from '../../components/primitives';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { FolderOpen, Power, Sparkles } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { ItemList, ListHead, useSubpage } from './ItemList';
import { MOCK_PARAMS } from './mock-state';
import { rowIcon } from './row-icon';

/** The parts of a `SKILL.md` the page edits. */
interface SkillText {
  name: string;
  description: string;
  instructions: string;
}

interface Skill extends SkillText {
  readonly id: string;
  /** Whose folder it was found in. */
  readonly from: string;
  /** The project whose repo it comes with; the others are the user's own. */
  readonly project?: string;
  on: boolean;
  /** Edits not written to the file yet; kept when the page closes. */
  draft: SkillText | null;
}

const SKILLS: readonly Omit<Skill, 'id' | 'on' | 'draft'>[] = [
  {
    name: 'code-review',
    description: 'Reviews a change for bugs, security and style.',
    instructions:
      '# Code review\n\n1. Read the whole change first.\n2. Look for bugs, then security, then style.\n3. Report the worst problem at the top.',
    from: 'Claude Code and Codex',
  },
  {
    name: 'pdf',
    description: 'Reads, fills in and creates PDF files.',
    instructions: '# PDF\n\nUse the scripts in this folder. Never overwrite the original file.',
    from: 'Claude Code',
  },
  {
    name: 'release-notes',
    description: 'Writes release notes from merged pull requests.',
    instructions: '# Release notes\n\nGroup changes into New, Better and Fixed.',
    from: 'Usagii',
  },
  {
    name: 'design-check',
    description: "Checks new screens against this repo's design rules.",
    instructions: '# Design check\n\nCompare new screens with docs/DESIGN_SYSTEM.md.',
    from: 'this repo',
    project: 'usagii',
  },
];

/** Lives in the mock root, so values survive switching sections. */
export function createSkillMock() {
  const [skills, setSkills] = createStore<Skill[]>(
    MOCK_PARAMS.get('skills') === 'none'
      ? []
      : SKILLS.map((skill) => ({ ...skill, id: skill.name, on: true, draft: null })),
  );
  const change = (id: string, apply: (skill: Skill) => void) =>
    setSkills((draft) => {
      const skill = draft.find((entry) => entry.id === id);
      if (skill) apply(skill);
    });
  return {
    skills,
    setOn: (id: string, on: boolean) =>
      change(id, (skill) => {
        skill.on = on;
      }),
    edit: (id: string, patch: Partial<SkillText>) =>
      change(id, (skill) => {
        const { name, description, instructions } = skill.draft ?? skill;
        const next = { name, description, instructions, ...patch };
        const same =
          next.name === skill.name &&
          next.description === skill.description &&
          next.instructions === skill.instructions;
        skill.draft = same ? null : next;
      }),
    save: (id: string) =>
      change(id, (skill) => {
        if (!skill.draft) return;
        skill.name = skill.draft.name.trim();
        skill.description = skill.draft.description.trim();
        skill.instructions = skill.draft.instructions;
        skill.draft = null;
      }),
    discard: (id: string) =>
      change(id, (skill) => {
        skill.draft = null;
      }),
  };
}
export type SkillMockApi = ReturnType<typeof createSkillMock>;

export function SkillsPage(props: { readonly api: SkillMockApi }) {
  const own = () => props.api.skills.filter((skill) => !skill.project);
  const [openId, setOpenId] = createSignal<string>();
  const open = createMemo(() => props.api.skills.find((skill) => skill.id === openId()));
  useSubpage(
    () => {
      const skill = open();
      return skill ? { title: skill.name, description: `From ${skill.from}.` } : null;
    },
    () => setOpenId(undefined),
  );
  return (
    <Show
      when={!open()}
      fallback={
        <Show when={open()}>{(skill) => <SkillPage api={props.api} skill={skill()} />}</Show>
      }
    >
      <div class="ura-set-sections ura-set-sections-single">
        <section class="ura-set-section" aria-labelledby="ura-set-h-skills">
          <ListHead
            id="ura-set-h-skills"
            title="Your skills"
            note="Type $ in a chat to use one. Skills that come with a repo are on its Project page."
          >
            <Button
              variant="ghost"
              leadingIcon={<FolderOpen class="stroke-icon w-4 h-4" aria-hidden="true" />}
            >
              Open folder
            </Button>
          </ListHead>
          <Show
            when={own().length > 0}
            fallback={
              <p class="ura-set-usage-empty">
                No skills found. Put a skill's folder in your skills folder and it shows up here.
              </p>
            }
          >
            <ItemList
              label="Your skills"
              items={own().map((skill) => ({
                id: skill.id,
                name: skill.name,
                note: `${skill.draft ? 'Not saved yet. ' : ''}${skill.description} From ${skill.from}.`,
                glyph: Sparkles,
                on: skill.on,
              }))}
              onOpen={setOpenId}
              onSwitch={props.api.setOn}
            />
          </Show>
        </section>
      </div>
    </Show>
  );
}

function SkillPage(props: { readonly api: SkillMockApi; readonly skill: Skill }) {
  const text = (): SkillText => props.skill.draft ?? props.skill;
  const dirty = () => props.skill.draft !== null;
  const errors = () => {
    const { name, description, instructions } = text();
    return {
      name: !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name.trim())
        ? 'Use small letters, numbers and dashes, like code-review.'
        : props.api.skills.some(
              (other) => other.id !== props.skill.id && other.name === name.trim(),
            )
          ? 'Another skill has this name.'
          : undefined,
      description: description.trim()
        ? undefined
        : 'Agents need this to know when to use the skill.',
      instructions: instructions.trim() ? undefined : 'Write what the agent should do.',
    };
  };
  const canSave = () => dirty() && !Object.values(errors()).some(Boolean);
  const saveKey = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (canSave()) props.api.save(props.skill.id);
  };
  const edit = (key: keyof SkillText) => (value: string) =>
    props.api.edit(props.skill.id, { [key]: value });
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-page-in">
      <section class="ura-set-section" aria-labelledby="ura-set-h-skill">
        <h3 id="ura-set-h-skill" class="ura-set-section-title">
          Skill
        </h3>
        <PropertyGroup label="Skill">
          <PropertyRow
            label={`Use ${props.skill.name}`}
            description="A project can switch it on or off for itself."
            settingId="skills.on"
            leading={rowIcon(Power)}
          >
            <Switch
              ariaLabel={`Use ${props.skill.name}`}
              checked={props.skill.on}
              onChange={(on) => props.api.setOn(props.skill.id, on)}
            />
          </PropertyRow>
          <div class="ura-set-command-prompt">
            <Input
              label="Name"
              value={text().name}
              spellcheck={false}
              helperText="What you type after the $."
              error={errors().name}
              onInput={edit('name')}
              onKeyDown={saveKey}
            />
          </div>
          <div class="ura-set-command-prompt ura-set-short-text">
            <Textarea
              label="Description"
              value={text().description}
              helperText="Agents read this to decide when to use the skill."
              error={errors().description}
              onInput={edit('description')}
              onKeyDown={saveKey}
            />
          </div>
          <div class="ura-set-command-prompt">
            <Textarea
              label="Instructions"
              mono
              spellcheck={false}
              value={text().instructions}
              helperText={`Saved in the skill's file. ${
                props.skill.from.includes(' and ')
                  ? `${props.skill.from} each have a copy, and both are changed.`
                  : `${props.skill.from} uses the same file.`
              }`}
              error={errors().instructions}
              onInput={edit('instructions')}
              onKeyDown={saveKey}
            />
            <Collapse open={dirty()} fade>
              <div class="ura-set-repo-actions">
                <span class="ura-set-section-note" role="status">
                  {dirty() ? 'Not saved yet' : ''}
                </span>
                <Button variant="ghost" onClick={() => props.api.discard(props.skill.id)}>
                  Discard
                </Button>
                <Button
                  variant="primary"
                  disabled={!canSave()}
                  onClick={() => props.api.save(props.skill.id)}
                >
                  Save
                </Button>
              </div>
            </Collapse>
          </div>
        </PropertyGroup>
      </section>
    </div>
  );
}
