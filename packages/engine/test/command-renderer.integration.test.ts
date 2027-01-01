import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type AppCommand,
  type AppEventData,
  type Message,
  parseUserTurnEnvelope,
  type ToolPermissionRule,
} from '@usagii/shared';
import { attachCommandRendering } from '../src/app/command-rendering';
import { attachCommands, CommandFileStore } from '../src/app/commands';
import { AppRouter } from '../src/app/router';
import { attachSnippets } from '../src/app/snippets';
import { loadSnippets } from '../src/composer/command-loader';
import { ProcessRunner } from '../src/process/process-runner';
import { InlineShellArtifactStore } from '../src/shell/inline-shell-runner';
import { createTempDirTracker } from './helpers/temp-dir';

const THREAD = '0198b0a0-0000-7000-8000-000000000001';

// One PowerShell took 11 s to start on a slow runner, and a test here runs up to three in a row.
setDefaultTimeout(60_000);

describe('commands.render', () => {
  const temp = createTempDirTracker();
  let root: string;
  let home: string;
  let rules: ToolPermissionRule[];
  let rendered: AppEventData<'commands.rendered'>[];
  let router: AppRouter;

  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const waitFor = async (id: string) => {
    // Long: a busy Windows runner can take seconds to start one PowerShell.
    for (let i = 0; i < 2000; i += 1) {
      const event = rendered.find((item) => item.id === id);
      if (event) return event;
      await Bun.sleep(25);
    }
    throw new Error('no commands.rendered');
  };
  const render = (name: string, more: object = {}, id = name) =>
    router.call('commands.render', {
      id,
      chat: { threadId: THREAD },
      project: root,
      name,
      ...more,
    });

  beforeEach(() => {
    root = temp.make('cmd-render-');
    home = temp.make('cmd-home-');
    rules = [];
    rendered = [];
    router = new AppRouter();
    router.subscribe((message: Message) => {
      if (message.type === 'app.event' && message.payload.topic === 'commands.rendered') {
        rendered.push(message.payload.data as AppEventData<'commands.rendered'>);
      }
    });
    const list: (project?: string) => Promise<AppCommand[]> = attachCommands(
      router,
      new CommandFileStore(home),
    );
    attachSnippets(router, home);
    attachCommandRendering({
      router,
      list,
      place: async ({ threadId, project }) =>
        threadId || project ? { root, rules, env: { SHOWN: 'from-project' } } : null,
      values: async (_chat, _place, withGit) => ({
        'project.name': 'demo',
        ...(withGit ? { 'git.branch': 'feat/x' } : {}),
      }),
      attachment: async () => null,
      snippets: () => loadSnippets({ worktreeRoot: root, userHomeDir: home }),
      shell: { processRunner: new ProcessRunner(), artifactStore: new InlineShellArtifactStore() },
    });
  });
  afterEach(() => {
    temp.cleanup();
  });

  const own = (name: string, text: string) =>
    write(join(home, '.usagii', 'commands', `${name}.md`), text);
  const repo = (name: string, text: string) =>
    write(join(root, '.usagii', 'commands', `${name}.md`), text);

  test('a file without shell commands is answered at once', async () => {
    own('hi', 'Hello $ARGUMENTS from {{project.name}}');
    expect(await render('hi', { args: 'there' })).toEqual({
      state: 'done',
      prompt: 'Hello there from demo',
    });
    await expect(render('missing')).rejects.toMatchObject({ code: 'not_found' });
  });

  test("the user's own command runs at once; secrets are masked and the exit code is told", async () => {
    // Native Windows commands run in PowerShell.
    const shown = process.platform === 'win32' ? '$env:SHOWN' : '$SHOWN';
    own(
      'status',
      `See !\`echo sk-live_ABCDEFGHIJKLMNOPQRSTUV\` and !\`echo ${shown}\` and !\`exit 3\``,
    );
    expect(await render('status')).toEqual({ state: 'running' });
    const { refs, prompt } = parseUserTurnEnvelope((await waitFor('status')).prompt ?? '');
    expect(prompt).toContain(`and @terminal:echo%20${shown} and`);
    expect(refs).toHaveLength(3);
    expect(refs[0]?.content).toContain('{{API_KEY_');
    expect(JSON.stringify(rendered)).not.toContain('OPQRSTUV');
    expect(refs[1]?.content?.trim()).toBe('from-project');
    expect(refs[2]?.content).toContain('[exit_code=3]');
  });

  test("a repo's command asks first, and only the commands that were shown may run", async () => {
    repo('build', `Out: !\`echo ran > ${join(root, 'ran.txt')}\``);
    const asked = await render('build');
    if (asked.state !== 'ask') throw new Error('did not ask');
    expect(await Bun.file(join(root, 'ran.txt')).exists()).toBe(false);
    expect((await render('build', { approved: ['echo other'] })).state).toBe('ask');
    // The file changed after the question: ask again.
    repo('build', 'Out: !`echo changed`');
    expect(await render('build', { approved: asked.commands })).toEqual({
      state: 'ask',
      commands: ['echo changed'],
      origin: 'project',
      file: '.usagii/commands/build.md',
    });
    expect((await render('build', { approved: ['echo changed'] }, 'ok')).state).toBe('running');
    expect((await waitFor('ok')).prompt).toContain('changed');
  });

  test('permission rules hold for own commands too', async () => {
    own('ship', '!`echo ship`');
    rules = [{ id: 'r', scope: 'user', decision: 'ask', matcher: 'Bash(echo *)' }];
    expect(await render('ship')).toEqual({
      state: 'ask',
      commands: ['echo ship'],
      origin: 'own',
      file: '~/.usagii/commands/ship.md',
    });
    expect((await render('ship', { approved: ['echo ship'] })).state).toBe('running');
    expect((await waitFor('ship')).prompt).toContain('ship');
    rules = [{ id: 'r', scope: 'user', decision: 'deny', matcher: 'Bash(echo *)' }];
    await expect(render('ship', { approved: ['echo ship'] })).rejects.toMatchObject({
      code: 'command_denied',
    });
  });

  test('long output is kept as an artifact and only its ends are sent', async () => {
    // PowerShell writes a list one item at a time, which is slow; joined it is one write.
    const many = process.platform === 'win32' ? '(1..20000) -join [char]10' : 'seq 1 20000';
    own('log', `!\`${many}\``);
    await render('log');
    const [ref] = parseUserTurnEnvelope((await waitFor('log')).prompt ?? '').refs;
    expect(ref?.content).toContain('search_artifact(artifactId=');
    expect(ref?.content?.length).toBeLessThan(40_000);
  });

  test('a chat without a folder refuses shell commands', async () => {
    own('pwd', '!`pwd`');
    await expect(render('pwd', { chat: {} })).rejects.toMatchObject({ code: 'no_project' });
  });

  test('snippets come from the repo first, then the home folder', async () => {
    write(join(root, '.usagii', 'snippets', 'pr-review.md'), '---\ndescription: Repo\n---\nA');
    write(join(home, '.usagii', 'snippets', 'PR-Review.md'), 'B');
    write(join(home, '.usagii', 'snippets', 'team', 'intro.md'), 'Hi {{name}}');
    write(join(home, '.usagii', 'snippets', '1st.md'), 'no');
    write(join(home, '.usagii', 'snippets', 'empty.md'), ' ');
    const { snippets } = await router.call('snippets.list', { project: root });
    expect(snippets).toEqual([
      { name: 'pr-review', description: 'Repo', body: 'A', origin: 'project' },
      { name: 'team-intro', description: '', body: 'Hi {{name}}', origin: 'own' },
    ]);
    own('use', '#team-intro!');
    write(join(root, '.usagii', 'snippets', 'where.md'), 'on {{git.branch}}');
    own('git', 'We are #where');
    expect(await render('git')).toEqual({ state: 'done', prompt: 'We are on feat/x' });
    expect(await render('use', { values: { name: 'Ann' } })).toMatchObject({ state: 'done' });
  });
});
