import { readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { AcpAuthMethod, HarnessManifest } from '@usagii/shared';
import { hasUnsafeCmdArgs, windowsCmdExe } from '../process/windows-cmd';
import { compareSemver } from './registry';
import { attachProcessTreeGuard, terminateProcessTree } from './transport/process-tree';

const DEFAULT_TIMEOUT_MS = 15_000;
const AUTH_TIMEOUT_MS = 300_000;

export interface AcpMcpCapabilities {
  readonly http?: boolean;
  readonly sse?: boolean;
}

export interface AcpAnswer {
  /** `agentInfo.version`, when it says. */
  readonly version: string | null;
  /** `agentInfo.name`, when it says. */
  readonly agentName?: string | null;
  /** `agentCapabilities.mcpCapabilities`, when advertised. */
  readonly mcpCapabilities?: AcpMcpCapabilities | null;
  /** `authMethods` advertised during ACP `initialize` (bounded, sanitized metadata only). */
  readonly authMethods?: readonly AcpAuthMethod[];
}

export interface ProbedMcpCapabilities {
  readonly mcpTools?: boolean;
  readonly mcpHttp?: boolean;
}

/**
 * Derives runtime `capabilities.mcpTools` / `capabilities.mcpHttp` overrides from an ACP `initialize` reply.
 */
export function resolveProbedCapabilities(
  manifest: Pick<HarnessManifest, 'harnessId'>,
  answer: AcpAnswer | null,
  parsedVersion: string | null,
): ProbedMcpCapabilities | null {
  const mcpTools = resolveProbedMcpTools(manifest, answer, parsedVersion);
  const mcpHttp = answer?.mcpCapabilities?.http === true ? true : undefined;
  if (mcpTools === undefined && mcpHttp === undefined) return null;
  return {
    ...(mcpTools !== undefined ? { mcpTools } : {}),
    ...(mcpHttp !== undefined ? { mcpHttp } : {}),
  };
}

/**
 * Derives a runtime `capabilities.mcpTools` override from an ACP `initialize` reply.
 * - Advertising `agentCapabilities.mcpCapabilities` (`http` or `sse`) upgrades static `mcpTools: false` to `true`.
 * - Legacy `svkozak/pi-acp` (`pi` < `0.1.0`, no `mcpCapabilities`) is downgraded to `false`.
 * - `undefined` keeps the manifest's own default.
 */
export function resolveProbedMcpTools(
  manifest: Pick<HarnessManifest, 'harnessId'>,
  answer: AcpAnswer | null,
  parsedVersion: string | null,
): boolean | undefined {
  if (answer?.mcpCapabilities?.http === true || answer?.mcpCapabilities?.sse === true) {
    return true;
  }
  if (
    manifest.harnessId === 'pi' &&
    parsedVersion !== null &&
    compareSemver(parsedVersion, '0.1.0') < 0 &&
    (answer?.agentName === undefined || answer?.agentName === null || answer.agentName === 'pi-acp')
  ) {
    return false;
  }
  return undefined;
}

interface AcpTarget {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly cwd?: string;
}

/** The result of an ACP request; `undefined` when the program refused it or went away. */
type Request = (method: string, params: unknown) => Promise<unknown>;

/**
 * @primitive acpHandshake
 * @invariants
 * - Starts the program, sends one ACP `initialize` request (protocol v1) and stops the program again. No session
 *   is opened and nothing else is sent.
 * - `null` means it does not speak ACP here: it failed to start, answered something else, or stayed silent.
 * - Resolves only after the process is gone, so its folder can be deleted. The process also ends with the engine.
 * @consumers `probeInstalledHarnesses`, `HarnessInstaller`
 */
export async function acpHandshake(
  binaryPath: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  timeoutMs?: number,
): Promise<AcpAnswer | null> {
  return converse({ binaryPath, args, env, timeoutMs }, initialize);
}

/** One choice of an ACP session option, such as a model. */
export interface AcpOptionChoice {
  readonly value: string;
  readonly name: string;
}

export interface AcpSessionOption {
  readonly current: string | null;
  readonly choices: readonly AcpOptionChoice[];
}

/**
 * @primitive acpSessionOption
 * @invariants
 * - Opens an empty session in `cwd` and reads the choices of one session option. No prompt is sent, so nothing is
 *   used of a plan or key.
 * - `null` when the program didn't open a session or has no such option. Resolves only after the process is gone.
 * @consumers `HarnessModels`
 */
export async function acpSessionOption(
  target: AcpTarget & { readonly cwd: string },
  optionId: string,
): Promise<AcpSessionOption | null> {
  return converse(target, async (request) => {
    if (!(await initialize(request))) return null;
    const session = await request('session/new', { cwd: target.cwd, mcpServers: [] });
    const option = list(field(session, 'configOptions')).find(
      (entry) => field(entry, 'id') === optionId,
    );
    if (option === undefined) return null;
    const current = field(option, 'currentValue');
    // Choices may be listed in groups.
    const choices = list(field(option, 'options')).flatMap((entry) => {
      const group = field(entry, 'options');
      return Array.isArray(group) ? (group as unknown[]) : [entry];
    });
    return {
      current: typeof current === 'string' ? current : null,
      choices: choices.flatMap((choice) => {
        const value = field(choice, 'value');
        const name = field(choice, 'name');
        return typeof value === 'string'
          ? [{ value, name: typeof name === 'string' && name.trim() ? name.trim() : value }]
          : [];
      }),
    };
  });
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/**
 * @primitive acpAuthenticate
 * @invariants
 * - Sends `initialize` followed by `authenticate({ methodId })` for a user-initiated sign-in, then stops the process.
 * - Never sends prompts or opens a session. Resolves `false` on refusal, error, or timeout.
 * @consumers `registerProvidersFeature` (`harnesses.authenticate`)
 */
export async function acpAuthenticate(target: AcpTarget, methodId: string): Promise<boolean> {
  const authTimeout = target.timeoutMs ?? AUTH_TIMEOUT_MS;
  const result = await converse({ ...target, timeoutMs: authTimeout }, async (request) => {
    let initTimer: ReturnType<typeof setTimeout> | undefined;
    const init = await Promise.race([
      initialize(request),
      new Promise<null>((resolve) => {
        initTimer = setTimeout(() => resolve(null), DEFAULT_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(initTimer));
    if (!init) return false;
    if (!init.authMethods?.some((m) => m.id === methodId)) {
      return false;
    }
    const reply = await request('authenticate', { methodId });
    return reply !== undefined;
  });
  return result === true;
}

function parseAuthMethods(raw: unknown): readonly AcpAuthMethod[] {
  if (!Array.isArray(raw)) return [];
  const parsed: AcpAuthMethod[] = [];
  for (const item of raw) {
    if (parsed.length >= 16) break;
    const id = field(item, 'id');
    const name = field(item, 'name');
    const description = field(item, 'description');
    if (typeof id !== 'string' || !id.trim() || id.length > 128) continue;
    const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 128) : id;
    const cleanDesc =
      typeof description === 'string' && description.trim()
        ? description.trim().slice(0, 256)
        : undefined;
    parsed.push({ id, name: cleanName, ...(cleanDesc ? { description: cleanDesc } : {}) });
  }
  return parsed;
}

async function initialize(request: Request): Promise<AcpAnswer | null> {
  const result = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  if (typeof field(result, 'protocolVersion') !== 'number') return null;
  const info = field(result, 'agentInfo');
  const version = field(info, 'version');
  const name = field(info, 'name');
  const mcpCaps = field(field(result, 'agentCapabilities'), 'mcpCapabilities');
  const http = field(mcpCaps, 'http');
  const sse = field(mcpCaps, 'sse');
  const mcpCapabilities: AcpMcpCapabilities | null =
    typeof http === 'boolean' || typeof sse === 'boolean'
      ? {
          ...(typeof http === 'boolean' ? { http } : {}),
          ...(typeof sse === 'boolean' ? { sse } : {}),
        }
      : null;
  const authMethods = parseAuthMethods(field(result, 'authMethods'));
  return {
    version: typeof version === 'string' ? version : null,
    agentName: typeof name === 'string' ? name : null,
    mcpCapabilities,
    authMethods,
  };
}

/** Starts the program, lets `talk` send requests one after another, and stops the program again. */
async function converse<T>(
  target: AcpTarget,
  talk: (request: Request) => Promise<T>,
): Promise<T | null> {
  const { binaryPath, args } = target;
  const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
  if (isCmdShim && hasUnsafeCmdArgs(args)) return null;
  const command = isCmdShim
    ? [windowsCmdExe(), '/d', '/c', binaryPath, ...args]
    : [binaryPath, ...args];
  let stop: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const child = Bun.spawn(command, {
      env: { ...target.env },
      ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
    });
    // Without it, a program behind a `.cmd` file would go on when the engine stops in the middle of this.
    const guard = attachProcessTreeGuard(child.pid);
    stop = async () => {
      await terminateProcessTree(child.pid).catch(() => false);
      child.kill();
      guard?.close();
      await Promise.race([child.exited, Bun.sleep(2_000)]);
    };
    const messages = readMessages(child.stdout);
    let id = 0;
    const request: Request = async (method, params) => {
      id += 1;
      void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      await child.stdin.flush();
      for (;;) {
        const { value, done } = await messages.next();
        if (done) return undefined;
        // A request from the program can carry the same id, but has a method.
        if (field(value, 'id') === id && field(value, 'method') === undefined) {
          return field(value, 'result');
        }
      }
    };
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), target.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    });
    return await Promise.race([talk(request), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    await stop?.();
  }
}

async function* readMessages(stdout: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      yield message;
    }
  }
}

interface CachedAcpEntry {
  readonly ok: boolean;
  readonly answer: AcpAnswer | null;
}

/** Whether a program answered (and its `initialize` reply), by file and arguments. */
const answered = new Map<string, CachedAcpEntry>();
let answersFile: string | undefined;

/** Remembers the answers in `file`, so the next engine start doesn't start every program again. */
export function rememberAcpAnswers(file: string): void {
  answersFile = file;
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    for (const [key, entry] of Object.entries(saved ?? {})) {
      if (typeof entry === 'boolean') {
        // Files up to 0.1.0-beta.2 kept no answer. Ask a program that answered again, or its MCP
        // capabilities stay unknown until it is updated.
        if (!entry) answered.set(key, { ok: false, answer: null });
      } else if (typeof entry === 'object' && entry !== null && 'ok' in entry) {
        const rec = entry as { ok?: unknown; answer?: AcpAnswer | null };
        const ok = rec.ok === true;
        // Pre-authMethods entries stay out of the cache so upgraded builds re-probe once.
        if (ok && rec.answer?.authMethods === undefined) continue;
        answered.set(key, { ok, answer: rec.answer ?? null });
      }
    }
  } catch {
    // Nothing saved yet.
  }
}

/** `keepFailure`: don't try this file again after it stayed silent, because waiting for it slows every start. */
export async function cachedAcpHandshake(
  binaryPath: string,
  args: readonly string[],
  handshake: (
    path: string,
    args: readonly string[],
    timeoutMs?: number,
  ) => Promise<AcpAnswer | null>,
  keepFailure: boolean,
): Promise<CachedAcpEntry> {
  const file = await stat(binaryPath).catch(() => null);
  const key = JSON.stringify([binaryPath, file?.mtimeMs, file?.size, args]);
  const known = answered.get(key);
  if (known && (known.ok || keepFailure)) return known;
  const answer = await handshake(binaryPath, args, keepFailure ? 5_000 : undefined);
  const ok = answer !== null;
  if (!ok && !keepFailure) return { ok: false, answer: null };
  // A new build of the same program replaces what was known about the old one.
  const program = `${JSON.stringify([binaryPath]).slice(0, -1)},`;
  for (const old of answered.keys()) if (old.startsWith(program)) answered.delete(old);
  const entry: CachedAcpEntry = { ok, answer };
  answered.set(key, entry);
  if (answersFile) {
    try {
      writeFileSync(answersFile, JSON.stringify(Object.fromEntries(answered)));
    } catch {
      // Only costs time: the next start checks again.
    }
  }
  return entry;
}
