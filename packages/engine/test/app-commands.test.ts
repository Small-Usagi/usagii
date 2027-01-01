import { afterEach, describe, expect, test } from 'bun:test';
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
import { attachCommands, CommandFileStore, serializeCommand } from '../src/app/commands';
import { AppError, AppRouter } from '../src/app/router';
import { loadSlashCommands, parseCommandFrontmatter } from '../src/composer/command-loader';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('command markdown files', () => {
  test('a description with several lines and a prompt round-trip through the loader', () => {
    const home = tempDir('usagii-cmd-home-');
    const dir = join(home, '.usagii', 'commands');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'standup.md'),
      serializeCommand(
        'What changed\nsince yesterday: "short"',
        'Summarize $ARGUMENTS in three points.',
      ),
      'utf8',
    );
    const [def] = loadSlashCommands({ userHomeDir: home });
    expect(def).toMatchObject({
      name: 'standup',
      source: 'custom',
      description: 'What changed\nsince yesterday: "short"',
      template: 'Summarize {{arguments}} in three points.',
    });
    const parsed = parseCommandFrontmatter(readFileSync(join(dir, 'standup.md'), 'utf8'));
    expect(parsed.description).toBe('What changed\nsince yesterday: "short"');
  });

  test('a one-line description stays on the description line', () => {
    const raw = serializeCommand('Quick summary', 'Do the thing.');
    expect(raw).toBe('---\ndescription: Quick summary\n---\nDo the thing.\n');
  });
});

describe('CommandFileStore', () => {
  test('creates, lists, edits, renames and deletes a command', () => {
    const home = tempDir('usagii-cmd-store-');
    const store = new CommandFileStore(home);
    const revision = store.create({
      name: 'standup',
      description: 'What changed since yesterday.',
      prompt: 'Summarize my commits since yesterday.',
    });
    expect(store.list()).toEqual([
      {
        name: 'standup',
        source: 'custom',
        description: 'What changed since yesterday.',
        template: 'Summarize my commits since yesterday.',
        origin: 'own',
        file: '~/.usagii/commands/standup.md',
        revision,
      },
    ]);

    const edited = store.save({
      from: 'standup',
      name: 'standup',
      description: 'What changed since yesterday.',
      prompt: 'Summarize my commits since yesterday in three points.',
      revision,
    });
    expect(edited).not.toBe(revision);
    expect(store.list()[0]?.template).toBe('Summarize my commits since yesterday in three points.');

    const renamed = store.save({
      from: 'standup',
      name: 'daily',
      description: '',
      prompt: 'Summarize my commits since yesterday in three points.',
      revision: edited,
    });
    expect(store.list().map((command) => command.name)).toEqual(['daily']);
    expect(existsSync(join(home, '.usagii', 'commands', 'standup.md'))).toBe(false);

    store.delete('daily');
    expect(store.list()).toEqual([]);
    expect(renamed).toHaveLength(64);
  });

  test('a command keeps its group and the frontmatter Settings does not show', () => {
    const home = tempDir('usagii-cmd-group-');
    const store = new CommandFileStore(home);
    store.create({ name: 'ship', description: 'Ship it', prompt: 'Go.', group: '作業 & Git' });
    const file = join(home, '.usagii', 'commands', 'ship.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('---\nGo.', 'arguments:\n  - branch\n---\nGo.'),
    );
    const [ship] = store.list();
    expect(ship).toMatchObject({ group: '作業 & Git', argumentsSchema: [{ name: 'branch' }] });
    expect(loadSlashCommands({ userHomeDir: home })[0]?.group).toBe('作業 & Git');

    store.save({
      from: 'ship',
      name: 'ship',
      description: '',
      prompt: 'Go now.',
      revision: ship?.revision ?? '',
    });
    const [saved] = store.list();
    expect(saved?.group).toBeUndefined();
    expect(saved).toMatchObject({ template: 'Go now.', argumentsSchema: [{ name: 'branch' }] });
    expect(() =>
      store.create({ name: 'fake', description: '', prompt: 'Go.', group: 'usagii' }),
    ).toThrow(new AppError('reserved_group'));
  });

  test('the older placeholders are listed as {{…}} and saved that way', () => {
    const store = new CommandFileStore(tempDir('usagii-cmd-old-'));
    mkdirSync(store.dir(), { recursive: true });
    writeFileSync(
      join(store.dir(), 'old.md'),
      '---\narguments: [file]\n---\nReview $file: $ARGUMENTS, costs $5, `echo $HOME`',
    );
    const [old] = store.list();
    const template = 'Review {{file}}: {{arguments}}, costs $5, `echo $HOME`';
    expect(old?.template).toBe(template);
    store.save({
      from: 'old',
      name: 'old',
      description: '',
      prompt: template,
      revision: old?.revision ?? '',
    });
    expect(readFileSync(join(store.dir(), 'old.md'), 'utf8')).toContain(template);
  });

  test('a broken file is skipped and does not hide the other commands', async () => {
    const home = tempDir('usagii-cmd-broken-');
    const store = new CommandFileStore(home);
    store.create({ name: 'good', description: '', prompt: 'Go.' });
    const write = (name: string, text: string): void =>
      writeFileSync(join(store.dir(), name), text);
    write('long-description.md', `---\ndescription: ${'d'.repeat(5_000)}\n---\nGo.`);
    write('long-prompt.md', 'x'.repeat(200_000));
    write(
      'long-argument.md',
      `---\narguments:\n  - name: a\n    default: ${'d'.repeat(5_000)}\n---\nGo.`,
    );
    const router = new AppRouter();
    attachCommands(router, store);
    const { commands } = await router.call('commands.list', {});
    expect(commands.map((command) => command.name)).toEqual(['good']);
  });

  test('a file that links outside the folder is neither read nor written', () => {
    const outside = join(tempDir('usagii-cmd-outside-'), 'notes.md');
    writeFileSync(outside, 'Mine.');
    const store = new CommandFileStore(tempDir('usagii-cmd-link-'));
    const first = store.create({ name: 'first', description: '', prompt: 'Go.' });
    try {
      symlinkSync(outside, join(store.dir(), 'linked.md'), 'file');
    } catch {
      return; // Windows without the right to make links.
    }
    expect(store.list().map((command) => command.name)).toEqual(['first']);
    const taken = new AppError('already_exists');
    expect(() => store.create({ name: 'linked', description: '', prompt: 'Go.' })).toThrow(taken);
    expect(() =>
      store.save({
        from: 'first',
        name: 'linked',
        description: '',
        prompt: 'Go.',
        revision: first,
      }),
    ).toThrow(taken);
    expect(readFileSync(outside, 'utf8')).toBe('Mine.');
    expect(store.list().map((command) => command.name)).toEqual(['first']);
  });

  test('refuses names that are invalid, reserved, taken, or a stale save', () => {
    const store = new CommandFileStore(tempDir('usagii-cmd-refuse-'));
    const first = store.create({ name: 'standup', description: '', prompt: 'Go.' });
    const expectCode = (code: string, run: () => unknown): void => {
      try {
        run();
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe(code);
        return;
      }
      throw new Error(`expected ${code}`);
    };
    expectCode('already_exists', () =>
      store.create({ name: 'standup', description: '', prompt: 'Go.' }),
    );
    expectCode('invalid_name', () =>
      store.create({ name: '../escape', description: '', prompt: 'Go.' }),
    );
    expectCode('reserved_name', () =>
      store.create({ name: 'compact', description: '', prompt: 'Go.' }),
    );
    expectCode('empty_prompt', () =>
      store.create({ name: 'empty', description: '', prompt: '   ' }),
    );
    expectCode('conflict', () =>
      store.save({
        from: 'standup',
        name: 'standup',
        description: '',
        prompt: 'New.',
        revision: '0'.repeat(64),
      }),
    );
    store.create({ name: 'other', description: '', prompt: 'Go.' });
    expectCode('already_exists', () =>
      store.save({
        from: 'standup',
        name: 'other',
        description: '',
        prompt: 'Go.',
        revision: first,
      }),
    );
    expectCode('not_found', () => store.delete('missing'));
  });
});

describe('commands on the app channel', () => {
  test('every change is announced, and a project list adds the repo commands', async () => {
    const home = tempDir('usagii-cmd-router-');
    const project = tempDir('usagii-cmd-project-');
    const router = new AppRouter();
    attachCommands(router, new CommandFileStore(home));
    const events: string[] = [];
    router.subscribe((message) => {
      if (message.type === 'app.event') events.push(message.payload.topic);
    });

    const { revision } = await router.call('commands.create', {
      name: 'standup',
      description: 'Daily summary',
      prompt: 'Summarize.',
    });
    await router.call('commands.save', {
      from: 'standup',
      name: 'standup',
      description: 'Daily summary',
      prompt: 'Summarize in three points.',
      revision,
    });

    mkdirSync(join(project, '.usagii', 'commands'), { recursive: true });
    writeFileSync(join(project, '.usagii', 'commands', 'standup.md'), '---\n---\nRepo prompt.\n');
    writeFileSync(join(project, '.usagii', 'commands', 'ship.md'), '---\n---\nShip it.\n');

    const own = await router.call('commands.list', {});
    expect(own.commands.map((command) => [command.name, command.origin])).toEqual([
      ['standup', 'own'],
    ]);
    const withProject = await router.call('commands.list', { project });
    expect(withProject.commands.map((command) => [command.name, command.origin])).toEqual([
      ['ship', 'project'],
      ['standup', 'project'],
    ]);

    await router.call('commands.delete', { name: 'standup' });
    expect((await router.call('commands.list', {})).commands).toEqual([]);
    expect(events).toEqual(['commands.changed', 'commands.changed', 'commands.changed']);
  });
});
