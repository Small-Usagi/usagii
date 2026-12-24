import { type FSWatcher, mkdirSync, watch } from 'node:fs';

/** Several writes to one file arrive as a burst; one call is enough for all of them. */
const SETTLE_MS = 250;

/**
 * Calls `onChange` after something below `dir` changed, also when another program did it, such as an agent writing a
 * new skill. Makes the folder when it is missing. A folder that can't be watched is left alone. Returns a stop.
 */
export function watchFolder(dir: string, onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    watcher = watch(dir, { recursive: true, persistent: false }, () => {
      clearTimeout(timer);
      timer = setTimeout(onChange, SETTLE_MS);
    });
    watcher.on('error', () => watcher?.close());
  } catch {
    // Lists still load; they only miss changes made outside the app.
  }
  return () => {
    clearTimeout(timer);
    watcher?.close();
  };
}
