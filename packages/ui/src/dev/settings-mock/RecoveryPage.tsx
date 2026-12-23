/**
 * Updates & Backup redesign mock (today's "Recovery & Updates"): app updates, backups you can go back to, and what to
 * reach for when something is wrong. Mock state only; `&update=available|ready|offline` seeds the update row.
 */
import { createStore, For, onCleanup, Show } from 'solid-js';
import { Button, SegmentedControl, Select } from '../../components/primitives';
import { IconButton, NumberStepper } from '../../primitives/controls';
import { ProgressBar } from '../../primitives/display';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Archive,
  Download,
  File,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  Gauge,
  History,
  Layers,
  RefreshCw,
  X,
} from '../../primitives/icon';
import { AnchorTabs } from './AnchorTabs';
import { MOCK_PARAMS } from './mock-state';
import { ResetSection } from './ResetSection';
import { rowIcon } from './row-icon';
import { UpdateLog } from './UpdateLog';

const TABS = [
  { id: 'updates', label: 'Updates' },
  { id: 'log', label: 'Update log' },
  { id: 'backups', label: 'Backups' },
  { id: 'help', label: 'Troubleshooting' },
] as const;
const sectionId = (id: string) => `ura-set-recovery-${id}`;

const NEXT_VERSION = '0.2.0';

type Phase = 'current' | 'checking' | 'offline' | 'available' | 'downloading' | 'ready' | 'waiting';

interface Backup {
  id: string;
  at: number;
  why: string;
  size: string;
}

interface RecoveryState {
  version: string;
  phase: Phase;
  progress: number;
  checked: string;
  /** Agents an update or restore would interrupt. */
  working: number;
  automatic: boolean;
  channel: 'stable' | 'beta';
  every: string;
  keep: number;
  folder: string;
  backups: Backup[];
  making: boolean;
  /** The backup row that asks whether you're sure. */
  asking: { id: string; what: 'restore' | 'delete' } | null;
  restored: boolean;
  report: 'idle' | 'busy' | 'done';
  speed: 'idle' | 'busy' | 'done';
}

const DAY = 86_400_000;
const seedPhase = (): Phase => {
  const seed = MOCK_PARAMS.get('update');
  return seed === 'available' || seed === 'ready' || seed === 'offline' ? seed : 'current';
};

/** Lives in the mock root, so a download goes on while another section is open. */
export function createRecoveryMock() {
  const [state, setState] = createStore<RecoveryState>({
    version: '0.1.0',
    phase: seedPhase(),
    progress: 0,
    checked: '2 hours ago',
    working: 2,
    automatic: false,
    channel: 'stable',
    every: 'daily',
    keep: 7,
    folder: 'C:\\Users\\you\\Documents\\Usagii backups',
    backups: [
      { id: 'a', at: Date.now() - 3 * 3_600_000, why: 'Automatic', size: '48 MB' },
      { id: 'b', at: Date.now() - DAY, why: 'Automatic', size: '47 MB' },
      { id: 'c', at: Date.now() - 4 * DAY, why: 'Made by you', size: '41 MB' },
    ],
    making: false,
    asking: null,
    restored: false,
    report: 'idle',
    speed: 'idle',
  });
  const timers = new Set<number>();
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const later = (ms: number, run: () => void) => {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const edit = (change: (draft: RecoveryState) => void) =>
    setState((draft) => {
      change(draft);
    });
  const add = (why: string) =>
    edit((draft) => {
      draft.backups.unshift({ id: crypto.randomUUID(), at: Date.now(), why, size: '48 MB' });
    });
  const step = () =>
    later(140, () => {
      if (state.phase !== 'downloading') return;
      edit((draft) => {
        draft.progress = Math.min(100, draft.progress + 6);
        if (draft.progress === 100) draft.phase = 'ready';
      });
      step();
    });
  const install = () => {
    add('Before an update');
    edit((draft) => {
      draft.version = NEXT_VERSION;
      draft.phase = 'current';
      draft.checked = 'just now';
      draft.working = 0;
    });
  };
  return {
    state,
    edit,
    add,
    install,
    check: () => {
      edit((draft) => {
        draft.phase = 'checking';
      });
      later(1200, () =>
        edit((draft) => {
          draft.checked = 'just now';
          draft.phase = draft.version === NEXT_VERSION ? 'current' : 'available';
        }),
      );
    },
    download: () => {
      edit((draft) => {
        draft.phase = 'downloading';
        draft.progress = 0;
      });
      step();
    },
    waitForAgents: () => {
      edit((draft) => {
        draft.phase = 'waiting';
      });
      later(4000, () => {
        if (state.phase === 'waiting') install();
      });
    },
    makeBackup: () => {
      edit((draft) => {
        draft.making = true;
      });
      later(1100, () => {
        add('Made by you');
        edit((draft) => {
          draft.making = false;
        });
      });
    },
    restore: () => {
      add('Before a restore');
      edit((draft) => {
        draft.asking = null;
        draft.restored = true;
        draft.working = 0;
      });
    },
    run: (what: 'report' | 'speed') => {
      edit((draft) => {
        draft[what] = 'busy';
      });
      later(1400, () =>
        edit((draft) => {
          draft[what] = 'done';
        }),
      );
    },
  };
}
export type RecoveryMockApi = ReturnType<typeof createRecoveryMock>;

const agents = (count: number) => (count === 1 ? '1 agent' : `${count} agents`);

function when(at: number): string {
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(at)) / DAY);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}, ${time}`;
}

export function RecoveryPage(props: {
  readonly api: RecoveryMockApi;
  readonly onResetSettings: () => void;
}) {
  const s = props.api.state;
  const edit = props.api.edit;
  const phaseIs = (...phases: readonly Phase[]) => phases.includes(s.phase);
  const updateStatus = () => {
    switch (s.phase) {
      case 'current':
        return `You have the latest version. Checked ${s.checked}.`;
      case 'checking':
        return 'Looking for a new version';
      case 'offline':
        return "Couldn't check for updates. Are you online?";
      case 'available':
        return `Version ${NEXT_VERSION} is available.`;
      case 'downloading':
        return `Downloading version ${NEXT_VERSION}`;
      case 'ready':
        return s.working > 0
          ? `Version ${NEXT_VERSION} is ready. Restarting now stops ${agents(s.working)}.`
          : `Version ${NEXT_VERSION} is ready.`;
      case 'waiting':
        return `Restarts when ${agents(s.working)} have finished.`;
    }
  };

  return (
    <div class="ura-set-appearance">
      <AnchorTabs ariaLabel="Update and backup sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('updates')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-updates"
        >
          <h3 id="ura-set-h-updates" class="ura-set-section-title">
            Updates
          </h3>
          <PropertyGroup label="Updates">
            <PropertyRow
              label={`Usagii ${s.version}`}
              description={
                <span
                  role="status"
                  class={s.phase === 'offline' ? 'ura-set-error-text' : undefined}
                >
                  {updateStatus()}
                </span>
              }
              settingId="updates.check"
              leading={rowIcon(Download)}
            >
              <Show when={phaseIs('current', 'checking', 'offline')}>
                <Button
                  variant="secondary"
                  loading={s.phase === 'checking'}
                  onClick={props.api.check}
                >
                  {s.phase === 'offline' ? 'Try again' : 'Check for updates'}
                </Button>
              </Show>
              <Show when={phaseIs('available')}>
                <Button variant="primary" onClick={props.api.download}>
                  Download
                </Button>
              </Show>
              <Show when={phaseIs('downloading')}>
                <span class="ura-set-download">
                  <ProgressBar value={s.progress} tone="accent" ariaLabel="Download" />
                </span>
              </Show>
              <Show when={phaseIs('ready')}>
                <Button variant={s.working > 0 ? 'ghost' : 'primary'} onClick={props.api.install}>
                  Restart now
                </Button>
              </Show>
              <Show when={phaseIs('ready') && s.working > 0}>
                <Button variant="primary" onClick={props.api.waitForAgents}>
                  Restart when done
                </Button>
              </Show>
              <Show when={phaseIs('downloading', 'waiting')}>
                <Button
                  variant="ghost"
                  onClick={() =>
                    edit((draft) => {
                      draft.phase = draft.phase === 'waiting' ? 'ready' : 'available';
                    })
                  }
                >
                  Cancel
                </Button>
              </Show>
            </PropertyRow>
            <PropertyRow
              label="Install updates"
              description={
                s.automatic
                  ? 'Downloads by itself and installs the next time you open Usagii.'
                  : 'Tells you about a new version and waits for you.'
              }
              settingId="updates.automatic"
              leading={rowIcon(RefreshCw)}
            >
              <SegmentedControl
                ariaLabel="Install updates"
                value={s.automatic ? 'auto' : 'ask'}
                options={[
                  { value: 'auto', label: 'Automatically' },
                  { value: 'ask', label: 'Ask first' },
                ]}
                onChange={(next) =>
                  edit((draft) => {
                    draft.automatic = next === 'auto';
                  })
                }
              />
            </PropertyRow>
            <PropertyRow
              label="Release channel"
              description={
                s.channel === 'stable'
                  ? 'Tested versions, for everyday work.'
                  : 'New features sooner, but expect more bugs.'
              }
              settingId="updates.channel"
              leading={rowIcon(FlaskConical)}
            >
              <SegmentedControl
                ariaLabel="Release channel"
                value={s.channel}
                options={[
                  { value: 'stable', label: 'Stable' },
                  { value: 'beta', label: 'Beta' },
                ]}
                onChange={(next) =>
                  edit((draft) => {
                    draft.channel = next;
                  })
                }
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section id={sectionId('log')} class="ura-set-section" aria-labelledby="ura-set-h-log">
          <h3 id="ura-set-h-log" class="ura-set-section-title">
            Update log
          </h3>
          <UpdateLog
            installed={s.version}
            newer={phaseIs('available', 'downloading', 'ready', 'waiting') ? NEXT_VERSION : null}
          />
        </section>

        <section
          id={sectionId('backups')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-backups"
        >
          <h3 id="ura-set-h-backups" class="ura-set-section-title">
            Backups
          </h3>
          <PropertyGroup label="Backups">
            <PropertyRow
              label="Back up now"
              description="Saves your chats and settings, but no sign-ins, API keys or project files."
              settingId="backups.create"
              leading={rowIcon(Archive)}
            >
              <Button variant="secondary" loading={s.making} onClick={props.api.makeBackup}>
                Back up
              </Button>
            </PropertyRow>
            <PropertyRow
              label="Automatic backups"
              description={
                s.every === 'off'
                  ? 'Still made before every update and restore.'
                  : 'Also made before every update and restore.'
              }
              settingId="backups.every"
              leading={rowIcon(RefreshCw)}
            >
              <Select
                label="Automatic backups"
                hideLabel
                value={s.every}
                options={[
                  { value: 'off', label: 'Off' },
                  { value: 'daily', label: 'Every day' },
                  { value: 'weekly', label: 'Every week' },
                ]}
                onChange={(next) =>
                  edit((draft) => {
                    draft.every = next;
                  })
                }
              />
            </PropertyRow>
            <PropertyRow
              label="Backups to keep"
              description="Older ones are deleted. Those you made yourself always stay."
              settingId="backups.keep"
              leading={rowIcon(Layers)}
            >
              <NumberStepper
                ariaLabel="Backups to keep"
                value={s.keep}
                min={1}
                max={30}
                defaultValue={7}
                onChange={(next) =>
                  edit((draft) => {
                    draft.keep = next;
                  })
                }
              />
            </PropertyRow>
            <PropertyRow
              label="Backup folder"
              description={<span class="ura-set-path">{s.folder}</span>}
              settingId="backups.folder"
              leading={rowIcon(Folder)}
            >
              <Button variant="ghost">Open</Button>
              <Button
                variant="secondary"
                onClick={() =>
                  edit((draft) => {
                    draft.folder = 'D:\\Backups\\Usagii';
                  })
                }
              >
                Change
              </Button>
            </PropertyRow>
          </PropertyGroup>
          <PropertyGroup label="Go back to a backup">
            <Show when={s.restored}>
              <PropertyRow
                label="Backup restored"
                description="What you had before is now the first one below, in case you want it back."
                leading={rowIcon(RefreshCw)}
              >
                <IconButton
                  ariaLabel="Close message"
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() =>
                    edit((draft) => {
                      draft.restored = false;
                    })
                  }
                />
              </PropertyRow>
            </Show>
            <For each={s.backups} keyed={(backup) => backup.id}>
              {(backup) => (
                <BackupRow
                  api={props.api}
                  backup={backup()}
                  asking={s.asking?.id === backup().id ? s.asking.what : undefined}
                />
              )}
            </For>
            <PropertyRow
              label="From a file"
              description="A backup from another folder or computer."
              settingId="backups.file"
              leading={rowIcon(File)}
            >
              <Button variant="secondary">Choose file</Button>
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section id={sectionId('help')} class="ura-set-section" aria-labelledby="ura-set-h-help">
          <h3 id="ura-set-h-help" class="ura-set-section-title">
            Troubleshooting
          </h3>
          <PropertyGroup label="Troubleshooting">
            <PropertyRow
              label="Problem report"
              description={
                <span role="status">
                  {s.report === 'done'
                    ? 'Saved to your Downloads folder. Nothing was sent.'
                    : 'Saves versions and logs to a file you can share, without chats or keys.'}
                </span>
              }
              settingId="recovery.report"
              leading={rowIcon(FileText)}
            >
              <Button
                variant="secondary"
                loading={s.report === 'busy'}
                onClick={() => props.api.run('report')}
              >
                Save report
              </Button>
            </PropertyRow>
            <PropertyRow
              label="Logs"
              description="What Usagii and its harnesses wrote down while running."
              settingId="recovery.logs"
              leading={rowIcon(FolderOpen)}
            >
              <Button variant="secondary">Open folder</Button>
            </PropertyRow>
            <PropertyRow
              label="Speed test"
              description={
                <span role="status">
                  {s.speed === 'done'
                    ? 'Chat search took 4 ms and streaming kept up. All good.'
                    : 'Checks how fast chat search and replies run on this computer.'}
                </span>
              }
              settingId="recovery.speed"
              leading={rowIcon(Gauge)}
            >
              <Button
                variant="secondary"
                loading={s.speed === 'busy'}
                onClick={() => props.api.run('speed')}
              >
                Run test
              </Button>
            </PropertyRow>
          </PropertyGroup>
        </section>

        <ResetSection
          id="recovery"
          label="Reset all settings"
          description="Chats, projects and sign-ins stay. A backup is made first."
          ariaLabel="Hold to reset all settings"
          onConfirm={() => {
            props.api.add('Before a reset');
            props.onResetSettings();
          }}
        />
      </div>
    </div>
  );
}

/** Restoring and deleting ask in the row itself: one replaces everything, the other does not come back. */
function BackupRow(props: {
  readonly api: RecoveryMockApi;
  readonly backup: Backup;
  readonly asking: 'restore' | 'delete' | undefined;
}) {
  const at = () => when(props.backup.at);
  const working = () => props.api.state.working;
  const ask = (what?: 'restore' | 'delete') =>
    props.api.edit((draft) => {
      draft.asking = what ? { id: props.backup.id, what } : null;
      if (what) draft.restored = false;
    });
  const remove = () =>
    props.api.edit((draft) => {
      const index = draft.backups.findIndex((entry) => entry.id === props.backup.id);
      if (index >= 0) draft.backups.splice(index, 1);
      draft.asking = null;
    });
  return (
    <PropertyRow
      label={at()}
      description={
        <span role="status">
          {props.asking === 'delete'
            ? "You can't get it back."
            : props.asking === 'restore'
              ? `Replaces your chats and settings${working() > 0 ? ` and stops ${agents(working())}` : ''}. The current ones are backed up first.`
              : `${props.backup.why}, ${props.backup.size}`}
        </span>
      }
      leading={rowIcon(History)}
    >
      <Show
        when={props.asking}
        fallback={
          <>
            <Button
              variant="ghost"
              ariaLabel={`Restore the backup from ${at()}`}
              onClick={() => ask('restore')}
            >
              Restore
            </Button>
            <IconButton
              ariaLabel={`Delete the backup from ${at()}`}
              dataTooltip="Delete backup"
              icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => ask('delete')}
            />
          </>
        }
      >
        <Button variant="ghost" onClick={() => ask()}>
          Cancel
        </Button>
        <Show
          when={props.asking === 'restore'}
          fallback={
            <Button variant="destructive" onClick={remove}>
              Delete
            </Button>
          }
        >
          <Button variant="primary" onClick={props.api.restore}>
            Restore and restart
          </Button>
        </Show>
      </Show>
    </PropertyRow>
  );
}
