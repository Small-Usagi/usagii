import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const RULE = /^[ \t]+allow_implicit_invocation[ \t]*:.*$/;

/** `agents/openai.yaml` with Codex's rule for picking a skill by itself; '' when nothing is left in it. */
export function editCodexPolicy(raw: string, manualOnly: boolean): string {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const kept = lines.filter((line) => !RULE.test(line));
  const at = kept.findIndex((line) => /^policy[ \t]*:[ \t]*$/.test(line));
  if (manualOnly) {
    const rule = '  allow_implicit_invocation: false';
    if (at >= 0) kept.splice(at + 1, 0, rule);
    else kept.push('policy:', rule);
  } else if (at >= 0 && !/^[ \t]+\S/.test(kept[at + 1] ?? '')) {
    kept.splice(at, 1);
  }
  const text = kept.join('\n').trim();
  return text === '' ? '' : `${text}\n`;
}

/**
 * Codex ignores `disable-model-invocation` in `SKILL.md` and reads the choice from `agents/openai.yaml` next to it.
 * Keeps the rest of that file; removes file and folder when only our rule was in there.
 */
export function writeCodexPolicy(skillFile: string, manualOnly: boolean): void {
  const folder = join(dirname(skillFile), 'agents');
  const file = join(folder, 'openai.yaml');
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    if (!manualOnly) return;
  }
  const next = editCodexPolicy(raw, manualOnly);
  if (next !== '') {
    mkdirSync(folder, { recursive: true });
    if (next !== raw) writeFileSync(file, next, 'utf8');
    return;
  }
  rmSync(file, { force: true });
  try {
    if (readdirSync(folder).length === 0) rmdirSync(folder);
  } catch {
    // The folder is gone, busy, or still holds other files.
  }
}
