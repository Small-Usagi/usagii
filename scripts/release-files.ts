/**
 * What a release needs besides the installer, both taken from `CHANGELOG.md`:
 *
 *   bun run scripts/release-files.ts notes <tag> <file>     the text of the GitHub release
 *   bun run scripts/release-files.ts manifest <tag> <dir>   `latest.json`, which installed apps read to update
 *
 * Both fail when the version has no notes.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseChangelog } from '../packages/shared/src/app/changelog';

const DOWNLOADS = 'https://github.com/Small-Usagi/usagii/releases/download';

export function notesFor(changelog: string, tag: string): { date: string; body: string } {
  const version = tag.replace(/^v/, '');
  const entry = parseChangelog(changelog).find(({ release }) => release.version === version);
  if (!entry || !(entry.release.added || entry.release.improved || entry.release.fixed)) {
    throw new Error(`CHANGELOG.md has no notes under "## ${version} - YYYY-MM-DD"`);
  }
  return { date: entry.release.date, body: entry.body };
}

/** The file Tauri's updater reads. `dir` holds the installer and the signature made next to it. */
export function updateManifest(changelog: string, tag: string, dir: string): object {
  const { date, body } = notesFor(changelog, tag);
  const installers = readdirSync(dir).filter((name) => name.endsWith('-setup.exe'));
  const [installer] = installers;
  if (!installer || installers.length > 1) {
    throw new Error(`expected one installer in ${dir}, found ${installers.length}`);
  }
  return {
    version: tag.replace(/^v/, ''),
    notes: body,
    pub_date: `${date}T00:00:00Z`,
    platforms: {
      'windows-x86_64': {
        signature: readFileSync(join(dir, `${installer}.sig`), 'utf8').trim(),
        url: `${DOWNLOADS}/${tag}/${encodeURIComponent(installer)}`,
      },
    },
  };
}

if (import.meta.main) {
  const [command, tag, target] = process.argv.slice(2);
  const changelog = readFileSync(resolve(import.meta.dir, '..', 'CHANGELOG.md'), 'utf8');
  try {
    if (!tag || !target) throw new Error('usage: release-files <notes|manifest> <tag> <file|dir>');
    if (command === 'notes') writeFileSync(target, `${notesFor(changelog, tag).body}\n`);
    else if (command === 'manifest') {
      const manifest = updateManifest(changelog, tag, target);
      writeFileSync(join(target, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    } else throw new Error(`unknown command ${command}`);
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
