import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';

/**
 * @primitive MachineStore
 * @invariants
 * - Owns Tier 0 (Machine-Global) state at `<dataRoot>/machine.json` and `<dataRoot>/tools/`.
 * - Stores discovered CLI binaries (`HarnessRegistry` probe cache), installed optional tools/WASMs,
 *   and WSL2 distro inventory strictly at machine level so switching or creating profiles NEVER
 *   loses installed harnesses or forces re-probing/reinstallation.
 * - Uses atomic write-temp-and-rename updates (UUID temp names, so writes in the same
 *   millisecond never collide; a failed write removes its temp file); contains zero user credentials or profile-scoped data.
 * @consumers `ProfileManager`, `ToolManager`, `HarnessRegistry`, `packages/engine/test/profiles.test.ts`
 */

export const machineHarnessProbeSchema = z.strictObject({
  harnessId: z.string().min(1).max(64),
  binaryPath: z.string().min(1).max(1024),
  version: z.string().max(128).nullable().default(null),
  installed: z.boolean(),
  probedAt: z.int().nonnegative(),
});
export type MachineHarnessProbe = z.infer<typeof machineHarnessProbeSchema>;

export const machineToolRecordSchema = z.strictObject({
  toolId: z.string().min(1).max(128),
  version: z.string().min(1).max(64),
  installDir: z.string().min(1).max(1024),
  installedAt: z.int().nonnegative(),
});
export type MachineToolRecord = z.infer<typeof machineToolRecordSchema>;

export const machineStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  harnesses: z.record(z.string().min(1).max(64), machineHarnessProbeSchema),
  tools: z.record(z.string().min(1).max(128), machineToolRecordSchema),
  wslDistros: z.array(z.string().min(1).max(128)).max(64),
  updatedAt: z.int().nonnegative(),
});
export type MachineState = z.infer<typeof machineStateSchema>;

function emptyMachineState(now: number): MachineState {
  return {
    schemaVersion: 1,
    harnesses: {},
    tools: {},
    wslDistros: [],
    updatedAt: now,
  };
}

export class MachineStore {
  readonly filePath: string;
  readonly toolsDir: string;
  private readonly now: () => number;
  private state: MachineState;

  constructor(dataRoot: string, options: { readonly now?: () => number } = {}) {
    this.filePath = join(dataRoot, 'machine.json');
    this.toolsDir = join(dataRoot, 'tools');
    this.now = options.now ?? Date.now;
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(this.toolsDir, { recursive: true });
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): MachineState {
    if (!existsSync(this.filePath)) {
      const initial = emptyMachineState(this.now());
      this.persist(initial);
      return initial;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const validated = machineStateSchema.safeParse(parsed);
      if (validated.success) {
        return validated.data;
      }
    } catch {
      // Corrupt or truncated file falls back to clean machine state.
    }
    const fallback = emptyMachineState(this.now());
    this.persist(fallback);
    return fallback;
  }

  private persist(next: MachineState): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      renameSync(tmp, this.filePath);
    } catch (error) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // Best effort: the write error below is the one the caller needs.
      }
      throw error;
    }
  }

  getState(): MachineState {
    return {
      schemaVersion: 1,
      harnesses: { ...this.state.harnesses },
      tools: { ...this.state.tools },
      wslDistros: [...this.state.wslDistros],
      updatedAt: this.state.updatedAt,
    };
  }

  upsertHarnessProbe(probe: MachineHarnessProbe): MachineHarnessProbe {
    const validated = machineHarnessProbeSchema.parse(probe);
    this.state = {
      ...this.state,
      harnesses: {
        ...this.state.harnesses,
        [validated.harnessId]: validated,
      },
      updatedAt: this.now(),
    };
    this.persist(this.state);
    return validated;
  }

  getHarnessProbe(harnessId: string): MachineHarnessProbe | null {
    return this.state.harnesses[harnessId] ?? null;
  }

  listHarnessProbes(): readonly MachineHarnessProbe[] {
    return Object.values(this.state.harnesses);
  }

  upsertTool(record: MachineToolRecord): MachineToolRecord {
    const validated = machineToolRecordSchema.parse(record);
    this.state = {
      ...this.state,
      tools: {
        ...this.state.tools,
        [validated.toolId]: validated,
      },
      updatedAt: this.now(),
    };
    this.persist(this.state);
    return validated;
  }

  listTools(): readonly MachineToolRecord[] {
    return Object.values(this.state.tools);
  }

  setWslDistros(distros: readonly string[]): void {
    const deduped = [...new Set(distros.map((d) => d.trim()).filter(Boolean))].slice(0, 64);
    this.state = {
      ...this.state,
      wslDistros: deduped,
      updatedAt: this.now(),
    };
    this.persist(this.state);
  }

  listWslDistros(): readonly string[] {
    return [...this.state.wslDistros];
  }
}
