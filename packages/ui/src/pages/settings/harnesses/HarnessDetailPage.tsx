/**
 * Settings → Harnesses → Install harnesses → <Harness>: details, docs link, normalized capabilities,
 * and install / setup / sign-in actions for a harness clicked from BrowseHarnesses.
 */
import type { JSX } from '@solidjs/web';
import {
  BUILTIN_HARNESS_MANIFESTS,
  type HarnessSummary,
  harnessSupportsMcpTools,
} from '@usagii/shared';
import { For, Match, Show, Switch as Switcher } from 'solid-js';
import { getHarnessCliCommands } from '../../../lib/harness-icon-catalog';
import type { HarnessInstalls } from '../../../lib/harness-installs';
import { Badge, Button, usePrimitiveTranslate } from '../../../primitives';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { ChevronRight, Globe, Info, ShieldCheck, SquareTerminal } from '../../../primitives/icon';
import type { HarnessRow } from '../HarnessesPage';
import { SETUP_GUIDES } from '../HarnessSetupGuide';
import { WSL_GUIDES } from '../HarnessWslGuide';
import { InstallStatus } from '../shared/InstallStatus';
import { rowIcon } from '../shared/SettingsRows';
import { formatWebsiteHost, HARNESS_DATA_NOTES, HarnessWebsiteLink } from './HarnessFacts';

const ON_WINDOWS = '';

export function HarnessDetailPage(props: {
  readonly row: HarnessRow;
  readonly summary?: HarnessSummary;
  readonly distro: string;
  readonly installs: HarnessInstalls;
  readonly onInstall: (id: string) => void;
  /** Set when it is installed but was taken off the Harnesses page. */
  readonly onAdd?: () => void;
  readonly onGuide: (row: HarnessRow, distro: string) => void;
  readonly onRunCommand?: (command: string, distro?: string) => void;
  readonly openLink?: (url: string) => void | Promise<boolean | void>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const manifest = () =>
    BUILTIN_HARNESS_MANIFESTS.find((entry) => entry.harnessId === props.row.id);
  const install = () => props.installs.of(props.row.id);
  const own = () => Boolean(install()?.installed);
  const installed = () => props.row.installed || own();
  const guided = () => WSL_GUIDES.has(props.row.id) || props.row.id in SETUP_GUIDES;
  const signIn = () =>
    props.row.installed && props.row.statusKind === 'sign_in' && !props.row.usesKeys
      ? getHarnessCliCommands(props.row.id, own()).connect
      : undefined;
  const website = () => props.row.website ?? manifest()?.vendorDocsUrl;
  const commandText = () =>
    [props.row.command, props.row.args].filter((part) => part.trim().length > 0).join(' ');

  const capabilityChips = (): readonly string[] => {
    const m = manifest();
    const s = props.summary;
    const chips: string[] = [];
    const mcp = s?.mcpTools ?? (m ? harnessSupportsMcpTools(m) : true);
    if (mcp) chips.push('MCP');
    const approvals = s?.nativeApprovals ?? m?.capabilities.nativeApprovals ?? true;
    chips.push(approvals ? t('harnessesPage.can.approvals') : t('harnessesPage.can.fullAccess'));
    if (s?.enforceableReadOnly ?? m?.capabilities.enforceableReadOnly) {
      chips.push(t('harnessesPage.can.readOnly'));
    }
    if (
      s?.supportsModel ??
      (m?.cliArgs?.model !== undefined || m?.sessionConfig?.model !== undefined)
    ) {
      chips.push(t('harnessesPage.can.modelPicker'));
    }
    if (
      s?.supportsEffort ??
      (m?.cliArgs?.effort !== undefined || m?.sessionConfig?.effort !== undefined)
    ) {
      chips.push(t('harnessesPage.can.effort'));
    }
    if (props.row.wslOnly) chips.push(t('harnessesPage.can.wslOnly'));
    return chips;
  };

  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-label={props.row.name}>
        <PropertyGroup label={props.row.name}>
          <PropertyRow
            label={props.row.name}
            description={
              install() && (install()?.job || install()?.error) ? (
                <InstallStatus install={install()!} name={props.row.name} />
              ) : (
                formatWebsiteHost(website()) || commandText()
              )
            }
          >
            <Switcher>
              <Match when={installed() && props.onAdd}>
                {(add) => (
                  <Button variant="secondary" onClick={() => add()()}>
                    {t('harnessesPage.offList.add')}
                  </Button>
                )}
              </Match>
              <Match when={guided() && !signIn()}>
                <Button
                  variant="secondary"
                  trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => props.onGuide(props.row, props.distro || ON_WINDOWS)}
                >
                  {t('harnessesPage.setUp')}
                </Button>
              </Match>
              <Match when={install()?.job}>
                <Button variant="ghost" onClick={() => props.installs.cancel(props.row.id)}>
                  {t('harnessesPage.install.cancel')}
                </Button>
              </Match>
              <Match when={props.onRunCommand && signIn()}>
                {(command) => (
                  <Button
                    variant="secondary"
                    onClick={() => props.onRunCommand?.(command(), props.distro || undefined)}
                  >
                    {t('harnessesPage.signIn')}
                  </Button>
                )}
              </Match>
              <Match when={!installed() && install()}>
                <Button variant="primary" onClick={() => props.onInstall(props.row.id)}>
                  {t(
                    install()?.error
                      ? 'harnessesPage.install.again'
                      : 'harnessesPage.install.button',
                  )}
                </Button>
              </Match>
            </Switcher>
          </PropertyRow>

          <Show when={HARNESS_DATA_NOTES[props.row.id]}>
            {(note) => (
              <PropertyRow
                label={t('harnessesPage.facts.data')}
                description={t(note())}
                leading={rowIcon(Info)}
              >
                {null}
              </PropertyRow>
            )}
          </Show>

          <Show when={website()}>
            {(url) => (
              <PropertyRow
                label={t('harnessesPage.facts.website')}
                description={url()}
                leading={rowIcon(Globe)}
              >
                <HarnessWebsiteLink name={props.row.name} url={url()} openLink={props.openLink} />
              </PropertyRow>
            )}
          </Show>

          <Show when={commandText()}>
            {(cmd) => (
              <PropertyRow
                label={t('harnessesPage.facts.command')}
                leading={rowIcon(SquareTerminal)}
              >
                <code>{cmd()}</code>
              </PropertyRow>
            )}
          </Show>

          <PropertyRow label={t('mcp.tools.title')} leading={rowIcon(ShieldCheck)}>
            <div class="flex flex-wrap justify-end gap-1.5">
              <For each={capabilityChips()} keyed={false}>
                {(chip) => <Badge>{chip()}</Badge>}
              </For>
            </div>
          </PropertyRow>
        </PropertyGroup>
      </section>
    </div>
  );
}
