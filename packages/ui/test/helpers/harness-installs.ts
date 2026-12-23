import type { HarnessInstall } from '@usagii/shared';
import type { AppRpc } from '../../src/lib/app-rpc';
import { createHarnessInstalls } from '../../src/lib/harness-installs';

/** The real client over a pretend engine: `emit` sends what the installer would report. */
export function fakeInstalls(
  ids: readonly string[],
  onInstalledChange?: () => void,
  answers = true,
) {
  const calls: string[] = [];
  let listener: (install: HarnessInstall) => void = () => undefined;
  const idle = (harnessId: string): HarnessInstall => ({
    harnessId,
    approxBytes: 520_000_000,
    installed: null,
    update: null,
    job: null,
    error: null,
  });
  const rpc = {
    call: async (method: string, params?: { harnessId?: string }) => {
      if (!answers) throw new Error('unknown_method');
      if (method === 'harnesses.installs') return { installs: ids.map(idle) };
      calls.push(`${method.replace('harnesses.', '')}:${params?.harnessId}`);
      return {};
    },
    on: (_topic: string, next: typeof listener) => {
      listener = next;
      return () => undefined;
    },
    onReconnect: () => () => undefined,
  } as unknown as AppRpc;
  const installs = createHarnessInstalls(rpc, onInstalledChange);
  void installs.load();
  const emit = (harnessId: string, change: Partial<HarnessInstall>): void =>
    listener({ ...idle(harnessId), ...change });
  return { installs, calls, emit };
}
