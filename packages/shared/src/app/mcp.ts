import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

/** Most servers and integrations one profile can have. */
export const MCP_MAX_SERVERS = 64;
/** Most environment variables or headers of one server. */
export const MCP_MAX_VARIABLES = 64;

export const isWebAddress = (address: string): boolean => /^https?:\/\//i.test(address.trim());

/** The name agents see in front of a server's tools: `mcp__<slug>__<tool>`. */
export function mcpSlug(name: string): string {
  const dashed = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  // Trim the dashes at each end by index: a `^-+|-+$` pattern is slow on long runs of dashes.
  let start = 0;
  let end = dashed.length;
  while (start < end && dashed[start] === '-') start += 1;
  while (end > start && dashed[end - 1] === '-') end -= 1;
  const slug = dashed.slice(start, end).slice(0, 40);
  return slug || 'server';
}

const quoted = (part: string): string => (part === '' || /\s/.test(part) ? `"${part}"` : part);

/** Splits a command line at spaces outside quotes. Backslashes are kept, because Windows paths use them. */
export function splitCommandLine(line: string): string[] {
  return [...line.matchAll(/(?:[^\s"']|"[^"]*"|'[^']*')+/g)].map(([part]) =>
    part.replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single ?? ''),
  );
}

export interface McpConfigServer {
  readonly name: string;
  readonly address: string;
  readonly variables: readonly { readonly name: string; readonly value: string }[];
}

const entries = (value: unknown): [string, unknown][] =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];

/** Reads one table of servers, however the tool spells it: `command` + `args`, a `command` list, or a `url`. */
export function mcpServersFrom(table: unknown): McpConfigServer[] {
  return entries(table).flatMap(([name, raw]) => {
    const server = Object.fromEntries(entries(raw));
    const command = Array.isArray(server.command) ? server.command : [server.command];
    const args = Array.isArray(server.args) ? server.args : [];
    const url = [server.url, server.httpUrl, server.serverUrl].find((v) => typeof v === 'string');
    const address =
      typeof url === 'string'
        ? url.trim()
        : typeof command[0] === 'string' && command[0] !== ''
          ? [...command, ...args].map((part) => quoted(String(part))).join(' ')
          : '';
    if (!address || address.length > 2048) return [];
    const variables = entries(
      isWebAddress(address)
        ? (server.headers ?? server.http_headers)
        : (server.env ?? server.environment),
    ).map(([key, value]) => ({ name: key, value: String(value) }));
    return [{ name: name.slice(0, 80), address, variables: variables.slice(0, MCP_MAX_VARIABLES) }];
  });
}

/** Reads the JSON most servers print in their docs. `[]` when there is no server in it. */
export function parseMcpConfig(text: string): McpConfigServer[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Docs often show only the inside: `"notes": { "command": ... }`.
    try {
      json = JSON.parse(`{${text.trim().replace(/,$/, '')}}`);
    } catch {
      return [];
    }
  }
  const top = Object.fromEntries(entries(json));
  const nested = Object.fromEntries(entries(top.mcp));
  const table = top.mcpServers ?? top.servers ?? nested.servers ?? top.mcp ?? json;
  return mcpServersFrom(table).slice(0, MCP_MAX_SERVERS);
}

/** Ready-made connections. Their names and descriptions are UI text; each signs in on the vendor's own site. */
export const MCP_INTEGRATIONS = {
  cloudflare: { name: 'Cloudflare', address: 'https://mcp.cloudflare.com/mcp' },
  github: { name: 'GitHub', address: 'https://api.githubcopilot.com/mcp/' },
  gitlab: { name: 'GitLab', address: 'https://gitlab.com/api/v4/mcp' },
  atlassian: { name: 'Jira and Confluence', address: 'https://mcp.atlassian.com/v1/mcp' },
  linear: { name: 'Linear', address: 'https://mcp.linear.app/mcp' },
  notion: { name: 'Notion', address: 'https://mcp.notion.com/mcp' },
  posthog: { name: 'PostHog', address: 'https://mcp.posthog.com/mcp' },
  sentry: { name: 'Sentry', address: 'https://mcp.sentry.dev/mcp' },
  stripe: { name: 'Stripe', address: 'https://mcp.stripe.com' },
  supabase: { name: 'Supabase', address: 'https://mcp.supabase.com/mcp' },
  vercel: { name: 'Vercel', address: 'https://mcp.vercel.com' },
} as const satisfies Readonly<Record<string, { name: string; address: string }>>;
export type McpVendor = keyof typeof MCP_INTEGRATIONS;
export const mcpVendorSchema = z.enum(Object.keys(MCP_INTEGRATIONS) as [McpVendor, ...McpVendor[]]);

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const name = z.string().trim().min(1).max(80);
const address = z.string().trim().min(1).max(2048);
const variableName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\s:=]+$/);
const variableValue = z.string().min(1).max(16_384);
export const mcpRunsInSchema = z.enum(['windows', 'wsl']);
export const mcpTransportChoiceSchema = z.enum(['auto', 'http', 'sse']);
/**
 * `inherit`: the chat's permissions decide. `allow`: never ask. `ask`: always ask (for an integration only before
 * something changes). `read`: tools that change something are kept from agents.
 */
export const mcpApprovalSchema = z.enum(['inherit', 'allow', 'ask', 'read']);
export type McpApproval = z.infer<typeof mcpApprovalSchema>;
export const mcpStateSchema = z.enum([
  'unknown',
  'connecting',
  'ready',
  'signed_out',
  'signing_in',
  'error',
]);
export type McpState = z.infer<typeof mcpStateSchema>;

export const mcpToolSchema = z.strictObject({
  name: z.string().min(1).max(256),
  description: z.string().max(300),
  /** The server doesn't promise that this one only reads. */
  changes: z.boolean(),
});
export type McpTool = z.infer<typeof mcpToolSchema>;

const accountBase = z.strictObject({
  id,
  /** Who it is, when the service says so. */
  login: z.string().max(200).nullable(),
  /** `cli`: the sign-in belongs to the service's own command line tool. */
  source: z.enum(['browser', 'cli']),
  /** A company's own server. */
  host: z.string().max(253).nullable(),
});

const serverBase = z.strictObject({
  id,
  name,
  /** The ready-made integration it is; `null` for a server the user added. */
  vendor: mcpVendorSchema.nullable(),
  address,
  runsIn: mcpRunsInSchema,
  transport: mcpTransportChoiceSchema,
  /** Empty: the chat's project. */
  folder: z.string().max(1024),
  variables: z.array(variableName).max(MCP_MAX_VARIABLES),
  approval: mcpApprovalSchema,
  tools: z.array(mcpToolSchema).max(512),
  toolsOff: z.array(z.string().max(256)).max(512),
  /** It asked for a sign-in once. */
  signIn: z.boolean(),
  mainId: id.nullable(),
});

/** What is stored. Values of variables and sign-ins are secrets and live elsewhere. */
export const mcpStoredServerSchema = serverBase.extend({
  accounts: z.array(accountBase.extend({ signedIn: z.boolean() })).max(16),
});
export type McpStoredServer = z.infer<typeof mcpStoredServerSchema>;

export const mcpServerSchema = serverBase.extend({
  state: mcpStateSchema,
  /** Why it failed: a stable code, and what the server itself said. */
  error: z.strictObject({ code: z.string().max(64), detail: z.string().max(400) }).nullable(),
  accounts: z.array(accountBase.extend({ state: mcpStateSchema })).max(16),
});
export type McpServer = z.infer<typeof mcpServerSchema>;
export type McpAccount = McpServer['accounts'][number];

const done = z.strictObject({});
const byId = z.strictObject({ id });
const signInResult = z.strictObject({
  id,
  /** Page to open in the user's browser; `null` when nothing has to be opened. */
  url: z.url().max(8192).nullable(),
});

/** The user's own MCP servers and the ready-made integrations: methods, events and settings on the app channel. */
export const MCP_METHODS = {
  /** Everything added, integrations included. The first call also checks what is switched on. */
  'mcp.list': appMethod(done, z.strictObject({ servers: z.array(mcpServerSchema) })),
  'mcp.add': appMethod(
    z.strictObject({
      name,
      address,
      runsIn: mcpRunsInSchema.default('windows'),
      variables: z
        .array(z.strictObject({ name: variableName, value: variableValue }))
        .max(MCP_MAX_VARIABLES)
        .default([]),
    }),
    byId,
  ),
  'mcp.edit': appMethod(
    z.strictObject({
      id,
      name: name.optional(),
      address: address.optional(),
      runsIn: mcpRunsInSchema.optional(),
      transport: mcpTransportChoiceSchema.optional(),
      folder: z.string().trim().max(1024).optional(),
      approval: mcpApprovalSchema.optional(),
      toolsOff: z.array(z.string().max(256)).max(512).optional(),
    }),
    done,
  ),
  /** Adds a variable or header, renames it (`from`), or replaces its value. Values are never sent back. */
  'mcp.setVariable': appMethod(
    z.strictObject({
      id,
      from: variableName.optional(),
      name: variableName,
      value: variableValue.optional(),
    }),
    done,
  ),
  'mcp.removeVariable': appMethod(z.strictObject({ id, name: variableName }), done),
  /** Starts it again; the outcome arrives with `mcp.changed`. */
  'mcp.connect': appMethod(byId, done),
  'mcp.remove': appMethod(byId, done),
  'mcp.signIn': appMethod(z.strictObject({ id, account: id.optional() }), signInResult),
  /** Signs out, or gives up on a sign-in that is still open. */
  'mcp.signOut': appMethod(z.strictObject({ id, account: id.optional() }), done),
  /** Servers that other tools on this computer have. Only the names of their variables. */
  'mcp.found': appMethod(
    done,
    z.strictObject({
      groups: z.array(
        z.strictObject({
          from: z.string().max(64),
          servers: z.array(z.strictObject({ name, address, variables: z.array(z.string()) })),
        }),
      ),
    }),
  ),
  /** Copies servers from another tool, with their values. */
  'mcp.import': appMethod(
    z.strictObject({
      servers: z.array(z.strictObject({ from: z.string().max(64), name })).max(MCP_MAX_SERVERS),
    }),
    done,
  ),
  /** Connects an integration, or adds another account to it. */
  'integrations.connect': appMethod(
    z.strictObject({
      vendor: mcpVendorSchema,
      /** A company's own server, such as `gitlab.example.com`. */
      host: z
        .string()
        .max(253)
        .regex(/^[a-z0-9.-]+(?::\d{1,5})?$/i)
        .optional(),
      /** The login the service's command line tool has. */
      cli: z.string().max(200).optional(),
    }),
    signInResult,
  ),
  /** Logins the GitHub CLI has on this computer; `installed` is false when there is no CLI. */
  'integrations.cli': appMethod(
    done,
    z.strictObject({ installed: z.boolean(), logins: z.array(z.string().max(200)) }),
  ),
  'integrations.setMain': appMethod(z.strictObject({ id, account: id }), done),
  'integrations.removeAccount': appMethod(z.strictObject({ id, account: id }), done),
} as const satisfies AppMethodMap;

export const MCP_EVENTS = {
  /** Something about a server changed; ask for the list again. */
  'mcp.changed': z.strictObject({}),
} as const satisfies AppEventMap;

const switches = z.record(id, z.boolean());

/** Which servers are used, by id. One without an entry is on. Projects can differ. */
export const mcpSettingsSchema = z.strictObject({ enabled: switches, projectEnabled: switches });

export const MCP_SETTINGS = {
  mcp: appSetting(mcpSettingsSchema, { enabled: {}, projectEnabled: {} }, ['projectEnabled']),
} as const satisfies AppSettingMap;
