import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aggregateSkills } from '../src/skills/skill-aggregator';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker();
const makeTempDir = temps.make;

afterEach(() => {
  temps.cleanup();
});

describe('SkillAggregator', () => {
  test('deduplicates identical SKILL.md across harness roots via Bun.hash and marks Shared', () => {
    const worktree = makeTempDir('usagii-skills-wt-');
    const home = makeTempDir('usagii-skills-home-');

    const sharedContent = [
      '---',
      'name: code-review',
      'description: Review PR diffs carefully',
      '---',
      '',
      'Always check edge cases.',
    ].join('\n');

    const localContent = [
      '---',
      'name: cursor-only',
      'description: Cursor specific rule',
      '---',
      '',
      'Cursor instructions.',
    ].join('\n');

    const claudeSkillDir = join(worktree, '.claude', 'skills', 'code-review');
    const codexSkillDir = join(worktree, '.codex', 'skills', 'code-review');
    const cursorSkillDir = join(worktree, '.cursor', 'skills', 'cursor-only');
    const usagiiSkillDir = join(home, '.usagii', 'skills', 'usagii-global');

    for (const d of [claudeSkillDir, codexSkillDir, cursorSkillDir, usagiiSkillDir]) {
      mkdirSync(d, { recursive: true });
    }

    // CRLF vs LF should normalize to the exact same Bun.hash()
    writeFileSync(join(claudeSkillDir, 'SKILL.md'), sharedContent, 'utf8');
    writeFileSync(join(codexSkillDir, 'SKILL.md'), sharedContent.replaceAll('\n', '\r\n'), 'utf8');
    writeFileSync(join(cursorSkillDir, 'SKILL.md'), localContent, 'utf8');
    writeFileSync(
      join(usagiiSkillDir, 'SKILL.md'),
      '---\nname: usagii-global\ndescription: Global skill\n---\n\nGlobal body.',
      'utf8',
    );

    const skills = aggregateSkills({ worktreeRoot: worktree, userHomeDir: home });
    expect(skills.length).toBe(3);

    const review = skills.find((s) => s.name === 'code-review');
    expect(review?.badge).toBe('Shared');
    expect(review?.sources.length).toBe(2);
    expect(review?.harnessOrigins).toEqual(['claude', 'codex']);

    const cursorOnly = skills.find((s) => s.name === 'cursor-only');
    expect(cursorOnly?.badge).toBe('Local');
    expect(cursorOnly?.sources.length).toBe(1);

    const globalSkill = skills.find((s) => s.name === 'usagii-global');
    expect(globalSkill?.badge).toBe('Shared');
    expect(review?.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('follows a directory only once through aliases and cycles', () => {
    const worktree = makeTempDir('usagii-skills-links-');
    const userHomeDir = makeTempDir('usagii-skills-home-');
    const root = join(worktree, '.agents', 'skills');
    for (const name of ['alpha', 'beta']) {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'SKILL.md'), `---\nname: ${name}\n---\n${name}`);
    }
    symlinkSync(join(root, 'alpha'), join(root, 'alias'), 'junction');
    symlinkSync(root, join(root, 'alpha', 'cycle'), 'junction');
    const result = aggregateSkills({ worktreeRoot: worktree, userHomeDir });
    expect(result.map((skill) => [skill.name, skill.sources.length])).toEqual([
      ['alpha', 1],
      ['beta', 1],
    ]);
  });

  test('a folder that links out of the skills folder is not read', () => {
    const worktree = makeTempDir('usagii-skills-wt-');
    const outside = makeTempDir('usagii-skills-out-');
    const root = join(worktree, '.claude', 'skills');
    mkdirSync(join(root, 'inside', 'scripts'), { recursive: true });
    writeFileSync(join(root, 'inside', 'SKILL.md'), '---\nname: inside\n---\nIn');
    writeFileSync(join(root, 'inside', 'scripts', 'run.js'), 'run()');
    writeFileSync(join(outside, 'SKILL.md'), '---\nname: outside\n---\nOut');
    symlinkSync(outside, join(root, 'linked'), 'junction');

    const found = aggregateSkills({ worktreeRoot: worktree, userHomeDir: outside });
    expect(found.map((skill) => skill.name)).toEqual(['inside']);
  });

  test('keeps duplicate skills within a single non-shared root marked Local (not Shared)', () => {
    const worktree = makeTempDir('usagii-skills-same-root-');
    const home = makeTempDir('usagii-skills-home-empty-');
    const dirA = join(worktree, '.cursor', 'skills', 'copy-a');
    const dirB = join(worktree, '.cursor', 'skills', 'copy-b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });

    const body = '---\nname: dup-local\ndescription: Same root copy\n---\n\nIdentical body.';
    writeFileSync(join(dirA, 'SKILL.md'), body, 'utf8');
    writeFileSync(join(dirB, 'SKILL.md'), body, 'utf8');

    const skills = aggregateSkills({ worktreeRoot: worktree, userHomeDir: home });
    const dup = skills.find((s) => s.name === 'dup-local');
    expect(dup?.sources.length).toBe(2);
    expect(dup?.badge).toBe('Local');
  });

  test('a ~/.uraura/skills skill named like a ~/.usagii/skills one is dropped; .usagii wins', () => {
    const home = makeTempDir('usagii-skills-legacy-home-');
    const write = (rel: string, body: string) => {
      const dir = join(home, rel);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), body, 'utf8');
    };
    write('.usagii/skills/review', '---\nname: review\ndescription: new\n---\n\nNew body.');
    write('.uraura/skills/review', '---\nname: Review\ndescription: old\n---\n\nOld body.');
    write('.usagii/skills/same', '---\nname: same\n---\n\nIdentical.');
    write('.uraura/skills/same', '---\nname: same\n---\n\nIdentical.');
    write('.uraura/skills/legacy-only', '---\nname: legacy-only\n---\n\nKept.');

    const skills = aggregateSkills({ userHomeDir: home });
    expect(skills.map((s) => s.name)).toEqual(['legacy-only', 'review', 'same']);

    const review = skills.find((s) => s.name === 'review');
    expect(review?.description).toBe('new');
    expect(review?.sources.map((s) => s.rootDir)).toEqual([join(home, '.usagii', 'skills')]);

    const same = skills.find((s) => s.name === 'same');
    expect(same?.sources.map((s) => s.rootDir)).toEqual([join(home, '.usagii', 'skills')]);

    const legacyOnly = skills.find((s) => s.name === 'legacy-only');
    expect(legacyOnly?.sources.map((s) => s.rootDir)).toEqual([join(home, '.uraura', 'skills')]);
  });
});
