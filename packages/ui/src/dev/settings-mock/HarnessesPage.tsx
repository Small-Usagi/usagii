/**
 * Harnesses redesign mock: today's draggable list for the active ones, a second section for installed ones that are
 * switched off, and a sub-page for everything that is not installed. Seed with `&view=install|custom`.
 */
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  Show,
  Switch as Switcher,
  untrack,
} from 'solid-js';
import { Button, Switch } from '../../components/primitives';
import { HarnessLogo } from '../../lib/HarnessLogo';
import { HoldToConfirmButton } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  GripVertical,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
  Trash2,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { useIndexSubpage } from '../../primitives/tabs';
import type { HarnessMockApi, MockHarnessRow } from './harness-mock';
import { createListDrag } from './list-drag';
import { MOCK_PARAMS } from './mock-state';
import { FieldRow, nameError, SearchField } from './ProviderForms';
import { ProviderTile } from './ProvidersPage';
import { rowIcon, SignedIn } from './row-icon';

type View = 'list' | 'install' | 'custom';

const TITLES = {
  install: {
    title: 'Install a harness',
    description: 'Each one opens its installer in the terminal.',
  },
  custom: {
    title: 'Custom harness',
    description: 'Any program on this computer that speaks the Agent Client Protocol (ACP).',
  },
} as const;

export function HarnessesPage(props: {
  readonly api: HarnessMockApi;
  readonly onOpenProvider: (id: string) => void;
}) {
  const seed = MOCK_PARAMS.get('view');
  const [view, setView] = createSignal<View>(
    seed === 'install' || seed === 'custom' ? seed : 'list',
  );
  const announce = useIndexSubpage();
  createEffect(view, (current) => {
    announce(current === 'list' ? null : { ...TITLES[current], onBack: () => setView('list') });
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });
  onCleanup(() => announce(null));
  return (
    <Switcher>
      <Match when={view() === 'list'}>
        <HarnessList {...props} onView={setView} />
      </Match>
      <Match when={view() === 'install'}>
        <InstallPage api={props.api} />
      </Match>
      <Match when={view() === 'custom'}>
        <CustomForm
          onAdd={(name, command, args) => {
            props.api.addCustom(name, command, args);
            setView('list');
          }}
        />
      </Match>
    </Switcher>
  );
}

function HarnessList(props: {
  readonly api: HarnessMockApi;
  readonly onOpenProvider: (id: string) => void;
  readonly onView: (view: View) => void;
}) {
  const rows = createMemo(() => props.api.rows());
  const byId = createMemo(() => new Map(rows().map((row) => [row.id, row])));
  const active = createMemo(() =>
    rows()
      .filter((row) => row.installed && row.on)
      .map((row) => row.id),
  );
  const inactive = createMemo(() =>
    rows()
      .filter((row) => row.installed && !row.on)
      .map((row) => row.id),
  );
  const missing = () => rows().filter((row) => !row.installed).length;
  const drag = createListDrag(active, props.api.move);

  const item = (id: string, draggable: boolean) => (
    <HarnessItem
      api={props.api}
      row={byId().get(id) as MockHarnessRow}
      draggable={draggable}
      dragging={drag.dragging() === id}
      onDrag={() => drag.start(id)}
      onStep={(step) => drag.step(id, step)}
      onOpenProvider={props.onOpenProvider}
    />
  );

  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-labelledby="ura-set-h-harness-active">
        <div class="ura-set-section-head">
          <h3 id="ura-set-h-harness-active" class="ura-set-section-title">
            Active
          </h3>
          <p class="ura-set-section-note">
            Shown in the model picker in this order. Drag to change it.
          </p>
        </div>
        <Show
          when={active().length > 0}
          fallback={
            <p class="ura-set-gallery-note">
              None. Switch one on below, or install one, to start working with agents.
            </p>
          }
        >
          <ol
            ref={drag.ref}
            class="ura-harness-list ura-set-harness-list"
            aria-label="Active harnesses"
          >
            <For each={active()}>{(id) => item(id, true)}</For>
          </ol>
        </Show>
      </section>

      <Show when={inactive().length > 0}>
        <section class="ura-set-section" aria-labelledby="ura-set-h-harness-inactive">
          <div class="ura-set-section-head">
            <h3 id="ura-set-h-harness-inactive" class="ura-set-section-title">
              Inactive
            </h3>
            <p class="ura-set-section-note">Installed, but hidden from the model picker.</p>
          </div>
          <ul class="ura-harness-list ura-set-harness-list" aria-label="Inactive harnesses">
            <For each={inactive()}>{(id) => item(id, false)}</For>
          </ul>
        </section>
      </Show>

      <section class="ura-set-section" aria-labelledby="ura-set-h-harness-more">
        <h3 id="ura-set-h-harness-more" class="ura-set-section-title">
          Add more
        </h3>
        <PropertyGroup label="Add more">
          <PropertyRow
            label="Not installed"
            description={`${missing()} more harnesses you can install.`}
            settingId="harnesses.install"
            leading={rowIcon(Download)}
          >
            <Button
              variant="secondary"
              ariaLabel="Browse harnesses to install"
              trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => props.onView('install')}
            >
              Browse
            </Button>
          </PropertyRow>
          <PropertyRow
            label="Custom harness"
            description="Your own program, if it speaks the Agent Client Protocol."
            settingId="harnesses.custom"
            leading={rowIcon(SquareTerminal)}
          >
            <Button
              variant="secondary"
              ariaLabel="Set up a custom harness"
              trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => props.onView('custom')}
            >
              Set up
            </Button>
          </PropertyRow>
        </PropertyGroup>
      </section>
    </div>
  );
}

function HarnessItem(props: {
  readonly api: HarnessMockApi;
  readonly row: MockHarnessRow;
  readonly draggable: boolean;
  readonly dragging: boolean;
  readonly onDrag: () => void;
  readonly onStep: (step: -1 | 1) => void;
  readonly onOpenProvider: (id: string) => void;
}) {
  const row = () => props.row;
  const [open, setOpen] = createSignal(false);
  const panelId = createUniqueId();
  // With API keys it works without an account.
  const signedOut = () =>
    !row().usesKeys && (row().state === 'signed_out' || row().state === 'signing_in');
  const providers = () => props.api.providersOf(row().id);
  return (
    <li
      class="ura-harness-item"
      data-flip-item={props.draggable ? '' : undefined}
      data-dragging={props.dragging ? 'true' : undefined}
    >
      <div class="ura-harness-card">
        <div class="ura-harness-row-head">
          <Show when={props.draggable}>
            <button
              type="button"
              class="ura-harness-drag-handle"
              aria-label={`Move ${row().name}. Use the up and down arrow keys.`}
              data-tooltip="Drag to reorder"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                props.onDrag();
              }}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                props.onStep(event.key === 'ArrowUp' ? -1 : 1);
              }}
            >
              <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
            </button>
          </Show>
          <span class="ura-set-row-icon">
            <HarnessLogo harnessId={row().id} compact />
          </span>
          <div class="ura-set-harness-copy">
            <button
              type="button"
              class="ura-set-harness-name"
              aria-expanded={open() ? 'true' : 'false'}
              aria-controls={panelId}
              onClick={() => setOpen(!open())}
            >
              {row().name}
              <ChevronDown
                class="ura-harness-chevron stroke-icon w-3 h-3"
                data-open={open() ? 'true' : undefined}
                aria-hidden="true"
              />
            </button>
            <span class="ura-set-harness-note">
              <span role="status">
                <Switcher fallback={<SignedIn />}>
                  <Match when={row().custom}>Custom</Match>
                  <Match when={row().usesKeys}>No sign-in needed</Match>
                  <Match when={row().state === 'signing_in'}>Finish in the terminal.</Match>
                  <Match when={signedOut()}>
                    <span class="ura-set-error-text">Signed out</span>
                  </Match>
                </Switcher>
              </span>
            </span>
          </div>
          <div class="ura-harness-row-controls">
            <Show when={signedOut()}>
              <Button
                variant="ghost"
                ariaLabel={`Sign in to ${row().name}`}
                loading={row().state === 'signing_in'}
                loadingLabel="Signing in"
                onClick={() => props.api.signIn(row().id)}
              >
                Sign in
              </Button>
            </Show>
            <Switch
              ariaLabel={`Show ${row().name} in the model picker`}
              checked={row().on}
              onChange={(on) =>
                props.api.edit(row().id, (entry) => {
                  entry.on = on;
                })
              }
            />
          </div>
        </div>
        <Collapse id={panelId} open={open()} lazy class="ura-divider-t">
          <div class="ura-set-harness-detail" data-indent={props.draggable ? 'wide' : undefined}>
            <dl class="ura-set-harness-facts">
              <Show when={!row().custom}>
                <dt>Providers</dt>
                <dd class="ura-set-harness-providers">
                  <For
                    each={providers()}
                    keyed={(provider) => provider.id}
                    fallback="None. Pick this harness on a provider's page to use it there."
                  >
                    {(provider) => (
                      <button
                        type="button"
                        class="ura-set-text-link"
                        onClick={() => props.onOpenProvider(provider().id)}
                      >
                        <ProviderTile provider={provider()} />
                        {provider().name}
                      </button>
                    )}
                  </For>
                </dd>
              </Show>
              <dt>Command</dt>
              <dd>
                <code>{[row().command, row().args].filter(Boolean).join(' ')}</code>
              </dd>
              <Show when={row().version}>
                <dt>Version</dt>
                <dd class="ura-set-key-line" role="status">
                  {row().version}
                  <button
                    type="button"
                    class="ura-set-key-test"
                    aria-label={`Check ${row().name} again`}
                    data-tooltip="Check again"
                    data-icon-only=""
                    data-busy={row().checking ? 'true' : undefined}
                    disabled={row().checking}
                    onClick={() => props.api.recheck(row().id)}
                  >
                    <RefreshCw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </dd>
              </Show>
              <Show when={row().website}>
                {(url) => (
                  <>
                    <dt>Website</dt>
                    <dd>
                      <a
                        class="ura-set-text-link"
                        href={url()}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${row().name} website`}
                      >
                        {new URL(url()).host.replace(/^www\./, '')}
                        <ExternalLink class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    </dd>
                  </>
                )}
              </Show>
              <Show when={!row().custom && !row().usesKeys && row().state === 'signed_in'}>
                <dt>Account</dt>
                <dd class="ura-set-key-line">
                  <button
                    type="button"
                    class="ura-set-key-test"
                    data-flush=""
                    aria-label={`Sign out of ${row().name}`}
                    onClick={() => props.api.signOut(row().id)}
                  >
                    Sign out
                  </button>
                </dd>
              </Show>
            </dl>
            <Show when={row().custom}>
              <div class="ura-set-row-actions">
                <HoldToConfirmButton
                  variant="destructive"
                  label="Hold to remove"
                  holdingLabel="Keep holding"
                  confirmedLabel="Removed"
                  icon={<Trash2 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                  onConfirm={() => props.api.remove(row().id)}
                />
              </div>
            </Show>
          </div>
        </Collapse>
      </div>
    </li>
  );
}

function Website(props: { readonly name: string; readonly url: string }) {
  return (
    <a
      class="ura-set-website"
      data-tooltip="Website"
      href={props.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`${props.name} website`}
    >
      <ExternalLink class="stroke-icon w-4 h-4" aria-hidden="true" />
    </a>
  );
}

function InstallPage(props: { readonly api: HarnessMockApi }) {
  const [query, setQuery] = createSignal('');
  // Fixed while the page is open, so a finished install turns into "Installed" instead of vanishing.
  const listed = untrack(
    () => new Set(props.api.rows().flatMap((row) => (row.installed ? [] : [row.id]))),
  );
  const hits = createMemo(() => {
    const text = query().trim().toLowerCase();
    return props.api
      .rows()
      .filter((row) => listed.has(row.id) && row.name.toLowerCase().includes(text))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  return (
    <div class="ura-set-gallery ura-set-sections-single">
      <div class="ura-set-toolbar">
        <p class="ura-set-gallery-note">
          {listed.size} available. Once installed, they show up under Active.
        </p>
        <SearchField label="Search harnesses" value={query()} onInput={setQuery} />
      </div>
      <Show
        when={hits().length > 0}
        fallback={<p class="ura-set-kb-empty">No harness is called that.</p>}
      >
        <div class="ura-set-form ura-set-install-list">
          <PropertyGroup label="Not installed">
            <For each={hits()} keyed={(row) => row.id}>
              {(row) => (
                <PropertyRow
                  label={row().name}
                  settingId={`harnesses.install.${row().id}`}
                  leading={
                    <span class="ura-set-row-icon">
                      <HarnessLogo harnessId={row().id} compact />
                    </span>
                  }
                >
                  <Show when={row().website}>
                    {(url) => <Website name={row().name} url={url()} />}
                  </Show>
                  <Button
                    variant="ghost"
                    ariaLabel={`Install ${row().name}`}
                    loading={row().state === 'installing'}
                    loadingLabel="Installing"
                    disabled={row().installed}
                    onClick={() => props.api.install(row().id)}
                  >
                    {row().installed ? 'Installed' : 'Install'}
                  </Button>
                </PropertyRow>
              )}
            </For>
          </PropertyGroup>
        </div>
      </Show>
    </div>
  );
}

function CustomForm(props: {
  readonly onAdd: (name: string, command: string, args: string) => void;
}) {
  const [name, setName] = createSignal('');
  const [command, setCommand] = createSignal('');
  const [args, setArgs] = createSignal('');
  const [tried, setTried] = createSignal(false);
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label="Custom harness">
        <FieldRow
          label="Name"
          description="What you'll see in the model picker."
          settingId="harnesses.custom.name"
          glyph={Pencil}
          value=""
          placeholder="My agent"
          error={tried() ? nameError(name()) : undefined}
          onSave={() => {}}
          onDraft={setName}
        />
        <FieldRow
          label="Command"
          description="The program to start."
          settingId="harnesses.custom.command"
          glyph={Terminal}
          monospace
          value=""
          placeholder="my-agent.exe"
          error={tried() && command() === '' ? 'Enter the program to start.' : undefined}
          onSave={() => {}}
          onDraft={setCommand}
        />
        <FieldRow
          label="Arguments"
          description="What it needs to start in ACP mode, if anything."
          settingId="harnesses.custom.args"
          glyph={SlidersHorizontal}
          monospace
          value=""
          placeholder="--acp"
          onSave={() => {}}
          onDraft={setArgs}
        />
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (nameError(name()) || command() === '') return;
            props.onAdd(name(), command(), args());
          }}
        >
          Add harness
        </Button>
      </footer>
    </div>
  );
}
