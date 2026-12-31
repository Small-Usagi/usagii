import type { TerminalProfileId } from '@usagii/shared';

const REASON_RE = /\b(error|EADDRINUSE|already in use|failed|panicked|cannot|not found)\b/i;
/** Lines that only repeat that something failed (`error: script "dev" exited with code 1`). */
const ECHO_RE = /exited with code|ELIFECYCLE|^error: script|Command failed/i;
const MAX_REASON = 300;

/**
 * The line typed into a shell so that the shell ends together with the server. Without this a server
 * that crashes leaves its shell open, and nobody hears of it. A comment or `;` at the command's end is
 * dropped, as it would swallow or break what follows; an escaped space or `;` is part of the command.
 *
 * @consumers `DevServerManager`
 */
export function endWithCommand(command: string, profile: TerminalProfileId): string {
  if (profile === 'cmd') return `${command} && exit 0 || exit 1`;
  const powershell = profile === 'powershell' || profile === 'pwsh';
  const line = command
    .replace(
      powershell ? /(?<!(?<!`)(?:``)*`)\s+#[^'"`]*$/ : /(?<!(?<!\\)(?:\\\\)*\\)\s+#[^'"`]*$/,
      '',
    )
    .replace(powershell ? /(?<!(?<!`)(?:``)*`)[\s;]+$/ : /(?<!(?<!\\)(?:\\\\)*\\)[\s;]+$/, '');
  if (powershell) {
    return `${line}; if (!$?) { exit 1 }; exit 0`;
  }
  return `${line}; exit ${profile === 'fish' ? '$status' : '$?'}`;
}

/** The line of a server's last output that says best why it ended, if any does. */
export function crashReason(output: string): string | undefined {
  const lines = Bun.stripANSI(output)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        REASON_RE.test(line) && !line.includes('exit 1') && !/exit \$(\?|status)/.test(line),
    );
  const line = lines.findLast((entry) => !ECHO_RE.test(entry)) ?? lines.at(-1);
  return line?.slice(0, MAX_REASON);
}
