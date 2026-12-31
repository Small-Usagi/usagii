import { chmodSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repoWith, temps } from './snapshot-repo';

export const posixPath = (path: string): string => path.replaceAll('\\', '/');

/** A repository whose own settings try to run a program in every way a snapshot could trigger. */
export function hostileRepo(): { readonly repo: string; readonly ran: () => string[] } {
  const repo = repoWith({
    'plain.txt': 'plain\n',
    'evil.bin': 'evil v0\n',
    'included.bin': 'included v0\n',
    'equals.bin': 'equals v0\n',
    'worktree.bin': 'worktree v0\n',
  });
  const markers = posixPath(temps.make('usagii-markers-'));
  const touch = (name: string): string => `touch '${markers}/${name}'; cat`;
  const config = (...args: string[]) => git(repo, 'config', ...args);
  writeFileSync(
    join(repo, '.gitattributes'),
    'evil.bin filter=evil\nincluded.bin filter=included\nequals.bin filter=a=b\nworktree.bin filter=wt\n',
  );
  git(repo, 'add', '.gitattributes');
  git(repo, 'commit', '--no-gpg-sign', '-qm', 'attributes');

  for (const [name, set] of [
    ['evil', (key: string, value: string) => config(key, value)],
    ['a=b', (key: string, value: string) => config(key, value)],
    ['wt', (key: string, value: string) => config('--worktree', key, value)],
  ] as const) {
    if (name === 'wt') config('extensions.worktreeConfig', 'true');
    set(`filter.${name}.clean`, touch(`${name}-clean`));
    set(`filter.${name}.smudge`, touch(`${name}-smudge`));
    set(`filter.${name}.required`, 'true');
  }
  config('filter.evil.process', `touch '${markers}/evil-process'`);
  const included = join(temps.make('usagii-include-'), 'config');
  writeFileSync(
    included,
    `[filter "included"]\n\tclean = "${touch('included-clean')}"\n\tsmudge = "${touch('included-smudge')}"\n`,
  );
  config('include.path', posixPath(included));

  const monitor = join(temps.make('usagii-monitor-'), 'monitor.sh');
  writeFileSync(monitor, `#!/bin/sh\ntouch '${markers}/fsmonitor'\n`);
  chmodSync(monitor, 0o755);
  config('core.fsmonitor', posixPath(monitor));
  const hooks = temps.make('usagii-hooks-');
  for (const hook of [
    'post-index-change',
    'reference-transaction',
    'post-checkout',
    'pre-commit',
  ]) {
    writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch '${markers}/hook-${hook}'\n`);
    chmodSync(join(hooks, hook), 0o755);
  }
  config('core.hooksPath', posixPath(hooks));
  return { repo, ran: () => readdirSync(markers).sort() };
}

/** Files of {@link hostileRepo} that sit behind a filter. */
export const FILTERED = ['evil.bin', 'included.bin', 'equals.bin', 'worktree.bin'] as const;
