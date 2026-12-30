/** What the MCP servers page and the Integrations page share: their list, how a server is doing, and its tools. */
import type { JSX } from '@solidjs/web';
import type {
  AppMethodArgs,
  AppMethodName,
  AppMethodParams,
  AppMethodResult,
  McpApproval,
  McpServer,
  McpTool,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { AppCallError, useAppRpc } from '../../../lib/app-rpc';
import { useAppSetting } from '../../../lib/app-settings';
import { Button, Select, Switch, usePrimitiveTranslate } from '../../../primitives';
import { InlineAlert } from '../../../primitives/controls/InlineAlert';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { ShieldCheck } from '../../../primitives/icon';
import { SettingsError } from '../shared/SettingsError';
import { rowIcon, SearchField } from '../shared/SettingsRows';

type Translate = ReturnType<typeof usePrimitiveTranslate>;

const CALL_ERRORS: Readonly<Record<string, CatalogKey>> = {
  name_taken: 'mcp.error.name_taken',
  invalid_address: 'mcp.error.invalid_address',
  too_many: 'mcp.error.too_many',
  secret_store_unavailable: 'projectPage.env.error.secret_store_unavailable',
  sign_in_failed: 'mcp.error.sign_in_failed',
  cli_missing: 'integrations.error.cli_missing',
  cli_signed_out: 'integrations.error.cli_signed_out',
  already_connected: 'integrations.error.already_connected',
};

export const codeOf = (error: unknown): string =>
  error instanceof AppCallError ? error.code : 'failed';

export const callErrorText = (t: Translate, code: string): string =>
  t(CALL_ERRORS[code] ?? 'settingsShared.saveFailed');

export interface McpServers {
  readonly servers: () => readonly McpServer[];
  /** False until the first list arrived. */
  readonly ready: () => boolean;
  readonly loadFailed: () => boolean;
  readonly reload: () => void;
  /** The last action that was refused, as text; cleared by the next one. */
  readonly error: () => string | undefined;
  readonly isOn: (id: string) => boolean;
  readonly setOn: (id: string, on: boolean) => void;
  /** Runs a method and shows its refusal. Resolves with `null` when it failed. */
  readonly run: <M extends AppMethodName>(
    method: M,
    params: AppMethodParams<M>,
  ) => Promise<AppMethodResult<M> | null>;
  readonly edit: (id: string, patch: Omit<AppMethodArgs<'mcp.edit'>, 'id'>) => void;
  /** Opens the service's page in the user's browser. */
  readonly signIn: (id: string, account?: string) => void;
  readonly openLink: (url: string) => unknown;
}

/** The servers as the engine has them, kept up to date. Call it in a component body. */
export function useMcpServers(openLink: (url: string) => unknown): McpServers {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const setting = useAppSetting('mcp');
  const [servers, setServers] = createSignal<readonly McpServer[]>([]);
  const [ready, setReady] = createSignal(false);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [error, setError] = createSignal<string>();
  let alive = true;
  let seq = 0;
  const reload = (): void => {
    const mine = ++seq;
    void rpc.call('mcp.list', {}).then(
      (list) => {
        if (!alive || mine !== seq) return;
        setServers(list.servers);
        setReady(true);
        setLoadFailed(false);
      },
      () => {
        if (alive && mine === seq) setLoadFailed(true);
      },
    );
  };
  const stops = [rpc.on('mcp.changed', reload), rpc.onReconnect(reload)];
  reload();
  onCleanup(() => {
    alive = false;
    for (const stop of stops) stop();
  });

  const openExternal = (url: string): void => {
    void Promise.resolve(openLink(url)).then(
      (opened) => {
        if (alive && opened === false) setError(callErrorText(t, 'sign_in_failed'));
      },
      () => {
        if (alive) setError(callErrorText(t, 'sign_in_failed'));
      },
    );
  };

  const run: McpServers['run'] = async (method, params) => {
    setError(undefined);
    try {
      return await rpc.call(method, params);
    } catch (cause) {
      if (alive) {
        const base = callErrorText(t, codeOf(cause));
        const detail = cause instanceof AppCallError && cause.detail ? cause.detail.trim() : '';
        setError(detail && !base.includes(detail) ? `${base} (${detail})` : base);
      }
      return null;
    }
  };
  return {
    servers,
    ready,
    loadFailed,
    reload,
    error,
    openLink: openExternal,
    run,
    isOn: (id) => setting.value().enabled[id] ?? true,
    setOn: (id, on) => void setting.save({ enabled: { ...setting.value().enabled, [id]: on } }),
    edit: (id, patch) => {
      // Shown at once; the engine's own list follows with `mcp.changed`.
      setServers((list) =>
        list.map((server) => (server.id === id ? { ...server, ...patch } : server)),
      );
      void run('mcp.edit', { id, ...patch }).then((done) => {
        if (!done) reload();
      });
    },
    signIn: (id, account) => {
      void run('mcp.signIn', { id, ...(account ? { account } : {}) }).then((started) => {
        if (started?.url) openExternal(started.url);
      });
    },
  };
}

const SERVER_ERRORS: Readonly<Record<string, CatalogKey>> = {
  not_found: 'mcp.state.not_found',
  stopped: 'mcp.state.stopped',
  timeout: 'mcp.state.timeout',
  unreachable: 'mcp.state.unreachable',
  cli_signed_out: 'mcp.state.cli_signed_out',
};

/** One line on how it is doing; what needs the user is red. */
export function statusOf(
  t: Translate,
  server: McpServer,
  on: boolean,
): { readonly text: string; readonly bad?: boolean } {
  if (!on) return { text: t('settingsShared.off') };
  switch (server.state) {
    case 'unknown':
    case 'connecting':
      return { text: t('mcp.state.connecting') };
    case 'signing_in':
      return { text: t('mcp.state.signing_in') };
    case 'signed_out':
      return { text: t('mcp.state.signed_out'), bad: true };
    case 'error': {
      const code = server.error?.code ?? '';
      return {
        text: t(SERVER_ERRORS[code] ?? 'mcp.state.failed', { name: server.error?.detail ?? '' }),
        bad: true,
      };
    }
    case 'ready': {
      const login = server.accounts.find((account) => account.id === server.mainId)?.login;
      if (login) return { text: t('mcp.state.signedInAs', { name: login }) };
      const all = server.tools.length;
      const used = all - server.tools.filter((tool) => server.toolsOff.includes(tool.name)).length;
      if (all === 1 && used === 1) return { text: t('mcp.state.tool') };
      return {
        text:
          used === all
            ? t('mcp.state.tools', { count: String(all) })
            : t('mcp.state.someTools', { used: String(used), count: String(all) }),
      };
    }
  }
}

export function Status(props: { readonly api: McpServers; readonly server: McpServer }) {
  const t = usePrimitiveTranslate();
  const status = () => statusOf(t, props.server, props.api.isOn(props.server.id));
  return (
    <span role="status" class={status().bad ? 'ura-set-error-text' : undefined}>
      {status().text}
    </span>
  );
}

/** The one thing that gets it working again. */
export function FixButton(props: {
  readonly api: McpServers;
  readonly server: McpServer;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const fix = createMemo(() => {
    const { id, name, state } = props.server;
    if (!props.api.isOn(id)) return undefined;
    if (state === 'signed_out') {
      return {
        text: t('mcp.signIn.label'),
        label: t('mcp.signIn.to', { name }),
        run: () => props.api.signIn(id),
      };
    }
    if (state === 'signing_in') {
      return {
        text: t('mcp.signIn.cancel'),
        label: t('mcp.signIn.cancelTo', { name }),
        run: () => void props.api.run('mcp.signOut', { id }),
      };
    }
    if (state === 'error') {
      return {
        text: t('settingsShared.retry'),
        label: t('mcp.retry', { name }),
        run: () => void props.api.run('mcp.connect', { id }),
      };
    }
    return undefined;
  });
  return (
    <Show when={fix()}>
      {(current) => (
        <Button variant="ghost" ariaLabel={current().label} onClick={() => current().run()}>
          {current().text}
        </Button>
      )}
    </Show>
  );
}

export function OnSwitch(props: { readonly api: McpServers; readonly server: McpServer }) {
  const t = usePrimitiveTranslate();
  return (
    <Switch
      ariaLabel={t('settingsShared.use', { name: props.server.name })}
      checked={props.api.isOn(props.server.id)}
      onChange={(on) => props.api.setOn(props.server.id, on)}
    />
  );
}

/** What went wrong, above a list or a page. */
export function CallError(props: { readonly api: McpServers }) {
  const [host, setHost] = createSignal<HTMLDivElement>();
  createEffect(
    () => ({ el: host(), msg: props.api.error() }),
    ({ el, msg }) => {
      if (el && msg) el.scrollIntoView?.({ block: 'nearest' });
    },
  );
  return (
    <div ref={setHost}>
      <Show when={props.api.error()}>{(message) => <InlineAlert message={message()} />}</Show>
      <Show when={props.api.loadFailed()}>
        <SettingsError onRetry={() => props.api.reload()} />
      </Show>
    </div>
  );
}

/** What agents may do with a server's tools, and a switch for each of them. */
export function ToolsSection(props: {
  readonly id: string;
  readonly api: McpServers;
  readonly server: McpServer;
  readonly label: string;
  readonly options: readonly { readonly value: McpApproval; readonly label: string }[];
  readonly copy: (approval: McpApproval) => string;
  /** Shown while there are no tools to list. */
  readonly empty: string;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const tools = () => props.server.tools;
  const off = () => props.server.toolsOff;
  const hits = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return tools().filter((tool) =>
      `${tool.name} ${tool.description}`.toLowerCase().includes(needle),
    );
  });
  const anyOn = () => tools().some((tool) => !off().includes(tool.name));
  /** "Read only" wins over the tool's own switch, which comes back afterwards. */
  const blocked = (tool: McpTool) => tool.changes && props.server.approval === 'read';
  const title = (tool: McpTool) => tool.description || tool.name;
  return (
    <section id={props.id} class="ura-set-section" aria-labelledby="ura-set-h-mcp-tools">
      <div class="ura-set-section-head ura-set-role-head">
        <div>
          <h3 id="ura-set-h-mcp-tools" class="ura-set-section-title">
            {t('mcp.tools.title')}
          </h3>
          <p class="ura-set-section-note">
            {tools().length > 0 ? t('mcp.tools.note') : props.empty}
          </p>
        </div>
        <Show when={tools().length > 0}>
          <Button
            variant="ghost"
            onClick={() =>
              props.api.edit(props.server.id, {
                toolsOff: anyOn() ? tools().map((tool) => tool.name) : [],
              })
            }
          >
            {t(anyOn() ? 'mcp.tools.allOff' : 'mcp.tools.allOn')}
          </Button>
        </Show>
      </div>
      <PropertyGroup label={t('mcp.tools.title')}>
        <PropertyRow
          label={props.label}
          description={props.copy(props.server.approval)}
          settingId="mcp.server.approval"
          leading={rowIcon(ShieldCheck)}
        >
          <span class="ura-set-tool-policy">
            <Select
              label={props.label}
              hideLabel
              value={props.server.approval}
              options={[...props.options]}
              onChange={(approval) =>
                props.api.edit(props.server.id, { approval: approval as McpApproval })
              }
            />
          </span>
        </PropertyRow>
      </PropertyGroup>
      <Show when={tools().length > 0}>
        <Show when={tools().length > 8}>
          <SearchField label={t('mcp.tools.search')} value={query()} onInput={setQuery} />
        </Show>
        <Show
          when={hits().length > 0}
          fallback={<p class="ura-set-kb-empty">{t('mcp.tools.none')}</p>}
        >
          <div class="ura-set-mcp-tools">
            <PropertyGroup label={t('mcp.tools.list')}>
              <For each={hits()} keyed={(tool) => tool.name}>
                {(tool) => (
                  <PropertyRow label={title(tool())} description={<code>{tool().name}</code>}>
                    <Show when={tool().changes}>
                      <span class="ura-set-harness-note">{t('mcp.tools.changes')}</span>
                    </Show>
                    <Switch
                      ariaLabel={title(tool())}
                      checked={!off().includes(tool().name) && !blocked(tool())}
                      disabled={blocked(tool())}
                      onChange={(on) => {
                        const { name } = tool();
                        const others = off().filter((entry) => entry !== name);
                        props.api.edit(props.server.id, {
                          toolsOff: on ? others : [...others, name],
                        });
                      }}
                    />
                  </PropertyRow>
                )}
              </For>
            </PropertyGroup>
          </div>
        </Show>
      </Show>
    </section>
  );
}
