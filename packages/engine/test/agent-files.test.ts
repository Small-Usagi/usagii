import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
});
