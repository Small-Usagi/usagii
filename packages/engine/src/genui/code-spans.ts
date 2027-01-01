/** Text without its whole inline code spans. Each ends at a run of as many backticks as it began with. Linear. */
export function outsideCodeSpans(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map((run) => ({ at: run.index, size: run[0].length }));
  /** For each run, the next one of its size. */
  const closing: (number | undefined)[] = [];
  const nextOfSize = new Map<number, number>();
  for (const [index, { size }] of [...runs.entries()].reverse()) {
    closing[index] = nextOfSize.get(size);
    nextOfSize.set(size, index);
  }
  let out = '';
  let from = 0;
  for (const [index, { at }] of runs.entries()) {
    const end = runs[closing[index] ?? -1];
    // A run inside the span before it opens nothing.
    if (!end || at < from) continue;
    out += text.slice(from, at);
    from = end.at + end.size;
  }
  return out + text.slice(from);
}
