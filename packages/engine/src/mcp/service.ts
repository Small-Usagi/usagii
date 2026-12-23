import type { CallToolRequest } from '@modelcontextprotocol/sdk/types.js';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  type AppMethodArgs,
  isWebAddress,
  MCP_INTEGRATIONS,
  MCP_MAX_SERVERS,
  type McpServer,
  type McpState,
  type McpStoredServer,
  type McpTool,
  type McpVendor,
  mcpSlug,
  mcpStoredServerSchema,
} from '@usagii/shared';
import type { ProjectOverridesService } from '../app/project-overrides';
import { AppError } from '../app/router';
import type { EngineSecretStore } from '../app/secrets';
import type { AppSettingsService, AppStoreWorker } from '../app/settings';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import type { ProcessRunner } from '../process/process-runner';
import { connectMcp, type McpConnection, McpError } from './connection';
import { githubToken } from './github-cli';
import { type SignInAttempt, type SignInStore, savedSignIn, startSignIn } from './oauth';
import { type McpRelayServer, type McpRelaySession, mcpRelayEntry } from './relay';

const STORE_KEY = 'mcp.server';
/** A server nobody used for this long is stopped; the next call starts it again. */
const IDLE_MS = 10 * 60_000;
/** Harnesses give up on a server that is slower than about 30 seconds. */
const TOOLS_WAIT_MS = 25_000;
const CALL_TIMEOUT_MS = 30 * 60_000;
/** Taken by Usagii's own tools. */
const RESERVED_SLUGS = new Set(['usagii-subagents', 'usagii']);

/** What a chat's turn decides about one tool call. */
export interface McpAsk {
  /** `mcp__<server>__<tool>`: what permission rules and "allow in this chat" go by. */
  readonly toolKey: string;
  readonly title: string;
  /** Ask even when the chat allows everything. */
  readonly force: boolean;
}

export interface McpTurnInput {
  readonly root: string | null;
  /** Nothing may be changed in this turn. */
  readonly readOnly: boolean;
  readonly ask: (call: McpAsk, signal: AbortSignal) => Promise<boolean>;
  /** A permission rule of the user's, or a plugin, forbids this call. */
  readonly refuses: (toolKey: string, args: Record<string, unknown>) => Promise<boolean>;
}

/** One server a turn can use, under the name agents see. */
export interface McpTurnServer {
  readonly id: string;
  readonly slug: string;
}

export interface McpTurn {
  readonly entries: readonly AcpMcpServerEntry[];
  /** Whether a harness's own permission request is about one of these tools, which ask by themselves. */
  readonly asksItself: (title: string) => boolean;
  readonly close: () => void;
}

interface Live {
  readonly serverId: string;
  readonly connection: Promise<McpConnection>;
  busy: number;
  idle: ReturnType<typeof setTimeout> | undefined;
}

interface Status {
  readonly state: McpState;
  readonly error: McpServer['error'];
}

export interface McpServiceDeps {
  readonly worker: AppStoreWorker;
  readonly settings: Pick<AppSettingsService, 'get' | 'patch' | 'stored' | 'onChange'>;
  readonly secrets: Pick<EngineSecretStore, 'get' | 'set' | 'delete' | 'deleteAll'>;
  readonly overrides: Pick<ProjectOverridesService, 'owner'>;
  readonly runner: ProcessRunner;
  readonly relay: McpRelayServer;
  readonly onChange: () => void;
}

/**
 * @primitive McpService
 * @invariants
 * - One place for the user's MCP servers and the integrations. Chats reach a server only through the relay, so tool
 *   switches, "read only" and approvals hold in every harness, and no harness sees an address, key or sign-in.
 * - Values of variables and sign-ins are in `EngineSecretStore` under `mcp:<id>:`; the list has only names. Removing
 *   a server removes them.
 * - A connection is shared by chats of the same folder, and stopped after `IDLE_MS` without a call, when the server
 *   is switched off, and at shutdown. A chat never waits for a server that doesn't start: it just has no tools.
 * - Usagii never opens a sign-in page by itself; an expired sign-in shows as `signed_out`.
 * @consumers `registerMcpFeature`, `registerIntegrationsFeature`, `DurableChatService`,
 *   `packages/engine/test/mcp-service.test.ts`
 */
export class McpService {
  private servers: Promise<Map<string, McpStoredServer>> | undefined;
  private readonly status = new Map<string, Status>();
  private readonly live = new Map<string, Live>();
  private readonly signIns = new Map<string, SignInAttempt>();
  private readonly stopListening: () => void;
  private closed = false;

  constructor(private readonly deps: McpServiceDeps) {
    this.stopListening = deps.settings.onChange('mcp', () => void this.followSwitches());
  }

  // ---- What there is -------------------------------------------------------------------------------------------

  async list(): Promise<McpServer[]> {
    const servers = [...(await this.load()).values()];
    for (const server of servers) {
      if (!this.status.has(server.id) && (await this.isOn(server.id))) void this.check(server.id);
    }
    return servers.map((server) => this.describe(server));
  }

  private describe(server: McpStoredServer): McpServer {
    const accounts = server.accounts.map(({ signedIn, ...account }) => ({
      ...account,
      state: this.signIns.has(`${server.id}/${account.id}`)
        ? ('signing_in' as const)
        : signedIn
          ? ('ready' as const)
          : ('signed_out' as const),
    }));
    const main = accounts.find((account) => account.id === server.mainId);
    const own = this.status.get(server.id) ?? { state: 'unknown' as const, error: null };
    const state = this.signIns.has(`${server.id}/`)
      ? 'signing_in'
      : main && main.state !== 'ready'
        ? main.state
        : own.state;
    return { ...server, accounts, state, error: state === 'error' ? own.error : null };
  }

  private load(): Promise<Map<string, McpStoredServer>> {
    this.servers ??= this.deps.worker
      .appOp<{ scope: string; json: string }[]>('listSetting', { key: STORE_KEY })
      .then((rows) => {
        const servers = new Map<string, McpStoredServer>();
        for (const row of rows) {
          const parsed = mcpStoredServerSchema.safeParse(JSON.parse(row.json));
          if (!parsed.success) {
            console.warn(`usagii-engine: MCP server ${row.scope} can't be read; ignoring it`);
            continue;
          }
          const server = parsed.data;
          // A first sign-in that was still open when Usagii closed.
          const accounts = server.accounts.filter((a) => a.signedIn || a.login !== null);
          if (server.vendor && accounts.length === 0) continue;
          servers.set(server.id, { ...server, accounts });
        }
        return servers;
      });
    this.servers.catch(() => {
      this.servers = undefined;
    });
    return this.servers;
  }

  private async one(id: string): Promise<McpStoredServer> {
    const server = (await this.load()).get(id);
    if (!server) throw new AppError('unknown_server');
    return server;
  }

  private async save(server: McpStoredServer): Promise<void> {
    (await this.load()).set(server.id, server);
    await this.deps.worker.appOp('putSetting', {
      key: STORE_KEY,
      scope: server.id,
      json: JSON.stringify(server),
    });
    this.deps.onChange();
  }

  private async change(id: string, patch: Partial<McpStoredServer>): Promise<McpStoredServer> {
    const next = { ...(await this.one(id)), ...patch };
    await this.save(next);
    return next;
  }

  private async isOn(id: string, project?: string | null): Promise<boolean> {
    const { enabled, projectEnabled } = await this.deps.settings.get('mcp', project);
    return (project ? projectEnabled[id] : undefined) ?? enabled[id] ?? true;
  }

  private setStatus(id: string, state: McpState, error: McpServer['error'] = null): void {
    this.status.set(id, { state, error });
    this.deps.onChange();
  }

  // ---- Changing servers ----------------------------------------------------------------------------------------

  async add(input: AppMethodArgs<'mcp.add'>): Promise<string> {
    await this.refuseTakenName(input.name);
    checkAddress(input.address);
    const id = `s-${crypto.randomUUID().slice(0, 12)}`;
    await this.create({
      id,
      name: input.name,
      vendor: null,
      address: input.address,
      runsIn: input.runsIn,
      variables: input.variables,
      approval: 'inherit',
      accounts: [],
    });
    void this.check(id);
    return id;
  }

  private async create(
    input: Pick<
      McpStoredServer,
      'id' | 'name' | 'vendor' | 'address' | 'runsIn' | 'approval' | 'accounts'
    > & { readonly variables: readonly { readonly name: string; readonly value: string }[] },
  ): Promise<void> {
    if ((await this.load()).size >= MCP_MAX_SERVERS) throw new AppError('too_many');
    const variables = Object.fromEntries(input.variables.map(({ name, value }) => [name, value]));
    if (input.variables.length > 0) await this.writeVariables(input.id, variables);
    await this.save({
      ...input,
      transport: 'auto',
      folder: '',
      variables: Object.keys(variables),
      tools: [],
      toolsOff: [],
      signIn: input.vendor !== null,
      mainId: input.accounts[0]?.id ?? null,
    });
  }

  /** Agents tell servers apart by the short form of their name. */
  private async refuseTakenName(name: string, exceptId?: string): Promise<void> {
    const slug = mcpSlug(name);
    const taken = [...(await this.load()).values()].some(
      (server) => server.id !== exceptId && mcpSlug(server.name) === slug,
    );
    if (taken || RESERVED_SLUGS.has(slug)) throw new AppError('name_taken');
  }

  async edit({ id, ...patch }: AppMethodArgs<'mcp.edit'>): Promise<void> {
    const before = await this.one(id);
    if (patch.name !== undefined) await this.refuseTakenName(patch.name, id);
    if (patch.address !== undefined) {
      if (before.vendor) throw new AppError('fixed_address');
      checkAddress(patch.address);
    }
    const clean = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    if (patch.address !== undefined && patch.address !== before.address) {
      // What was typed in for one address must not be sent to another.
      if (isWebAddress(patch.address) || isWebAddress(before.address)) {
        await this.deps.secrets.delete(`mcp:${id}:signin:main`);
        Object.assign(clean, { signIn: false });
      }
      if (isWebAddress(before.address) && originOf(before.address) !== originOf(patch.address)) {
        await this.deps.secrets.delete(`mcp:${id}:variables`);
        Object.assign(clean, { variables: [] });
      }
    }
    await this.change(id, clean);
    const restarts = ['address', 'runsIn', 'transport', 'folder'] as const;
    if (restarts.some((key) => patch[key] !== undefined && patch[key] !== before[key])) {
      await this.reconnect(id);
    }
  }

  async setVariable(input: AppMethodArgs<'mcp.setVariable'>): Promise<void> {
    const { id, from, name } = input;
    const server = await this.one(id);
    const now = await this.readVariables(id);
    const value = input.value ?? (from === undefined ? undefined : now[from]);
    if (value === undefined) throw new AppError('missing_value');
    if (name !== from && from !== undefined && server.variables.includes(name)) {
      throw new AppError('name_taken');
    }
    const next = Object.fromEntries(
      Object.entries(now).map(([key, old]) =>
        key === from || key === name ? [name, value] : [key, old],
      ),
    );
    next[name] = value;
    await this.writeVariables(id, next);
    await this.change(id, { variables: Object.keys(next) });
    await this.reconnect(id);
  }

  async removeVariable(id: string, name: string): Promise<void> {
    await this.one(id);
    const { [name]: _gone, ...rest } = await this.readVariables(id);
    await this.writeVariables(id, rest);
    await this.change(id, { variables: Object.keys(rest) });
    await this.reconnect(id);
  }

  async remove(id: string): Promise<void> {
    await this.one(id);
    for (const [key, attempt] of this.signIns) if (key.startsWith(`${id}/`)) attempt.cancel();
    await this.stop(id);
    await this.deps.secrets.deleteAll(`mcp:${id}:`);
    (await this.load()).delete(id);
    this.status.delete(id);
    await this.deps.worker.appOp('putSetting', { key: STORE_KEY, scope: id, json: null });
    // An integration that is connected again starts switched on.
    const { enabled } = await this.deps.settings.get('mcp');
    if (id in enabled) {
      const { [id]: _gone, ...rest } = enabled;
      await this.deps.settings.patch('mcp', { enabled: rest });
    }
    this.deps.onChange();
  }

  private async readVariables(id: string): Promise<Record<string, string>> {
    const raw = await this.deps.secrets.get(`mcp:${id}:variables`);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  }

  private async writeVariables(id: string, values: Record<string, string>): Promise<void> {
    const secret = `mcp:${id}:variables`;
    if (Object.keys(values).length === 0) await this.deps.secrets.delete(secret);
    else await this.deps.secrets.set(secret, JSON.stringify(values));
  }

  // ---- Signing in ----------------------------------------------------------------------------------------------

  /** Connects an integration, or adds one more account to it. */
  async connectIntegration(input: {
    readonly vendor: McpVendor;
    readonly host?: string | undefined;
    readonly cli?: string | undefined;
  }): Promise<{ id: string; url: string | null }> {
    const { vendor, host = null, cli } = input;
    const known = (await this.load()).get(vendor);
    if (cli !== undefined && known?.accounts.some((a) => a.source === 'cli' && a.login === cli)) {
      throw new AppError('already_connected');
    }
    const account: McpStoredServer['accounts'][number] = {
      id: `a-${crypto.randomUUID().slice(0, 12)}`,
      login: cli ?? null,
      source: cli === undefined ? 'browser' : 'cli',
      host,
      signedIn: cli !== undefined,
    };
    if (known) {
      // Signing in again starts over instead of piling up unfinished ones.
      const accounts = known.accounts.filter((a) => a.signedIn || a.login !== null);
      if (accounts.length >= 16) throw new AppError('too_many');
      await this.change(vendor, { accounts: [...accounts, account] });
    } else {
      const { name, address } = MCP_INTEGRATIONS[vendor];
      await this.refuseTakenName(name);
      await this.create({
        id: vendor,
        name,
        vendor,
        address,
        runsIn: 'windows',
        variables: [],
        approval: 'ask',
        accounts: [account],
      });
    }
    if (account.source === 'cli') {
      if (!known) void this.check(vendor);
      return { id: vendor, url: null };
    }
    try {
      return await this.signIn(vendor, account.id);
    } catch (error) {
      await this.dropAccount(vendor, account.id);
      throw error;
    }
  }

  async signIn(id: string, accountId?: string): Promise<{ id: string; url: string | null }> {
    const server = await this.one(id);
    const account = server.accounts.find((a) => a.id === (accountId ?? server.mainId));
    if (server.vendor && !account) throw new AppError('unknown_account');
    if (account?.source === 'cli') throw new AppError('cli_signed_out');
    if (!isWebAddress(server.address)) throw new AppError('no_sign_in');
    const key = `${id}/${account?.id ?? ''}`;
    this.signIns.get(key)?.cancel();
    let attempt: SignInAttempt;
    try {
      attempt = await startSignIn(addressFor(server, account), this.signInStore(id, account?.id));
    } catch (error) {
      if (error instanceof McpError) throw new AppError('sign_in_failed', error.detail);
      throw error;
    }
    this.signIns.set(key, attempt);
    this.deps.onChange();
    void attempt.finished
      .then(
        async () => {
          if (this.signIns.get(key) !== attempt) return;
          this.signIns.delete(key);
          const fresh = await this.one(id);
          await this.change(id, {
            signIn: true,
            accounts: fresh.accounts.map((a) =>
              a.id === account?.id ? { ...a, signedIn: true } : a,
            ),
          });
          await this.stop(id);
          if (account && account.id !== fresh.mainId) await this.learnLogin(id, account.id);
          else await this.check(id);
        },
        async () => {
          if (this.signIns.get(key) !== attempt) return;
          this.signIns.delete(key);
          if (account) await this.dropAccount(id, account.id, true);
          else this.setStatus(id, 'signed_out');
          this.deps.onChange();
        },
      )
      .catch((error: unknown) => {
        console.error(`usagii-engine: MCP sign-in follow-up failed: ${String(error)}`);
      });
    return { id, url: attempt.url };
  }

  /** Signs out, or gives up on a sign-in that is still open. */
  async signOut(id: string, accountId?: string): Promise<void> {
    const server = await this.one(id);
    const account = server.accounts.find((a) => a.id === (accountId ?? server.mainId));
    const open = this.signIns.get(`${id}/${account?.id ?? ''}`);
    if (open) {
      open.cancel();
      return;
    }
    if (account?.source === 'cli') throw new AppError('cli_account');
    await this.deps.secrets.delete(`mcp:${id}:signin:${account?.id ?? 'main'}`);
    if (account) {
      await this.change(id, {
        accounts: server.accounts.map((a) => (a.id === account.id ? { ...a, signedIn: false } : a)),
      });
    }
    if (!account || account.id === server.mainId) {
      await this.stop(id);
      this.setStatus(id, 'signed_out');
    }
  }

  async setMain(id: string, accountId: string): Promise<void> {
    const server = await this.one(id);
    if (!server.accounts.some((a) => a.id === accountId)) throw new AppError('unknown_account');
    await this.change(id, { mainId: accountId });
    await this.reconnect(id);
  }

  async removeAccount(id: string, accountId: string): Promise<void> {
    this.signIns.get(`${id}/${accountId}`)?.cancel();
    await this.dropAccount(id, accountId);
  }

  /** `onlyNew`: one that was signed in to before stays, signed out. */
  private async dropAccount(id: string, accountId: string, onlyNew = false): Promise<void> {
    const server = (await this.load()).get(id);
    const account = server?.accounts.find((a) => a.id === accountId);
    if (!server || !account || (onlyNew && (account.signedIn || account.login !== null))) return;
    const accounts = server.accounts.filter((a) => a.id !== accountId);
    if (accounts.length === 0) {
      await this.remove(id);
      return;
    }
    await this.deps.secrets.delete(`mcp:${id}:signin:${accountId}`);
    const mainGone = server.mainId === accountId;
    await this.change(id, {
      accounts,
      ...(mainGone
        ? { mainId: (accounts.find((a) => a.signedIn) ?? accounts[0])?.id ?? null }
        : {}),
    });
    if (mainGone) await this.reconnect(id);
  }

  private signInStore(id: string, accountId?: string): SignInStore {
    const secret = `mcp:${id}:signin:${accountId ?? 'main'}`;
    return {
      read: () => this.deps.secrets.get(secret),
      write: (value) => this.deps.secrets.set(secret, value),
    };
  }

  // ---- Connections ---------------------------------------------------------------------------------------------

  /** Starts it again, whatever it was doing. */
  async reconnect(id: string): Promise<void> {
    await this.one(id);
    await this.stop(id);
    if (await this.isOn(id)) void this.check(id);
    else this.status.delete(id);
  }

  /** Connects once to see whether it works and which tools it has. Never throws. */
  private async check(id: string): Promise<void> {
    await this.use(id, null, async () => undefined).catch(() => undefined);
    const server = (await this.load()).get(id);
    const main = server?.accounts.find((a) => a.id === server.mainId);
    if (main?.signedIn && main.login === null) await this.learnLogin(id, main.id);
  }

  private async followSwitches(): Promise<void> {
    for (const id of (await this.load()).keys()) {
      const on = await this.isOn(id);
      if (!on) {
        // A project can still have it switched on; its next call starts it again.
        await this.stop(id);
        this.status.delete(id);
      } else if (!this.status.has(id)) {
        void this.check(id);
      }
    }
    this.deps.onChange();
  }

  private async stop(id: string): Promise<void> {
    const mine = [...this.live].filter(([, live]) => live.serverId === id);
    for (const [key, live] of mine) {
      this.live.delete(key);
      clearTimeout(live.idle);
    }
    await Promise.all(
      mine.map(([, live]) => live.connection.then((c) => c.close()).catch(() => undefined)),
    );
  }

  /** Runs `job` on the server's shared connection, starting it when needed. */
  private async use<T>(
    id: string,
    root: string | null,
    job: (connection: McpConnection) => Promise<T>,
    accountId?: string,
  ): Promise<T> {
    if (this.closed) throw new McpError('stopped');
    const server = await this.one(id);
    const account = accountId ?? server.mainId ?? '';
    const cwd = isWebAddress(server.address) || server.folder ? null : root;
    const key = `${id}/${account}/${cwd ?? ''}`;
    let live = this.live.get(key);
    if (!live) {
      live = {
        serverId: id,
        connection: this.open(server, account, cwd, key),
        busy: 0,
        idle: undefined,
      };
      this.live.set(key, live);
    }
    const mine = live;
    mine.busy += 1;
    clearTimeout(mine.idle);
    try {
      return await job(await mine.connection);
    } finally {
      mine.busy -= 1;
      if (mine.busy === 0 && this.live.get(key) === mine) {
        mine.idle = setTimeout(() => {
          this.live.delete(key);
          void mine.connection.then((c) => c.close()).catch(() => undefined);
        }, IDLE_MS);
        mine.idle.unref?.();
      }
    }
  }

  private async open(
    server: McpStoredServer,
    accountId: string,
    cwd: string | null,
    key: string,
  ): Promise<McpConnection> {
    const { id } = server;
    const isMain = accountId === (server.mainId ?? '');
    const current = () => this.live.get(key);
    // Let `use` register this attempt first: everything below checks whether it is still wanted.
    await Promise.resolve();
    const attempt = current();
    if (isMain) this.setStatus(id, 'connecting');
    try {
      const account = server.accounts.find((a) => a.id === accountId);
      const variables = await this.readVariables(id);
      if (account?.source === 'cli') {
        const token = await githubToken(account.login ?? '');
        if (!token) throw new McpError('cli_signed_out');
        variables.Authorization = `Bearer ${token}`;
      }
      const auth =
        isWebAddress(server.address) && account?.source !== 'cli'
          ? await savedSignIn(this.signInStore(id, account?.id))
          : undefined;
      const connection = await connectMcp(
        {
          server: { ...server, address: addressFor(server, account) },
          cwd,
          variables,
          ...(auth ? { auth } : {}),
        },
        {
          runner: this.deps.runner,
          onTools: () => {
            if (isMain) void this.keepTools(id, connection);
          },
        },
      );
      void connection.closed.then(() => {
        if (attempt && current() === attempt) this.live.delete(key);
      });
      if (attempt && current() !== attempt) {
        await connection.close();
        throw new McpError('stopped');
      }
      if (isMain) {
        this.setStatus(id, 'ready');
        await this.keepTools(id, connection);
      }
      return connection;
    } catch (error) {
      const known = error instanceof McpError ? error : new McpError('failed', String(error));
      if (attempt && current() === attempt) {
        this.live.delete(key);
        if (known.code === 'signed_out') await this.markSignedOut(id, accountId);
        else if (isMain) {
          this.setStatus(id, 'error', { code: known.code, detail: known.detail.slice(0, 400) });
        }
      }
      throw known;
    }
  }

  private async markSignedOut(id: string, accountId: string): Promise<void> {
    const server = (await this.load()).get(id);
    if (!server) return;
    await this.change(id, {
      signIn: true,
      accounts: server.accounts.map((a) =>
        a.id === accountId && a.source === 'browser' ? { ...a, signedIn: false } : a,
      ),
    });
    if (accountId === (server.mainId ?? '')) this.setStatus(id, 'signed_out');
  }

  private async keepTools(id: string, connection: McpConnection): Promise<void> {
    const server = (await this.load()).get(id);
    if (!server) return;
    const tools: McpTool[] = connection.tools().map((tool) => ({
      name: tool.name.slice(0, 256),
      description: (tool.annotations?.title ?? tool.title ?? tool.description ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300),
      changes: tool.annotations?.readOnlyHint !== true,
    }));
    if (JSON.stringify(tools) !== JSON.stringify(server.tools)) await this.change(id, { tools });
  }

  /** Asks the service who signed in, when it has a tool for that. */
  private async learnLogin(id: string, accountId: string): Promise<void> {
    const login = await this.use(
      id,
      null,
      async (connection) => {
        const tool = connection
          .tools()
          .find(
            (t) =>
              /^(whoami|get[-_]?(me|self|user|viewer)|atlassianUserInfo|notion-get-self)$/i.test(
                t.name,
              ) &&
              t.annotations?.readOnlyHint !== false &&
              (t.inputSchema.required ?? []).length === 0,
          );
        if (!tool) return null;
        const result = await connection.client.callTool({ name: tool.name, arguments: {} });
        return loginIn(JSON.stringify(result.content ?? ''));
      },
      accountId,
    ).catch(() => null);
    const server = (await this.load()).get(id);
    if (!server || !login) return;
    await this.change(id, {
      accounts: server.accounts.map((a) => (a.id === accountId ? { ...a, login } : a)),
    });
  }

  // ---- Chats ---------------------------------------------------------------------------------------------------

  /** The servers a chat in `root` can use right now. */
  async serversFor(root: string | null): Promise<readonly McpTurnServer[]> {
    const project = root ? await this.deps.overrides.owner(root) : null;
    const found: McpTurnServer[] = [];
    for (const server of (await this.load()).values()) {
      if (!(await this.isOn(server.id, project))) continue;
      const main = server.accounts.find((a) => a.id === server.mainId);
      if (server.vendor && !main?.signedIn) continue;
      if (this.status.get(server.id)?.state === 'signed_out') continue;
      if (server.tools.length > 0 && !server.tools.some((tool) => usable(server, tool))) continue;
      found.push({ id: server.id, slug: mcpSlug(server.name) });
    }
    if (found.length > 0) await this.deps.relay.listen();
    return found;
  }

  /** Lets one turn's harness reach these servers until `close`. */
  openTurn(servers: readonly McpTurnServer[], input: McpTurnInput): McpTurn {
    const { relay } = this.deps;
    const handles = servers.map((server) => relay.open(() => this.session(server.id, input)));
    return {
      entries: servers.map(({ slug }, index) =>
        mcpRelayEntry({
          name: slug,
          pipeName: relay.pipeName,
          token: handles[index]?.token ?? '',
        }),
      ),
      asksItself: (title) =>
        servers.some(({ slug }) =>
          new RegExp(`^(?:mcp__${slug}__|${slug}[_./:]+ ?)[\\w.-]+$`, 'i').test(title.trim()),
        ),
      close: () => {
        for (const handle of handles) handle.close();
      },
    };
  }

  /** One agent's connection to one server. */
  private session(id: string, turn: McpTurnInput): McpRelaySession {
    const calls = new Map<unknown, AbortController>();
    const answer = async (
      method: string,
      params: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<object> => {
      switch (method) {
        case 'initialize':
          return {
            protocolVersion: params.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: (await this.one(id)).name, version: '1' },
          };
        case 'ping':
          return {};
        case 'tools/list':
          return { tools: await this.toolsFor(id, turn) };
        case 'tools/call':
          return await this.callTool(id, params as CallToolRequest['params'], turn, signal);
        default:
          throw new RpcError(-32601, `Not supported: ${method}`);
      }
    };
    return {
      handle: (line, send) => {
        let message: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
        try {
          message = JSON.parse(line);
        } catch {
          send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
          return;
        }
        const { id: requestId, method, params = {} } = message ?? {};
        if (typeof method !== 'string') return;
        if (requestId === undefined) {
          if (method === 'notifications/cancelled') calls.get(params.requestId)?.abort();
          return;
        }
        const abort = new AbortController();
        calls.set(requestId, abort);
        void answer(method, params, abort.signal)
          .then(
            (result) => send({ jsonrpc: '2.0', id: requestId, result }),
            (error: unknown) =>
              send({
                jsonrpc: '2.0',
                id: requestId,
                error: {
                  code: error instanceof RpcError ? error.code : -32603,
                  message: error instanceof RpcError ? error.message : 'Failed',
                },
              }),
          )
          .finally(() => calls.delete(requestId));
      },
      end: () => {
        for (const abort of calls.values()) abort.abort();
      },
    };
  }

  private async toolsFor(id: string, turn: McpTurnInput): Promise<readonly object[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TOOLS_WAIT_MS);
    });
    const tools = await Promise.race([
      this.use(id, turn.root, async (connection) => connection.tools()).catch(() => null),
      late,
    ]).finally(() => clearTimeout(timer));
    if (!tools) return [];
    const server = await this.one(id);
    return tools.filter((tool) => {
      const changes = tool.annotations?.readOnlyHint !== true;
      return usable(server, { name: tool.name, changes }) && !(turn.readOnly && changes);
    });
  }

  private async callTool(
    id: string,
    params: CallToolRequest['params'],
    turn: McpTurnInput,
    signal: AbortSignal,
  ): Promise<object> {
    const server = await this.one(id);
    const refuse = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });
    // Off means off, also for a chat that is already running.
    if (!(await this.isOn(id, turn.root ? await this.deps.overrides.owner(turn.root) : null))) {
      return refuse(`The user switched ${server.name} off.`);
    }
    const toolKey = `mcp__${mcpSlug(server.name)}__${params.name}`;
    try {
      return await this.use(id, turn.root, async (connection) => {
        const tool = connection.tools().find((t) => t.name === params.name);
        if (!tool) return refuse(`${server.name} has no tool named ${params.name}.`);
        const changes = tool.annotations?.readOnlyHint !== true;
        if (
          !usable(server, { name: tool.name, changes }) ||
          (await turn.refuses(toolKey, params.arguments ?? {}))
        ) {
          return refuse('The user does not allow this tool.');
        }
        if (turn.readOnly && changes) return refuse('This chat is read-only.');
        const asks =
          server.approval === 'ask'
            ? changes || server.vendor === null
            : server.approval === 'inherit' && !turn.readOnly;
        if (asks) {
          const details = JSON.stringify(params.arguments ?? {});
          const allowed = await turn.ask(
            {
              toolKey,
              title: `${server.name}: ${params.name}${details === '{}' ? '' : ` ${details}`}`,
              force: server.approval === 'ask',
            },
            signal,
          );
          if (!allowed) return refuse('The user did not allow this.');
        }
        return await connection.client.request({ method: 'tools/call', params }, ResultSchema, {
          signal,
          timeout: CALL_TIMEOUT_MS,
        });
      });
    } catch (error) {
      if (signal.aborted) return refuse('Cancelled.');
      if (error instanceof McpError) {
        return refuse(
          error.code === 'signed_out' || error.code === 'cli_signed_out'
            ? `${server.name} needs the user to sign in again in Usagii's settings.`
            : `${server.name} can't be reached right now. ${error.detail}`.trim(),
        );
      }
      return refuse(error instanceof Error ? error.message.slice(0, 2000) : 'The tool failed.');
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    this.stopListening();
    for (const attempt of this.signIns.values()) attempt.cancel();
    this.signIns.clear();
    await this.deps.relay.close();
    if (this.servers) for (const id of (await this.servers).keys()) await this.stop(id);
  }
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const usable = (
  server: Pick<McpStoredServer, 'approval' | 'toolsOff'>,
  tool: Pick<McpTool, 'name' | 'changes'>,
): boolean => !server.toolsOff.includes(tool.name) && !(tool.changes && server.approval === 'read');

const originOf = (address: string): string =>
  URL.canParse(address) ? new URL(address).origin : '';

function checkAddress(address: string): void {
  if (isWebAddress(address) && !URL.canParse(address)) throw new AppError('invalid_address');
}

/** A company's own server has the same path as the public one. */
function addressFor(
  server: Pick<McpStoredServer, 'address'>,
  account: McpStoredServer['accounts'][number] | undefined,
): string {
  if (!account?.host) return server.address;
  return `https://${account.host}${new URL(server.address).pathname}`;
}

/** The account's name in a service's free-form answer to "who am I". */
export function loginIn(answer: string): string | null {
  const text = answer.replaceAll('\\"', '"');
  const field = /"(?:login|username|email|emailAddress)"\s*:\s*"([^"]{1,120})"/.exec(text)?.[1];
  return field ?? /[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0] ?? null;
}
