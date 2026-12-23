/**
 * State for the MCP servers mock. Addresses in the catalogue are the vendors' real ones; connecting, signing in and the
 * tool lists are faked with timers. An address containing "bad" fails. Starts empty; `&servers=sample` fills it.
 */
import { createStore, onCleanup } from 'solid-js';
import {
  AtlassianMark,
  CloudflareMark,
  FigmaMark,
  GithubMark,
  GitlabMark,
  LinearMark,
  NotionMark,
  PosthogMark,
  SentryMark,
  SlackMark,
  StripeMark,
  SupabaseMark,
  VercelMark,
} from '../../pages/settings/mcp/brand-marks';
import { CursorPointer, SquareTerminal, Workflow } from '../../primitives/icon';
import { MOCK_PARAMS } from './mock-state';
import type { EnvVariable } from './ProjectRepo';
import type { RowGlyph } from './row-icon';

export type McpState = 'ready' | 'connecting' | 'signed_out' | 'signing_in' | 'error';
export type McpTransport = 'auto' | 'http' | 'sse';
/** `read`: tools that make changes are kept from agents. */
export type McpApproval = 'inherit' | 'allow' | 'ask' | 'read';

export interface McpTool {
  name: string;
  description: string;
  /** The server says this one can change something. */
  changes: boolean;
  on: boolean;
}

/** One login of an integration. */
export interface MockAccount {
  id: string;
  /** Empty until its first sign-in is done. */
  login: string;
  /** `cli`: borrowed from the service's own command line tool, which keeps the sign-in. */
  source: 'browser' | 'cli';
  /** The company's own server, when it isn't the public service. */
  host: string | null;
  state: 'ready' | 'signing_in' | 'signed_out';
}

export interface MockServer {
  id: string;
  name: string;
  /** Its catalogue entry, for the icon and the tool list. */
  vendor: string | null;
  on: boolean;
  /** A command line, or a web address. */
  address: string;
  runsIn: 'windows' | 'wsl';
  transport: McpTransport;
  folder: string;
  /** Environment variables for a command, headers for an address. */
  variables: EnvVariable[];
  signIn: boolean;
  /** Integrations only. */
  accounts: MockAccount[];
  /** The account chats use unless their project picks another. */
  mainId: string | null;
  /** The main account's login; stays once known. */
  account: string | null;
  state: McpState;
  approval: McpApproval;
  tools: McpTool[];
}

export interface CatalogueServer {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly address: string;
  readonly website: string;
  readonly signIn: boolean;
  /** Who the faked sign-in turns out to be. */
  readonly account: string | null;
  readonly glyph: RowGlyph;
}

/** The Integrations page's list. Addresses are the vendors' own and answered in December 2026. */
export const INTEGRATIONS: readonly CatalogueServer[] = [
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    description: 'Your sites, workers and their settings.',
    address: 'https://mcp.cloudflare.com/mcp',
    website: 'https://www.cloudflare.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: CloudflareMark,
  },
  {
    id: 'figma',
    name: 'Figma',
    description: 'Read designs and turn them into code.',
    address: 'https://mcp.figma.com/mcp',
    website: 'https://www.figma.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: FigmaMark,
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Issues, pull requests and code.',
    address: 'https://api.githubcopilot.com/mcp/',
    website: 'https://github.com',
    account: 'usagi-dev',
    signIn: true,
    glyph: GithubMark,
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    description: 'Issues, merge requests and pipelines.',
    address: 'https://gitlab.com/api/v4/mcp',
    website: 'https://gitlab.com',
    account: 'usagi-dev',
    signIn: true,
    glyph: GitlabMark,
  },
  {
    id: 'atlassian',
    name: 'Jira and Confluence',
    description: 'Tickets and pages from Atlassian.',
    address: 'https://mcp.atlassian.com/v1/mcp',
    website: 'https://www.atlassian.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: AtlassianMark,
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Issues, projects and comments.',
    address: 'https://mcp.linear.app/mcp',
    website: 'https://linear.app',
    account: 'usagi@example.com',
    signIn: true,
    glyph: LinearMark,
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Search, read and write pages.',
    address: 'https://mcp.notion.com/mcp',
    website: 'https://www.notion.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: NotionMark,
  },
  {
    id: 'posthog',
    name: 'PostHog',
    description: 'Product analytics and feature flags.',
    address: 'https://mcp.posthog.com/mcp',
    website: 'https://posthog.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: PosthogMark,
  },
  {
    id: 'sentry',
    name: 'Sentry',
    description: 'Look into errors from your apps.',
    address: 'https://mcp.sentry.dev/mcp',
    website: 'https://sentry.io',
    account: 'usagi@example.com',
    signIn: true,
    glyph: SentryMark,
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Search and send messages.',
    address: 'https://mcp.slack.com/mcp',
    website: 'https://slack.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: SlackMark,
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: 'Payments, customers and invoices.',
    address: 'https://mcp.stripe.com',
    website: 'https://stripe.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: StripeMark,
  },
  {
    id: 'supabase',
    name: 'Supabase',
    description: 'Databases, tables and logs.',
    address: 'https://mcp.supabase.com/mcp',
    website: 'https://supabase.com',
    account: 'usagi@example.com',
    signIn: true,
    glyph: SupabaseMark,
  },
  {
    id: 'vercel',
    name: 'Vercel',
    description: 'Deployments, logs and projects.',
    address: 'https://mcp.vercel.com',
    website: 'https://vercel.com',
    account: 'usagi-dev',
    signIn: true,
    glyph: VercelMark,
  },
];

/** Servers it recognises by address, for their icon, name and sign-in. The MCP page never offers them. */
export const CATALOGUE: readonly CatalogueServer[] = [
  ...INTEGRATIONS,
  {
    id: 'playwright',
    name: 'Playwright',
    description: 'Control a separate browser to test websites.',
    address: 'npx @playwright/mcp@latest',
    website: 'https://playwright.dev',
    account: null,
    signIn: false,
    glyph: CursorPointer,
  },
];

export const isWebAddress = (address: string): boolean => /^https?:\/\//i.test(address.trim());

export const serverGlyph = (server: Pick<MockServer, 'vendor' | 'address'>): RowGlyph =>
  CATALOGUE.find((entry) => entry.id === server.vendor)?.glyph ??
  (isWebAddress(server.address) ? Workflow : SquareTerminal);

const tool = (name: string, description: string, changes = false): McpTool => ({
  name,
  description,
  changes,
  on: true,
});

const TOOLS: Readonly<Record<string, () => McpTool[]>> = {
  github: () => [
    tool('search_code', 'Search code in your repositories'),
    tool('get_file_contents', 'Read a file or folder'),
    tool('list_issues', 'List the issues of a repository'),
    tool('issue_read', 'Read an issue and its comments'),
    tool('issue_write', 'Create or change an issue', true),
    tool('add_issue_comment', 'Comment on an issue or pull request', true),
    tool('list_pull_requests', 'List pull requests'),
    tool('pull_request_read', 'Read a pull request, its diff and checks'),
    tool('create_pull_request', 'Open a pull request', true),
    { ...tool('merge_pull_request', 'Merge a pull request', true), on: false },
  ],
  playwright: () => [
    tool('browser_navigate', 'Open a page', true),
    tool('browser_snapshot', 'Read the page as text'),
    tool('browser_click', 'Click something', true),
    tool('browser_type', 'Type into a field', true),
    tool('browser_take_screenshot', 'Take a screenshot'),
  ],
  context7: () => [
    tool('resolve-library-id', 'Find a library by name'),
    tool('query-docs', "Search a library's docs"),
  ],
};
const sampleTools = () => [
  tool('search', 'Search for something'),
  tool('read', 'Read one entry'),
  tool('update', 'Create or change an entry', true),
];

/** What a found or pasted config says about one server. */
export interface FoundServer {
  readonly name: string;
  readonly address: string;
  readonly variables: readonly { name: string; value: string }[];
}

/** Servers other tools already have on this computer. */
export const FOUND: readonly { readonly from: string; readonly servers: readonly FoundServer[] }[] =
  [
    {
      from: 'Claude Code',
      servers: [
        { name: 'linear', address: 'https://mcp.linear.app/mcp', variables: [] },
        {
          name: 'postgres',
          address: 'npx -y @example/postgres-mcp',
          variables: [{ name: 'DATABASE_URL', value: 'postgres://localhost:5432/dev' }],
        },
      ],
    },
    {
      from: 'Codex',
      servers: [{ name: 'playwright', address: 'npx @playwright/mcp@latest', variables: [] }],
    },
  ];

const entries = (value: unknown): [string, unknown][] =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
const quoted = (part: string) => (/\s/.test(part) ? `"${part}"` : part);

/** Reads the JSON most servers print in their docs: `{ "mcpServers": { name: { command, args, env } | { url } } }`. */
export function parseConfig(text: string): FoundServer[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const top = Object.fromEntries(entries(json));
  return entries(top.mcpServers ?? top.servers ?? json).flatMap(([name, raw]) => {
    const server = Object.fromEntries(entries(raw));
    const args = Array.isArray(server.args) ? server.args.map(String) : [];
    const address =
      typeof server.url === 'string'
        ? server.url
        : typeof server.command === 'string'
          ? [server.command, ...args].map(quoted).join(' ')
          : '';
    if (!address) return [];
    return [
      {
        name,
        address,
        variables: entries(server.env ?? server.headers).map(([key, value]) => ({
          name: key,
          value: String(value),
        })),
      },
    ];
  });
}

export interface NewServer {
  readonly name: string;
  readonly address: string;
  readonly vendor?: string;
  readonly signIn?: boolean;
  readonly runsIn?: MockServer['runsIn'];
  readonly variables?: readonly { name: string; value: string }[];
}

const create = (id: string, input: NewServer): MockServer => ({
  id,
  name: input.name,
  vendor: input.vendor ?? null,
  on: true,
  address: input.address,
  runsIn: input.runsIn ?? 'windows',
  transport: 'auto',
  folder: '',
  variables: (input.variables ?? []).map((entry) => ({ id: crypto.randomUUID(), ...entry })),
  signIn: input.signIn ?? false,
  accounts: [],
  mainId: null,
  account: null,
  state: 'connecting',
  approval: 'inherit',
  tools: [],
});

const fromCatalogue = (id: string): NewServer => {
  const entry = CATALOGUE.find((server) => server.id === id) as CatalogueServer;
  return { name: entry.name, address: entry.address, vendor: id, signIn: entry.signIn };
};

function seedServers(): MockServer[] {
  if (MOCK_PARAMS.get('servers') !== 'sample') return [];
  return [
    {
      ...create('my-github', fromCatalogue('github')),
      state: 'ready',
      tools: TOOLS.github?.() ?? [],
    },
    {
      ...create('my-playwright', fromCatalogue('playwright')),
      state: 'ready',
      tools: TOOLS.playwright?.() ?? [],
    },
    { ...create('my-sentry', fromCatalogue('sentry')), state: 'signed_out' },
    {
      ...create('my-notes', { name: 'Team notes', address: 'uvx bad-notes-mcp' }),
      state: 'error',
    },
  ];
}

function seedIntegrations(): MockServer[] {
  if (MOCK_PARAMS.get('integrations') !== 'sample' && !MOCK_PARAMS.has('integration')) return [];
  const connected = (id: string, state: MockAccount['state'] = 'ready'): MockServer => {
    const login = INTEGRATIONS.find((entry) => entry.id === id)?.account ?? '';
    const main: MockAccount = { id: `${id}-main`, login, source: 'browser', host: null, state };
    return {
      ...create(id, fromCatalogue(id)),
      accounts: [main],
      mainId: main.id,
      account: login,
      approval: 'ask',
      state,
      tools: (TOOLS[id] ?? sampleTools)(),
    };
  };
  const github = connected('github');
  github.accounts.push({
    id: 'github-work',
    login: 'usagi-work',
    source: 'browser',
    host: null,
    state: 'ready',
  });
  return [github, connected('linear'), connected('sentry', 'signed_out')];
}

/** A login the GitHub CLI already has on this computer. */
export const CLI_LOGIN = 'usagi-cli';

/** The user's own servers. Lives in the mock root, so the Project and Agents pages can read them. */
export const createMcpMock = () => createServers(seedServers(), false);
/** Integrations are servers too, picked by us and known by their account. */
export const createIntegrationsMock = () => createServers(seedIntegrations(), true);

function createServers(seed: MockServer[], integrations: boolean) {
  const [servers, setServers] = createStore<MockServer[]>(seed);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const edit = (id: string, change: (server: MockServer) => void) =>
    setServers((draft) => {
      const server = draft.find((entry) => entry.id === id);
      if (server) change(server);
    });
  const connect = (id: string) => {
    edit(id, (server) => {
      server.state = 'connecting';
    });
    later(1100, () =>
      edit(id, (server) => {
        if (server.state !== 'connecting') return;
        server.state = server.address.includes('bad') ? 'error' : 'ready';
        // A tool that was switched off stays off.
        if (server.state === 'ready' && server.tools.length === 0)
          server.tools = (TOOLS[server.vendor ?? ''] ?? sampleTools)();
      }),
    );
  };
  /** The integration itself is as well as its main account. */
  const settle = (server: MockServer) => {
    const main = server.accounts.find((account) => account.id === server.mainId);
    if (!main) return;
    server.account = main.login;
    server.state = main.state;
  };
  const editAccount = (id: string, accountId: string, change: (account: MockAccount) => void) =>
    edit(id, (server) => {
      const account = server.accounts.find((entry) => entry.id === accountId);
      if (account) change(account);
      settle(server);
    });
  const signInAccount = (id: string, accountId: string) => {
    editAccount(id, accountId, (account) => {
      account.state = 'signing_in';
    });
    later(1600, () =>
      editAccount(id, accountId, (account) => {
        if (account.state !== 'signing_in') return;
        account.state = 'ready';
        if (account.login !== '') return;
        const all = servers.find((server) => server.id === id)?.accounts ?? [];
        account.login =
          ['usagi-work', 'usagi-oss', 'usagi-test'].find(
            (login) => !all.some((other) => other.login === login),
          ) ?? `usagi-${all.length}`;
      }),
    );
  };
  const removeAccount = (id: string, accountId: string) =>
    edit(id, (server) => {
      const index = server.accounts.findIndex((account) => account.id === accountId);
      if (index >= 0) server.accounts.splice(index, 1);
      if (server.mainId === accountId)
        server.mainId =
          (
            server.accounts.find((account) => account.state === 'ready') ??
            server.accounts.find((account) => account.login !== '')
          )?.id ?? null;
      settle(server);
    });
  const signIn = (id: string) => {
    const mainId = servers.find((server) => server.id === id)?.mainId;
    if (mainId) {
      signInAccount(id, mainId);
      return;
    }
    edit(id, (server) => {
      server.state = 'signing_in';
    });
    later(1600, () => {
      const server = servers.find((entry) => entry.id === id);
      if (server?.state !== 'signing_in') return;
      if (integrations)
        edit(id, (draft) => {
          const login = INTEGRATIONS.find((entry) => entry.id === draft.vendor)?.account ?? '';
          draft.accounts = [
            { id: `${id}-main`, login, source: 'browser', host: null, state: 'ready' },
          ];
          draft.mainId = `${id}-main`;
          draft.account = login;
        });
      connect(id);
    });
  };
  const isTaken = (name: string, exceptId?: string) =>
    servers.some(
      (server) => server.id !== exceptId && server.name.toLowerCase() === name.trim().toLowerCase(),
    );
  /** Everything but an integration whose first sign-in is still open. */
  const connected = () => servers.filter((server) => !integrations || server.account !== null);
  return {
    servers,
    connected,
    isTaken,
    edit,
    connect,
    signIn,
    /** Also gives up on a sign-in that was never finished. */
    signOut: (id: string) =>
      edit(id, (server) => {
        server.state = 'signed_out';
        const main = server.accounts.find((account) => account.id === server.mainId);
        if (main) main.state = 'signed_out';
      }),
    signInAccount,
    removeAccount,
    /** Signs one out, or gives up on a sign-in; one that never finished is gone. */
    signOutAccount: (id: string, account: MockAccount) =>
      account.login === ''
        ? removeAccount(id, account.id)
        : editAccount(id, account.id, (draft) => {
            draft.state = 'signed_out';
          }),
    /** Another login: in the browser, on a company's own server, or the one the CLI already has. */
    addAccount: (id: string, from: { readonly host?: string; readonly cli?: true } = {}) => {
      const accountId = crypto.randomUUID();
      edit(id, (server) => {
        server.accounts.push({
          id: accountId,
          login: from.cli ? CLI_LOGIN : '',
          source: from.cli ? 'cli' : 'browser',
          host: from.host ?? null,
          state: 'ready',
        });
      });
      if (!from.cli) signInAccount(id, accountId);
    },
    setMain: (id: string, accountId: string) =>
      edit(id, (server) => {
        server.mainId = accountId;
        settle(server);
      }),
    /** Adds it and starts connecting, or signing in when it needs that first. Returns its id. */
    add: (typed: NewServer): string => {
      // The real app learns this from the server's own answer.
      const known = CATALOGUE.find((entry) => entry.address === typed.address);
      const input = known ? { ...typed, vendor: known.id, signIn: known.signIn } : typed;
      const id = `server-${crypto.randomUUID().slice(0, 8)}`;
      setServers((draft) => {
        draft.push({ ...create(id, input), approval: integrations ? 'ask' : 'inherit' });
      });
      if (input.signIn) signIn(id);
      else connect(id);
      return id;
    },
    remove: (id: string) =>
      setServers((draft) => {
        const index = draft.findIndex((server) => server.id === id);
        if (index >= 0) draft.splice(index, 1);
      }),
    /** For tool rules: one entry per server, matching every tool it has. */
    toolSources: () =>
      connected().map((server) => ({
        id: `mcp__${server.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}__*`,
        label: `${server.name} (all tools)`,
        glyph: serverGlyph(server),
      })),
  };
}

export type McpMockApi = ReturnType<typeof createMcpMock>;
