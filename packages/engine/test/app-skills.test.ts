import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError, AppRouter } from '../src/app/router';
import { attachSkills, SkillFileStore, serializeSkill, updateSkillFile } from '../src/app/skills';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
    expect((await router.call('skills.list', {})).skills.map((skill) => skill.name)).toEqual([
      'daily',
    ]);
    await router.call('skills.openFolder', {});
    expect(opened).toBe(1);
    await router.call('skills.delete', { id });
    expect((await router.call('skills.list', {})).skills).toEqual([]);
    expect(events).toEqual(['skills.changed', 'skills.changed', 'skills.changed']);
  });
});
