/** Lanes drawn side by side; any further ones share the last. */
export const COMMIT_LANES_MAX = 5;

/** What one row of a commit graph draws, by lane index. */
export interface CommitLaneRow {
  /** Lane of this commit's dot. */
  readonly at: number;
  /** Lanes that end in the dot from above. */
  readonly into: readonly number[];
  /** Lanes that leave the dot below, first parent first. */
  readonly out: readonly number[];
  /** Lanes that pass the row without touching the dot. */
  readonly pass: readonly number[];
  /** Lanes still open below the row, for the stretch beside expanded content. */
  readonly after: readonly number[];
}

export interface CommitLaneLayout {
  readonly rows: readonly CommitLaneRow[];
  readonly laneCount: number;
}

/** Whether two rows draw the same picture; a layout run again over a longer list repeats most rows. */
export function sameLanes(a: CommitLaneRow | undefined, b: CommitLaneRow | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.at !== b.at) return false;
  return (
    a.into.join() === b.into.join() &&
    a.out.join() === b.out.join() &&
    a.pass.join() === b.pass.join() &&
    a.after.join() === b.after.join()
  );
}

const openLanes = (lanes: readonly (string | null)[]): number[] => {
  const open: number[] = [];
  for (let i = 0; i < lanes.length; i += 1) if (lanes[i] !== null) open.push(i);
  return open;
};

/**
 * @primitive layoutCommitLanes
 * @invariants
 * - One pass over the list, one self-contained row per commit: a virtual list can draw any slice, and
 *   rows may have different heights (`<CommitGraph />` draws one SVG with a fixed row height).
 * - A parent beyond the end of the list keeps its lane open, so the next page continues the line.
 * @consumers `<CommitRow />` lists (`features/git-history`, `ProjectTimeline`)
 */
export function layoutCommitLanes(
  commits: readonly { readonly id: string; readonly parents?: readonly string[] }[],
): CommitLaneLayout {
  const lanes: (string | null)[] = [];
  const rows: CommitLaneRow[] = [];
  let laneCount = 1;
  const claim = (id: string): number => {
    const free = lanes.indexOf(null);
    if (free === -1) return lanes.push(id) - 1;
    lanes[free] = id;
    return free;
  };

  for (const commit of commits) {
    const into: number[] = [];
    const pass: number[] = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (lanes[i] === commit.id) into.push(i);
      else if (lanes[i] !== null) pass.push(i);
    }
    const at = into[0] ?? claim(commit.id);
    for (const lane of into) lanes[lane] = null;

    const [first, ...others] = commit.parents ?? [];
    lanes[at] = first ?? null;
    const out = first === undefined ? [] : [at];
    for (const parent of others) {
      const known = lanes.indexOf(parent);
      out.push(known === -1 ? claim(parent) : known);
    }
    while (lanes.length > 0 && lanes.at(-1) === null) lanes.pop();
    laneCount = Math.max(laneCount, lanes.length, at + 1);
    rows.push({ at, into, out, pass, after: openLanes(lanes) });
  }
  return { rows, laneCount: Math.min(laneCount, COMMIT_LANES_MAX) };
}
