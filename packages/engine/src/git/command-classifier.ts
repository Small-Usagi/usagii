const READ_ONLY_COMMANDS = new Set([
  'ls',
  'dir',
  'cat',
  'type',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'pwd',
  'echo',
  'printf',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'which',
  'where',
  'whoami',
  'printenv',
  'date',
  'stat',
  'file',
  'tree',
  'du',
  'df',
  'uname',
  'get-childitem',
  'get-content',
  'get-location',
  'select-string',
  'test-path',
]);

const READ_ONLY_GIT = new Set([
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'cat-file',
  'grep',
  'describe',
  'shortlog',
  'reflog',
]);

const READ_ONLY_GIT_GLOBAL_FLAGS = new Set([
  '--no-pager',
  '--no-optional-locks',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--paginate',
  '-p',
  '-P',
]);

const READ_ONLY_GIT_GLOBAL_WITH_VALUE = new Set(['-C', '--git-dir', '--work-tree']);

const READ_ONLY_GIT_SUB_FLAGS = new Set([
  '-s',
  '-u',
  '-b',
  '-z',
  '-v',
  '-q',
  '-n',
  '-p',
  '-w',
  '-M',
  '-C',
  '-L',
  '-S',
  '-G',
  '-E',
  '-F',
  '-i',
  '-I',
  '-l',
  '-c',
  '-h',
  '-r',
  '-t',
  '-d',
  '-m',
  '-a',
  '-U',
  '--porcelain',
  '--short',
  '--branch',
  '--untracked-files',
  '--ignored',
  '--no-renames',
  '--cached',
  '--staged',
  '--stat',
  '--numstat',
  '--shortstat',
  '--summary',
  '--name-only',
  '--name-status',
  '--raw',
  '--patch',
  '--no-patch',
  '--oneline',
  '--graph',
  '--decorate',
  '--all',
  '--abbrev-commit',
  '--no-abbrev-commit',
  '--first-parent',
  '--merges',
  '--no-merges',
  '--reverse',
  '--follow',
  '--color',
  '--no-color',
  '--word-diff',
  '--ignore-space-change',
  '--ignore-all-space',
  '--ignore-blank-lines',
  '--no-ext-diff',
  '--no-textconv',
  '--quiet',
  '--exit-code',
  '--check',
  '--verify',
  '--show-toplevel',
  '--git-dir',
  '--absolute-git-dir',
  '--abbrev-ref',
  '--is-inside-work-tree',
  '--symbolic-full-name',
  '--others',
  '--exclude-standard',
  '--modified',
  '--deleted',
  '--stage',
  '--full-tree',
  '--full-name',
  '--tags',
  '--always',
  '--dirty',
  '--long',
  '--exact-match',
  '--line-number',
  '--count',
  '--files-with-matches',
  '--fixed-strings',
  '--extended-regexp',
  '--perl-regexp',
  '--ignore-case',
  '--no-index',
  '--version',
]);

const READ_ONLY_GIT_VALUE_FLAG_PREFIXES = [
  '--porcelain=',
  '--untracked-files=',
  '--ignored=',
  '--format=',
  '--pretty=',
  '--max-count=',
  '--since=',
  '--until=',
  '--author=',
  '--grep=',
  '--color=',
  '--word-diff=',
  '--unified=',
  '--abbrev=',
  '--diff-filter=',
];

function isReadOnlyGitTokens(tokens: readonly string[]): boolean {
  let i = 1;
  while (i < tokens.length) {
    const tok = tokens[i] as string;
    if (tok === '--version' || tok === '--help' || tok === '-v' || tok === '-h') {
      return true;
    }
    if (!tok.startsWith('-')) break;
    if (READ_ONLY_GIT_GLOBAL_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (READ_ONLY_GIT_GLOBAL_WITH_VALUE.has(tok)) {
      if (i + 1 >= tokens.length) return false;
      i += 2;
      continue;
    }
    if (tok.startsWith('--git-dir=') || tok.startsWith('--work-tree=')) {
      i += 1;
      continue;
    }
    return false;
  }
  const sub = tokens[i]?.toLowerCase();
  if (!sub || !READ_ONLY_GIT.has(sub)) return false;
  let afterDoubleDash = false;
  for (let j = i + 1; j < tokens.length; j += 1) {
    const tok = tokens[j] as string;
    if (afterDoubleDash) continue;
    if (tok === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (sub === 'reflog' && !tok.startsWith('-')) {
      const lower = tok.toLowerCase();
      if (lower === 'expire' || lower === 'delete') return false;
      continue;
    }
    if (!tok.startsWith('-')) continue;
    if (READ_ONLY_GIT_SUB_FLAGS.has(tok)) continue;
    if (/^-(?:n|U)\d+$/.test(tok) || /^-\d+$/.test(tok)) continue;
    if (READ_ONLY_GIT_VALUE_FLAG_PREFIXES.some((p) => tok.startsWith(p))) continue;
    return false;
  }
  return true;
}

/**
 * Conservative classifier for a terminal command line: `false` only for commands known not to
 * write files (listing, reading, searching, read-only `git` subcommands with allowlisted options,
 * `find` without `-delete` / `-exec`), with no output redirection, `tee`, or command chaining.
 * Everything else (builds, installs, scripts, unrecognized options, unknown binaries) counts as
 * mutating, so it fails closed.
 */
export function isMutatingCommand(commandLine: string): boolean {
  const line = commandLine.trim();
  if (!line) return false;
  if (/[;&`\r\n]|\$\(|\|\||>|<\(/.test(line)) return true;
  for (const stage of line.split('|')) {
    const tokens = stage.trim().split(/\s+/).filter(Boolean);
    if (isMutatingStage(tokens)) return true;
  }
  return false;
}

/** `env` options without a value; anything else unrecognized fails closed (mutating). */
const ENV_FLAGS = new Set(['-i', '--ignore-environment', '-0', '--null', '-v', '--debug', '-']);
/** `env` options followed by a separate value token. */
const ENV_FLAGS_WITH_VALUE = new Set(['-u', '--unset', '-C', '--chdir']);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function isMutatingStage(tokens: readonly string[], depth = 0): boolean {
  const bin = (tokens[0] ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase();
  if (!bin) return true;
  if (bin === 'tee' || bin === 'sed' || bin === 'xargs') return true;
  if (bin === 'git') return !isReadOnlyGitTokens(tokens);
  if (bin === 'find') {
    return tokens.some((t) => /^-(delete|exec|execdir|ok|okdir|fprint|fls)/.test(t));
  }
  if (bin === 'env') {
    // `env [OPTION]... [NAME=VALUE]... [COMMAND [ARG]...]`: classify the program it runs.
    if (depth > 4) return true;
    let i = 1;
    let endOfOptions = false;
    while (i < tokens.length) {
      const tok = tokens[i] as string;
      if (!endOfOptions && tok === '--') {
        endOfOptions = true;
        i += 1;
        continue;
      }
      if (!endOfOptions && tok.startsWith('-')) {
        if (tok === '--help' || tok === '--version') return false;
        if (ENV_FLAGS.has(tok)) {
          i += 1;
          continue;
        }
        if (ENV_FLAGS_WITH_VALUE.has(tok)) {
          if (i + 1 >= tokens.length) return true;
          i += 2;
          continue;
        }
        if (/^--(?:unset|chdir)=./.test(tok) || /^-[uC]./.test(tok)) {
          i += 1;
          continue;
        }
        // `-S` / `--split-string`, signal options, bundled flags, …: cannot tell what runs.
        return true;
      }
      if (ENV_ASSIGNMENT.test(tok)) {
        i += 1;
        continue;
      }
      break;
    }
    // Bare `env` (options/assignments only) just prints the environment.
    if (i >= tokens.length) return false;
    return isMutatingStage(tokens.slice(i), depth + 1);
  }
  return !READ_ONLY_COMMANDS.has(bin);
}
