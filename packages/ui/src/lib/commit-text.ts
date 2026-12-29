const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Short age: `now`, `5m`, `3h`, `12d`, then the date. */
export function formatAge(dateIso: string, now = Date.now()): string {
  const ms = Date.parse(dateIso);
  if (!Number.isFinite(ms)) return dateIso.slice(0, 10);
  const age = Math.max(0, now - ms);
  if (age < MINUTE) return 'now';
  if (age < HOUR) return `${Math.floor(age / MINUTE)}m`;
  if (age < DAY) return `${Math.floor(age / HOUR)}h`;
  if (age < 30 * DAY) return `${Math.floor(age / DAY)}d`;
  return dateIso.slice(0, 10);
}

/** A merge subject without Git's boilerplate: `fix/spring #283`. `null` when it is worded otherwise. */
export function mergedBranch(subject: string): string | null {
  const pull = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject);
  if (pull) return `${pull[2]} #${pull[1]}`;
  return /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject)?.[1] ?? null;
}

/** A local branch stands for its remote copy; one label per row keeps subjects readable. */
export function primaryRef(refs: readonly string[] | undefined): string | undefined {
  return refs?.find((ref) => !ref.startsWith('origin/')) ?? refs?.[0];
}
