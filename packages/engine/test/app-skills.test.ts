import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_SKILLS_MAX, type AppSettingValue } from '@usagii/shared';
import { AppError, AppRouter } from '../src/app/router';
import {
  agentSkillList,
  attachSkills,
  SkillFileStore,
  serializeSkill,
  updateSkillFile,
} from '../src/app/skills';
import { watchFolder } from '../src/app/watch-folder';
import { BUILT_IN_SKILLS, writeBuiltInSkills } from '../src/skills/built-in-skills';
import { editCodexPolicy } from '../src/skills/codex-policy';
import { aggregateSkills, firstOfEachName } from '../src/skills/skill-aggregator';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type SkillSettings = AppSettingValue<'skills'>;

/** The `skills` settings, kept in memory. */
function memorySettings() {
  let value: SkillSettings = { enabled: {}, projectEnabled: {}, instructed: {}, groups: {} };
  const settings = {
    get: async () => value,
    patch: async (_key: string, patch: Partial<SkillSettings>) => {
      value = { ...value, ...patch };
      return { value, projects: {} };
    },
  } as unknown as Parameters<typeof attachSkills>[0]['settings'];
  return { settings, value: () => value };
}

function writeSkill(root: string, folder: string, content: string): string {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  writeFileSync(file, content, 'utf8');
  return file;
}

function expectCode(code: string, run: () => unknown): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe('skill files', () => {
  test('a multi-line description and instructions round-trip through the aggregator', () => {
    const home = tempDir('usagii-skill-home-');
    const store = new SkillFileStore(home);
    const id = store.create({
      name: 'code-review',
      description: 'Reviews a change.\nBugs first.',
      instructions: '# Code review\n\nRead the whole change first.',
    });
    const item = store.list().find((skill) => skill.id === id);
    expect(item).toMatchObject({
      name: 'code-review',
      description: 'Reviews a change.\nBugs first.',
      scope: 'user',
      origins: ['usagii'],
    });
    const text = store.read(id);
    expect(text.instructions).toBe('# Code review\n\nRead the whole change first.');
    expect(text.copies).toBe(1);
  });

  test('a save keeps frontmatter fields it does not edit', () => {
    const raw = '---\nname: pdf\ndescription: Reads PDFs.\nallowed-tools: Read\n---\nOld body.\n';
    const next = updateSkillFile(raw, 'pdf', 'Reads and fills PDFs.', 'New body.');
    expect(next).toContain('allowed-tools: Read');
    expect(next).toContain('description: Reads and fills PDFs.');
    expect(next).not.toContain('Old body.');
    expect(next.endsWith('---\nNew body.\n')).toBe(true);
    expect(serializeSkill('pdf', 'Line one\nLine two', 'Body.')).toContain('description: |\n');
  });
});

describe('SkillFileStore', () => {
  test('edits every copy of a skill together and refuses a stale save', () => {
    const home = tempDir('usagii-skill-copies-');
    const content = serializeSkill('pdf', 'Reads PDFs.', 'Use the scripts.');
    const usagii = writeSkill(join(home, '.usagii', 'skills'), 'pdf', content);
    const claude = writeSkill(join(home, '.claude', 'skills'), 'pdf', content);
    const store = new SkillFileStore(home);
    const [item] = store.list();
    expect(item?.origins.sort()).toEqual(['claude', 'usagii']);
    const text = store.read(item?.id ?? '');
    expect(text.copies).toBe(2);

    const saved = store.save({
      id: item?.id ?? '',
      revision: text.revision,
      name: 'pdf',
      description: 'Reads, fills and creates PDFs.',
      instructions: 'Use the scripts. Never overwrite the original.',
    });
    expect(saved.revision).not.toBe(text.revision);
    expect(saved.copies).toBe(2);
    for (const file of [usagii, claude]) {
      const onDisk = readFileSync(file, 'utf8');
      expect(onDisk).toContain('Reads, fills and creates PDFs.');
      expect(onDisk).toContain('Never overwrite the original.');
    }
    expectCode('conflict', () =>
      store.save({
        id: item?.id ?? '',
        revision: text.revision,
        name: 'pdf',
        description: 'Stale.',
        instructions: 'Stale.',
      }),
    );
    expectCode('already_exists', () =>
      store.create({ name: 'pdf', description: 'x', instructions: 'y' }),
    );
    expectCode('invalid_name', () =>
      store.create({ name: 'Bad Name', description: 'x', instructions: 'y' }),
    );
    expectCode('empty_description', () =>
      store.create({ name: 'ok', description: '  ', instructions: 'y' }),
    );
    expectCode('empty_instructions', () =>
      store.create({ name: 'ok', description: 'x', instructions: '  ' }),
    );
  });

  test('deletes the skill files and leaves a folder that still holds other files', () => {
    const home = tempDir('usagii-skill-delete-');
    const store = new SkillFileStore(home);
    const id = store.create({ name: 'release', description: 'Notes.', instructions: 'Write.' });
    const folder = join(home, '.usagii', 'skills', 'release');
    writeFileSync(join(folder, 'template.md'), 'Keep me.');
    store.delete(id);
    expect(store.list()).toEqual([]);
    expect(existsSync(join(folder, 'SKILL.md'))).toBe(false);
    expect(readFileSync(join(folder, 'template.md'), 'utf8')).toBe('Keep me.');
    expectCode('not_found', () => store.delete(id));
  });

  test('lists repo skills only with the project, and deletes only the repo copies there', () => {
    const home = tempDir('usagii-skill-project-home-');
    const project = tempDir('usagii-skill-project-');
    const repoFile = writeSkill(
      join(project, '.usagii', 'skills'),
      'design-check',
      serializeSkill('design-check', 'Checks screens.', 'Compare with the docs.'),
    );
    const store = new SkillFileStore(home);
    store.create({ name: 'mine', description: 'Mine.', instructions: 'Do it.' });
    expect(store.list().map((skill) => skill.name)).toEqual(['mine']);
    const withProject = store.list(project);
    expect(withProject.map((skill) => [skill.name, skill.scope])).toEqual([
      ['design-check', 'project'],
      ['mine', 'user'],
    ]);
    const repo = withProject.find((skill) => skill.scope === 'project');
    store.delete(repo?.id ?? '', project);
    expect(existsSync(repoFile)).toBe(false);
    expect(store.list().map((skill) => skill.name)).toEqual(['mine']);
  });
});

describe('skills on the app channel', () => {
  test('creates, reads, saves, deletes and opens the folder, announcing every change', async () => {
    const home = tempDir('usagii-skill-router-');
    const router = new AppRouter();
    let opened = 0;
    attachSkills({
      router,
      store: new SkillFileStore(home),
      settings: memorySettings().settings,
      openFolder: async () => {
        opened += 1;
      },
    });
    const events: string[] = [];
    router.subscribe((message) => {
      if (message.type === 'app.event') events.push(message.payload.topic);
    });

    const { id } = await router.call('skills.create', {
      name: 'standup',
      description: 'What changed.',
      instructions: 'Summarize.',
    });
    const text = await router.call('skills.read', { id });
    const saved = await router.call('skills.save', {
      id,
      revision: text.revision,
      name: 'daily',
      description: 'What changed.',
      instructions: 'Summarize in three points.',
    });
    expect(saved).toMatchObject({ id, name: 'daily', instructions: 'Summarize in three points.' });
    const own = async () =>
      (await router.call('skills.list', {})).skills
        .filter((skill) => skill.scope === 'user')
        .map((skill) => skill.name);
    expect(await own()).toEqual(['daily']);
    await router.call('skills.openFolder', {});
    expect(opened).toBe(1);
    await router.call('skills.delete', { id });
    expect(await own()).toEqual([]);
    expect(events).toEqual(['skills.changed', 'skills.changed', 'skills.changed']);
  });
});

describe('when a skill is used', () => {
  function setup() {
    const home = tempDir('usagii-skill-use-');
    const file = writeSkill(
      join(home, '.agents', 'skills'),
      'pdf',
      '---\nname: pdf\ndescription: Reads PDFs.\nallowed-tools: Read\n---\nBody.\n',
    );
    const router = new AppRouter();
    const memory = memorySettings();
    const store = new SkillFileStore(home);
    attachSkills({ router, store, settings: memory.settings, openFolder: async () => {} });
    const find = async (name: string) => {
      const { skills } = await router.call('skills.list', {});
      const skill = skills.find((entry) => entry.name === name);
      if (!skill) throw new Error(`no ${name}`);
      return skill;
    };
    return { home, file, router, store, memory, find };
  }
  const policyOf = (file: string) => join(file, '..', 'agents', 'openai.yaml');

  test('is written into the file and for Codex, and switching off and on brings it back', async () => {
    const { file, router, find } = setup();
    const { id, use } = await find('pdf');
    expect(use).toBe('auto');

    const asked = await router.call('skills.setUse', { id, use: 'ask' });
    expect((await find('pdf')).use).toBe('ask');
    expect(readFileSync(file, 'utf8')).toContain('disable-model-invocation: true');
    expect(readFileSync(file, 'utf8')).toContain('allowed-tools: Read');
    expect(readFileSync(policyOf(file), 'utf8')).toBe(
      'policy:\n  allow_implicit_invocation: false\n',
    );
    // The answer carries the new revision, so text being edited can still be saved.
    expect((await router.call('skills.read', { id })).revision).toBe(asked.revision);

    await router.call('skills.setUse', { id, use: 'off' });
    expect((await find('pdf')).use).toBe('off');
    await router.call('skills.setUse', { id, use: 'on' });
    expect((await find('pdf')).use).toBe('ask');

    await router.call('skills.setUse', { id, use: 'auto' });
    expect((await find('pdf')).use).toBe('auto');
    expect(readFileSync(file, 'utf8')).toBe(
      '---\nname: pdf\ndescription: Reads PDFs.\nallowed-tools: Read\n---\nBody.\n',
    );
    expect(existsSync(policyOf(file))).toBe(false);

    // Off keeps agents away as well, and on is automatic again.
    await router.call('skills.setUse', { id, use: 'off' });
    expect(readFileSync(file, 'utf8')).toContain('disable-model-invocation: true');
    await router.call('skills.setUse', { id, use: 'on' });
    expect((await find('pdf')).use).toBe('auto');
  });

  test('keeps the rest of a Codex file', () => {
    const raw = 'interface:\n  display_name: "PDF"\npolicy:\n  products: [codex]\n';
    const off = editCodexPolicy(raw, true);
    expect(off).toContain('policy:\n  allow_implicit_invocation: false\n  products: [codex]');
    expect(editCodexPolicy(off, true)).toBe(off);
    expect(editCodexPolicy(off, false)).toBe(raw);
  });

  test('a renamed skill keeps its choices and its group', async () => {
    const { router, memory, find } = setup();
    const { id } = await find('pdf');
    await router.call('skills.setUse', { id, use: 'off' });
    await memory.settings.patch('skills', { groups: { pdf: 'Office' } });
    const text = await router.call('skills.read', { id });
    const { copies: _copies, ...fields } = text;
    await router.call('skills.save', { ...fields, name: 'pdf-files' });
    expect((await find('pdf-files')).use).toBe('off');
    expect(memory.value().groups).toEqual({ 'pdf-files': 'Office' });
  });

  test('built-in skills are listed first, can be switched but not changed', async () => {
    const { router, find } = setup();
    const { skills } = await router.call('skills.list', {});
    expect(skills.slice(0, BUILT_IN_SKILLS.length).every((s) => s.scope === 'builtin')).toBe(true);
    const { id } = await find('change-settings');
    await router.call('skills.setUse', { id, use: 'ask' });
    expect((await find('change-settings')).use).toBe('ask');
    const { copies: _copies, ...text } = await router.call('skills.read', { id });
    expect(text.instructions).toContain("# Change Usagii's settings");
    await expect(router.call('skills.save', { ...text, name: 'mine' })).rejects.toThrow(
      new AppError('not_found'),
    );
    await expect(router.call('skills.delete', { id })).rejects.toThrow(new AppError('not_found'));
  });
});

describe('the skills an agent is told about', () => {
  test('are Usagii ones on automatic that its harness does not find itself', () => {
    const home = tempDir('usagii-skill-agent-');
    const own = (name: string, extra = '') =>
      `---\nname: ${name}\ndescription: Use for ${name}.\n${extra}---\nSecret steps.\n`;
    const usagii = join(home, '.usagii', 'skills');
    writeSkill(usagii, 'notes', own('notes'));
    writeSkill(usagii, 'waits', own('waits', 'disable-model-invocation: true\n'));
    writeSkill(usagii, 'both', own('both'));
    writeSkill(join(home, '.claude', 'skills'), 'both', own('both'));
    writeSkill(join(home, '.claude', 'skills'), 'theirs', own('theirs'));
    const settings: SkillSettings = {
      enabled: { 'use-subagents': false },
      projectEnabled: {},
      instructed: { 'uraura-automations': true },
      groups: {},
    };
    const list = (harnessId: string, root: string | null = null) =>
      agentSkillList({
        home,
        root,
        harnessId,
        settings,
        builtInFiles: writeBuiltInSkills(join(home, 'built-in')),
      });
    const names = (text: string) => [...text.matchAll(/^- ([\w-]+):/gm)].map((m) => m[1]);
    expect(names(list('claude-code'))).toEqual(['notes', 'change-settings']);
    expect(names(list('codex'))).toEqual(['both', 'notes', 'change-settings']);
    expect(list('codex')).not.toContain('Secret steps');
    const line =
      list('codex')
        .split('\n')
        .find((l) => l.startsWith('- change-settings')) ?? '';
    expect(readFileSync(/\((.*)\)$/.exec(line)?.[1] ?? '', 'utf8')).toContain(
      "# Change Usagii's settings",
    );
    if (process.platform === 'win32') expect(list('codex', '/home/me/repo')).toContain('(/mnt/c/');

    // Past the limit it says how many are missing instead of dropping them silently.
    expect(list('codex')).not.toContain('Not listed');
    for (let i = 0; i < AGENT_SKILLS_MAX; i += 1)
      writeSkill(usagii, `extra-${i}`, own(`extra-${i}`));
    expect(names(list('codex'))).toHaveLength(AGENT_SKILLS_MAX);
    expect(list('codex')).toContain('Not listed for space: 3 more.');
  });
});

test('two versions of a skill are one row in the $ menu: the one found first', () => {
  const home = tempDir('usagii-skill-twice-');
  const version = (text: string) => `---\nname: polish\ndescription: ${text}\n---\n${text}\n`;
  writeSkill(join(home, '.claude', 'skills'), 'polish', version('Second'));
  writeSkill(join(home, '.agents', 'skills'), 'polish', version('First'));
  const found = aggregateSkills({ userHomeDir: home });
  expect(found).toHaveLength(2);
  expect(firstOfEachName(found).map((skill) => skill.description)).toEqual(['First']);
});

test('writeBuiltInSkills prunes stale folders removed from BUILT_IN_SKILLS', () => {
  const dir = join(tempDir('usagii-skill-prune-'), 'built-in');
  const stale = join(dir, 'review-changes');
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, 'SKILL.md'), '# old skill\n', 'utf8');
  const files = writeBuiltInSkills(dir);
  expect(existsSync(stale)).toBe(false);
  expect(files.has('change-settings')).toBe(true);
});

test('a skill written by another program is noticed', async () => {
  const dir = join(tempDir('usagii-skill-watch-'), 'skills');
  const { promise, resolve } = Promise.withResolvers<void>();
  const stop = watchFolder(dir, resolve);
  writeSkill(dir, 'new', serializeSkill('new', 'New.', 'Do it.'));
  await promise;
  stop();
});
