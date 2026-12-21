import { describe, expect, test } from 'bun:test';
import { createEngineIpc } from '../src/lib/engine-ipc';

const THREAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** One app launch: an engine IPC whose invoke records each envelope id, then fails the request. */
function launch(): { ipc: ReturnType<typeof createEngineIpc>; ids: string[] } {
  const ids: string[] = [];
  const ipc = createEngineIpc(async (_cmd, args) => {
    const { rawJson } = args as { rawJson: string };
    ids.push((JSON.parse(rawJson) as { id: string }).id);
    throw new Error('stop');
  });
  return { ipc, ids };
}

describe('engine IPC request ids', () => {
  test('two launches never reuse an envelope id (the engine keeps it as a durable command receipt)', async () => {
    const del = (l: ReturnType<typeof launch>) =>
      l.ipc.deleteThread?.(THREAD_ID).catch(() => undefined);
    const first = launch();
    const second = launch();
    await del(first);
    await del(first);
    await del(second);

    const all = [...first.ids, ...second.ids];
    expect(all).toHaveLength(3);
    expect(new Set(all).size).toBe(3);
    for (const id of all) expect(id.length).toBeLessThanOrEqual(64);
  });
});
