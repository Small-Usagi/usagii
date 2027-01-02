import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SUBAGENT_PROFILES } from '@usagii/shared';
import { AgentFileStore, serializeAgentFile } from '../src/app/agent-files';
import { AppError } from '../src/app/router';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('AgentFileStore', () => {
  test('lists built-ins first, then overrides with user and project markdown files', () => {
    const home = makeTempDir('usagii-agents-home-');
    const repo = makeTempDir('usagii-agents-repo-');
    try {
      const store = new AgentFileStore(home);
      const userDir = store.userAgentsDir();
      const projectDir = store.projectAgentsDir(repo);
      mkdirSync(userDir, { recursive: true });
      mkdirSync(projectDir, { recursive: true });

      writeFileSync(
        join(userDir, 'review.md'),
        serializeAgentFile({
          id: 'review',
          name: 'User Review',
          description: 'Custom user reviewer.',
          instructions: 'Check user rules first.',
        }),
        'utf8',
      );
      writeFileSync(
        join(projectDir, 'review.md'),
        serializeAgentFile({
          id: 'review',
          name: 'Project Review',
          description: 'Repo-specific reviewer.',
          instructions: 'Check repo invariants.',
        }),
        'utf8',
      );

      const userOnly = store.list().agents.find((a) => a.id === 'review');
      expect(userOnly?.scope).toBe('user');
      expect(userOnly?.name).toBe('User Review');

      const withProject = store.list(repo).agents.find((a) => a.id === 'review');
      expect(withProject?.scope).toBe('project');
      expect(withProject?.name).toBe('Project Review');
      expect(withProject?.profile.instructions).toBe('Check repo invariants.');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('preserves unknown frontmatter keys on save and rejects stale revisions', () => {
    const home = makeTempDir('usagii-agents-save-');
    try {
      const store = new AgentFileStore(home);
      const userDir = store.userAgentsDir();
      mkdirSync(userDir, { recursive: true });
      const filePath = join(userDir, 'auditor.md');
      writeFileSync(
        filePath,
        [
          '---',
          'id: auditor',
          'name: Auditor',
          'description: Checks security.',
          'custom-tool-flag: keep-me',
          '---',
          'Initial instructions.',
          '',
        ].join('\n'),
        'utf8',
      );

      const initial = store.read('auditor');
      expect(initial.revision).toBeTruthy();

      const updated = store.save({
        id: 'auditor',
        name: 'Security Auditor',
        description: 'Checks auth and data paths.',
        instructions: 'Updated instructions.',
        revision: initial.revision ?? '',
      });
      expect(updated.name).toBe('Security Auditor');
      expect(readFileSync(filePath, 'utf8')).toContain('custom-tool-flag: keep-me');

      expect(() =>
        store.save({
          id: 'auditor',
          name: 'Stale Write',
          description: 'Should fail.',
          instructions: 'Should not land.',
          revision: initial.revision ?? '',
        }),
      ).toThrow(new AppError('conflict'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('surfaces malformed frontmatter with a plain-language reason without dropping valid agents', () => {
    const home = makeTempDir('usagii-agents-errors-');
    try {
      const store = new AgentFileStore(home);
      const userDir = store.userAgentsDir();
      mkdirSync(userDir, { recursive: true });
      writeFileSync(join(userDir, 'broken.md'), '---\n\tbad: tab\n---\nBody\n', 'utf8');
      store.create({
        id: 'helper',
        name: 'Helper',
        description: 'Valid agent.',
        instructions: 'Help clearly.',
      });

      const result = store.list();
      expect(result.agents.some((a) => a.id === 'helper')).toBe(true);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.reason).toContain('Invalid YAML frontmatter');
      expect(result.errors[0]?.reason).toContain('Tabs are not allowed');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('exports only missing custom profiles and leaves built-ins and existing files untouched', () => {
    const home = makeTempDir('usagii-agents-export-');
    try {
      const builtIn = DEFAULT_SUBAGENT_PROFILES[0];
      if (!builtIn) throw new Error('expected at least one default subagent profile');
      const store = new AgentFileStore(home);
      const custom = {
        ...builtIn,
        id: 'docs-writer',
        name: 'Docs Writer',
        role: 'Updates markdown documentation.',
        instructions: 'Keep docs concise.',
      };
      store.create({
        id: 'existing',
        name: 'Existing',
        description: 'Already on disk.',
        instructions: 'Keep existing file.',
      });
      const existing = {
        ...custom,
        id: 'existing',
        name: 'Should Not Overwrite',
      };

      const result = store.exportMissingProfiles([builtIn, existing, custom]);
      expect(result.exported).toEqual(['docs-writer']);
      expect(result.skipped).toEqual([builtIn.id, 'existing']);
      expect(store.read('existing').name).toBe('Existing');
      expect(store.read('docs-writer').profile.instructions).toBe('Keep docs concise.');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects dotted and trailing-hyphen/underscore ids so create never writes an orphan file', () => {
    const home = makeTempDir('usagii-agents-dotted-');
    try {
      const store = new AgentFileStore(home);
      for (const badId of ['my.agent', 'a-', 'a--', 'a_-']) {
        expect(() =>
          store.create({
            id: badId,
            name: 'Invalid Agent',
            description: 'Should fail validation.',
            instructions: 'Do not write.',
          }),
        ).toThrow(new AppError('invalid_name'));
        expect(existsSync(join(store.userAgentsDir(), `${badId}.md`))).toBe(false);
      }
      expect(
        store.create({
          id: 'a',
          name: 'Single Char',
          description: 'Valid one-character id.',
          instructions: 'Works fine.',
        }).id,
      ).toBe('a');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('catches schema errors from normalizeRepoAgent without dropping valid agents', () => {
    const home = makeTempDir('usagii-agents-schema-error-');
    try {
      const store = new AgentFileStore(home);
      const userDir = store.userAgentsDir();
      mkdirSync(userDir, { recursive: true });
      // Empty file has no frontmatter and empty derived name, which makes normalizeRepoAgent throw.
      writeFileSync(join(userDir, '.md'), '', 'utf8');
      store.create({
        id: 'valid',
        name: 'Valid',
        description: 'Works fine.',
        instructions: 'Stay healthy.',
      });

      const result = store.list();
      expect(result.agents.some((a) => a.id === 'valid')).toBe(true);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.reason).toContain('Invalid agent definition');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === 'win32')(
    'ignores symlinked markdown files, symlinked directories, and symlinked agents root',
    () => {
      const home = makeTempDir('usagii-agents-symlink-home-');
      const outside = makeTempDir('usagii-agents-symlink-outside-');
      try {
        const store = new AgentFileStore(home);
        const userDir = store.userAgentsDir();
        mkdirSync(userDir, { recursive: true });
        const escapedFile = join(outside, 'escaped.md');
        writeFileSync(
          escapedFile,
          serializeAgentFile({
            id: 'escaped',
            name: 'Escaped',
            description: 'Outside agents dir.',
            instructions: 'Should not load.',
          }),
          'utf8',
        );
        symlinkSync(escapedFile, join(userDir, 'escaped.md'));
        symlinkSync(outside, join(userDir, 'linked-dir'));
        store.create({
          id: 'local',
          name: 'Local',
          description: 'Inside agents dir.',
          instructions: 'Should load.',
        });

        const result = store.list();
        expect(result.agents.some((a) => a.id === 'local')).toBe(true);
        expect(result.agents.some((a) => a.id === 'escaped')).toBe(false);

        const repo = makeTempDir('usagii-agents-symlink-repo-');
        try {
          mkdirSync(join(repo, '.usagii'), { recursive: true });
          symlinkSync(outside, join(repo, '.usagii', 'agents'));
          const repoResult = store.list(repo);
          expect(repoResult.agents.some((a) => a.id === 'escaped')).toBe(false);
        } finally {
          rmSync(repo, { recursive: true, force: true });
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  test('skips invalid ids and occupied malformed files during export without aborting', () => {
    const home = makeTempDir('usagii-agents-export-skip-');
    try {
      const builtIn = DEFAULT_SUBAGENT_PROFILES[0];
      if (!builtIn) throw new Error('expected at least one default subagent profile');
      const store = new AgentFileStore(home);
      mkdirSync(store.userAgentsDir(), { recursive: true });
      writeFileSync(join(store.userAgentsDir(), 'occupied.md'), '---\n\tbad: tab\n---\n', 'utf8');

      const result = store.exportMissingProfiles([
        { ...builtIn, id: 'bad.id', name: 'Bad ID', role: 'Invalid id.' },
        { ...builtIn, id: 'occupied', name: 'Occupied', role: 'Malformed file already on disk.' },
        { ...builtIn, id: 'good-one', name: 'Good One', role: 'Should export.' },
      ]);
      expect(result.exported).toEqual(['good-one']);
      expect(result.skipped).toEqual(['bad.id', 'occupied']);
      expect(store.read('good-one').name).toBe('Good One');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
