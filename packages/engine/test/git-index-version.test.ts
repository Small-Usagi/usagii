import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { GitService } from '../src/git/service';

const OID = 'a'.repeat(40);
const STATUS = `# branch.oid ${OID}\0# branch.head main\0? näw.txt\0`;
const RAW = ':100644 100644 1 2 M\0a.ts\0';

function serviceWith(head: { exitCode: number; stdout: string }) {
  const calls: string[][] = [];
  const git = new GitService({
    execGit: async (argv) => {
      calls.push([...argv]);
      if (argv.includes('status')) return { exitCode: 0, stdout: STATUS, stderr: '' };
      if (argv.includes('--raw')) return { exitCode: 0, stdout: RAW, stderr: '' };
      if (argv.includes('rev-parse')) return { ...head, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  });
  const statusCalls = () => calls.filter((argv) => argv.includes('status'));
  return { git, calls, statusCalls };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('GitService index version', () => {
  test.each([
    ['a commit', { exitCode: 0, stdout: `${OID}\n` }, OID],
    ['no commit yet', { exitCode: 128, stdout: '' }, 'UNBORN'],
  ])(
    'getStatus runs status once and gives the same version as computeIndexVersion: %s',
    async (_name, head, marker) => {
      const { git, statusCalls } = serviceWith(head);
      const status = await git.getStatus('C:\\repo');
      expect(statusCalls()).toHaveLength(1);
      expect(statusCalls()[0]).toContain('--no-optional-locks');
      expect(status.branch).toBe('main');
      expect(status.entries).toHaveLength(1);
      expect(status.indexVersion).toBe(sha256(`${marker}\0${STATUS}\0${RAW}`));
      expect(await git.computeIndexVersion('C:\\repo')).toBe(status.indexVersion);
      expect((await git.getDiff({ repoPath: 'C:\\repo', staged: false })).indexVersion).toBe(
        status.indexVersion,
      );
    },
  );

  test('every read for a WSL folder goes through its distro', async () => {
    const { git, calls } = serviceWith({ exitCode: 0, stdout: `${OID}\n` });
    await git.getStatus('/home/dev/project', 'Ubuntu-24.04');
    expect(calls).toHaveLength(4);
    for (const argv of calls) {
      expect(argv[0]).toBe('wsl.exe');
      expect(argv).toContain('Ubuntu-24.04');
    }
  });

  test('a failing status still fails getStatus', async () => {
    const git = new GitService({
      execGit: async (argv) => ({
        exitCode: argv.includes('status') ? 1 : 0,
        stdout: '',
        stderr: '',
      }),
    });
    await expect(git.getStatus('C:\\repo')).rejects.toMatchObject({ code: 'git_failed' });
  });
});
