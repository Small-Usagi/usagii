/** Update log of the Updates & Backup mock: one fold-out row per version, newest first. Sample notes only. */
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import { PropertyGroup } from '../../primitives/form';
import { ChevronDown } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';

interface Release {
  readonly version: string;
  readonly date: string;
  readonly added?: readonly string[];
  readonly improved?: readonly string[];
  readonly fixed?: readonly string[];
}

const RELEASES: readonly Release[] = [
  {
    version: '0.2.0',
    date: '22 December 2026',
    added: [
      'Notifications when an agent is done or needs you.',
      'Connect GitHub, Linear and other services with one sign-in.',
      'Automatic backups you can go back to.',
    ],
    improved: ['Settings are easier to find, with tabs on every page.'],
    fixed: ['Deleting a chat now closes its browser tab too.'],
  },
  {
    version: '0.1.0',
    date: '4 December 2026',
    added: ['Agents can use the browser pane, and you can take over at any time.'],
    improved: ['Long chats open faster.'],
    fixed: ['The dev server button shows up again after a restart.'],
  },
  {
    version: '0.0.9',
    date: '20 November 2026',
    added: ['Run shell commands with /sh.'],
    fixed: ['Copying from the terminal keeps its line breaks.'],
  },
  {
    version: '0.0.8',
    date: '6 November 2026',
    improved: ['Themes switch without a flash.'],
  },
  {
    version: '0.0.7',
    date: '23 October 2026',
    fixed: ['Closing a split pane no longer moves the chat.'],
  },
];
/** How many versions show before "Show older versions". */
const RECENT = 3;

const KINDS = [
  ['added', 'New'],
  ['improved', 'Better'],
  ['fixed', 'Fixed'],
] as const;

export function UpdateLog(props: {
  readonly installed: string;
  /** Found by the update check; hidden until then. */
  readonly newer: string | null;
}) {
  const [older, setOlder] = createSignal(false);
  const versions = () => {
    const known = RELEASES.slice(
      RELEASES.findIndex((entry) => entry.version === (props.newer ?? props.installed)),
    );
    return older() ? known : known.slice(0, RECENT);
  };
  return (
    <PropertyGroup label="Update log">
      <For each={versions()}>
        {(entry) => (
          <ReleaseRow
            release={entry}
            status={
              entry.version === props.newer
                ? 'Not installed yet'
                : entry.version === props.installed
                  ? 'Your version'
                  : undefined
            }
          />
        )}
      </For>
      <Show when={!older()}>
        <div class="ura-set-log ura-set-log-more">
          <Button variant="ghost" onClick={() => setOlder(true)}>
            Show older versions
          </Button>
        </div>
      </Show>
    </PropertyGroup>
  );
}

function ReleaseRow(props: { readonly release: Release; readonly status: string | undefined }) {
  // The update you are deciding about is the one worth reading, so it starts open.
  const [open, setOpen] = createSignal(props.status === 'Not installed yet');
  const id = createUniqueId();
  return (
    <div class="ura-set-log">
      <button
        type="button"
        class="ura-set-log-head"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        onClick={() => setOpen(!open())}
      >
        <span class="ura-set-log-version">{props.release.version}</span>
        <span class="ura-set-log-date">{props.release.date}</span>
        <Show when={props.status}>
          <span class="ura-set-log-status">{props.status}</span>
        </Show>
        <ChevronDown class="stroke-icon w-4 h-4 ura-set-log-chevron" aria-hidden="true" />
      </button>
      <div id={id}>
        <Collapse open={open()} fade>
          <div class="ura-set-log-notes">
            <For each={KINDS}>
              {([kind, label]) => (
                <Show when={props.release[kind]}>
                  {(notes) => (
                    <div class="ura-set-log-kind">
                      <h4>{label}</h4>
                      <ul>
                        <For each={notes()}>{(note) => <li>{note}</li>}</For>
                      </ul>
                    </div>
                  )}
                </Show>
              )}
            </For>
          </div>
        </Collapse>
      </div>
    </div>
  );
}
