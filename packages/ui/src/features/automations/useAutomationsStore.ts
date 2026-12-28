import type {
  AutomationList,
  AutomationProposal,
  AutomationRuleDraft,
  AutomationRunView,
  AutomationView,
  ConditionTrace,
} from '@usagii/shared';
import { automationDraftOf } from '@usagii/shared';
import { type Accessor, createContext, useContext } from 'solid-js';
import { AppCallError, type AppRpc } from '../../lib/app-rpc';
import { createSyncedSignal } from '../../lib/sync-signal';
import type { HarnessModels } from '../../pages/settings/shared/HarnessModelField';
import { type AutomationForm, newForm } from './form';
import { draftOf, formOf } from './form-rule';

/** What the builder is working on. */
export interface AutomationEditor {
  /** The rule it saves to, or null for a new one. */
  readonly id: string | null;
  /** Set when an agent suggested it: saving answers the proposal. */
  readonly proposalId: string | null;
  readonly form: AutomationForm;
  /** The form as it was opened or last saved. */
  readonly saved: AutomationForm;
  /** Saved, and not changed since. */
  readonly fresh?: boolean;
}

type ResolvedProposal = {
  readonly proposal: AutomationProposal;
  readonly view: AutomationView | null;
};

/**
 * @feature AutomationsStore (`createAutomationsStore`, `useAutomations`)
 * @invariants
 * - One copy of the rules, runs and proposals for the drawer, the builder and the chat cards. The engine owns them:
 *   changes arrive as `automations.*` events, and everything shown is read again after a reconnect.
 * - Reads nothing before the first `load` or `loadProposals`, so an unused feature costs no engine call.
 * - What is typed in the builder is kept per rule until it is saved or thrown away, also while another rule is open.
 * - Calls that change something resolve to an error code, or null when it worked. They never reject.
 * @consumers `AutomationsDrawer.tsx`, `AutomationBuilder.tsx`, `AutomationProposalCard.tsx`, `shellAutomations.tsx`
 */
export function createAutomationsStore(rpc: AppRpc) {
  const [list, setList] = createSyncedSignal<AutomationList | null>(null);
  const [error, setError] = createSyncedSignal<string | null>(null);
  const [runs, setRuns] = createSyncedSignal<
    Readonly<Record<string, readonly AutomationRunView[]>>
  >({});
  const [proposals, setProposals] = createSyncedSignal<
    Readonly<Record<string, AutomationProposal>>
  >({});
  const [editors, setEditors] = createSyncedSignal<Readonly<Record<string, AutomationEditor>>>({});
  const [openKey, setOpenKey] = createSyncedSignal<string | null>(null);
  const threads = new Set<string>();
  let wanted = false;

  const codeOf = (cause: unknown): string =>
    cause instanceof AppCallError ? cause.code : 'failed';
  const attempt = async (work: () => Promise<unknown>): Promise<string | null> => {
    try {
      await work();
      return null;
    } catch (cause) {
      return codeOf(cause);
    }
  };

  const reload = async (): Promise<void> => {
    try {
      setList(await rpc.call('automations.list'));
      setError(null);
    } catch (cause) {
      setError(codeOf(cause));
    }
  };
  const putView = (view: AutomationView): void => {
    setList((current) => {
      const { automations, pausedBy } = current ?? { automations: [], pausedBy: null };
      const known = automations.some((entry) => entry.id === view.id);
      return {
        pausedBy,
        automations: known
          ? automations.map((entry) => (entry.id === view.id ? view : entry))
          : [...automations, view],
      };
    });
  };
  const putRun = (run: AutomationRunView): void => {
    setRuns((current) => {
      const before = current[run.automationId] ?? [];
      const known = before.some((entry) => entry.id === run.id);
      const next = known
        ? before.map((entry) => (entry.id === run.id ? run : entry))
        : [run, ...before];
      return { ...current, [run.automationId]: next.slice(0, 20) };
    });
  };
  const loadRuns = async (id: string): Promise<void> => {
    await attempt(async () => {
      const { runs: loaded } = await rpc.call('automations.listRuns', { id, limit: 20 });
      setRuns((current) => ({ ...current, [id]: loaded }));
    });
  };
  const putProposals = (entries: readonly AutomationProposal[]): void => {
    setProposals((current) => ({
      ...current,
      ...Object.fromEntries(entries.map((entry) => [entry.id, entry])),
    }));
  };
  const fetchProposals = (threadId: string): Promise<string | null> =>
    attempt(async () => {
      putProposals((await rpc.call('automations.listProposals', { threadId })).proposals);
    });

  const stops = [
    rpc.on('automations.changed', (next) => {
      if (wanted) setList(next);
    }),
    rpc.on('automations.run', ({ run }) => putRun(run)),
    rpc.on('automations.proposals', ({ events }) =>
      putProposals(events.map((event) => event.proposal)),
    ),
    rpc.onReconnect(() => {
      if (wanted) void reload();
      for (const id of Object.keys(runs())) void loadRuns(id);
      for (const threadId of threads) void fetchProposals(threadId);
    }),
  ];

  /** Opens it, with what was typed before if that wasn't saved. */
  const open = (key: string, make: () => Omit<AutomationEditor, 'saved'>): void => {
    if (!editors()[key]) {
      const made = make();
      setEditors((current) => ({ ...current, [key]: { ...made, saved: made.form } }));
    }
    setOpenKey(key);
  };
  const forget = (key: string): void => {
    setEditors((current) =>
      Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)),
    );
  };
  const editor = (): AutomationEditor | null => {
    const key = openKey();
    return key === null ? null : (editors()[key] ?? null);
  };
  const isDirty = (entry: AutomationEditor): boolean =>
    JSON.stringify(entry.form) !== JSON.stringify(entry.saved);

  const answer = async (
    id: string,
    decision: 'approve' | 'dismiss',
    rule?: AutomationRuleDraft,
  ): Promise<ResolvedProposal> => {
    const { proposal, automation } = await rpc.call('automations.resolveProposal', {
      id,
      decision,
      ...(rule ? { rule } : {}),
    });
    putProposals([proposal]);
    if (automation) putView(automation);
    return { proposal, view: automation };
  };

  return {
    list: ((): readonly AutomationView[] => list()?.automations ?? []) as Accessor<
      readonly AutomationView[]
    >,
    loaded: (): boolean => list() !== null,
    pausedBy: (): AutomationList['pausedBy'] => list()?.pausedBy ?? null,
    error,
    load: (): void => {
      if (wanted && error() === null) return;
      wanted = true;
      void reload();
    },
    runsOf: (id: string): readonly AutomationRunView[] | undefined => runs()[id],
    loadRuns,
    toggle: (id: string, enabled: boolean): Promise<string | null> =>
      attempt(async () =>
        putView((await rpc.call('automations.toggle', { id, enabled })).automation),
      ),
    remove: (id: string): Promise<string | null> =>
      attempt(async () => {
        await rpc.call('automations.delete', { id });
        setList((current) =>
          current
            ? { ...current, automations: current.automations.filter((entry) => entry.id !== id) }
            : current,
        );
        forget(id);
        if (openKey() === id) setOpenKey(null);
      }),
    setPaused: (paused: boolean): Promise<string | null> =>
      attempt(async () => {
        const { pausedBy } = await rpc.call('automations.pauseAll', { paused });
        setList((current) => ({ automations: current?.automations ?? [], pausedBy }));
      }),
    run: (id: string): Promise<string | null> =>
      attempt(async () => {
        const { run } = await rpc.call('automations.runNow', { id });
        if (run) putRun(run);
      }),
    /** Checks the conditions of a saved rule without starting anything. */
    test: async (id: string): Promise<readonly ConditionTrace[] | null> => {
      try {
        return (await rpc.call('automations.runNow', { id, dryRun: true })).conditions;
      } catch {
        return null;
      }
    },
    keepRun: (runId: string): Promise<string | null> =>
      attempt(async () => putRun((await rpc.call('automations.promoteRun', { runId })).run)),

    editor,
    isDirty,
    openNew: (projectId: string | null): void =>
      open('new', () => ({ id: null, proposalId: null, form: newForm(projectId) })),
    openRule: (view: AutomationView): void => {
      const kept = editors()[view.id];
      if (kept && !isDirty(kept)) forget(view.id);
      open(view.id, () => ({
        id: view.id,
        proposalId: null,
        form: formOf(automationDraftOf(view), view.resolved),
      }));
    },
    openProposal: ({ id, automationId, rule, resolved }: AutomationProposal): void => {
      if (!rule) return;
      open(id, () => ({
        id: automationId,
        proposalId: id,
        form: formOf(rule, resolved),
      }));
    },
    edit: (change: (form: AutomationForm) => AutomationForm): void => {
      const key = openKey();
      const entry = editor();
      if (key === null || !entry) return;
      setEditors((current) => ({
        ...current,
        [key]: { ...entry, form: change(entry.form), fresh: false },
      }));
    },
    /** Throws away what was typed and closes it. */
    closeEditor: (): void => {
      const key = openKey();
      setOpenKey(null);
      if (key !== null) forget(key);
    },
    save: (fallbackName: string): Promise<string | null> =>
      attempt(async () => {
        const key = openKey();
        const entry = editor();
        if (key === null || !entry) return;
        const draft = draftOf(entry.form, fallbackName);
        // The switch in the drawer has the last word on a rule that exists.
        const live = entry.proposalId
          ? undefined
          : list()?.automations.find((known) => known.id === entry.id);
        const rule = live ? { ...draft, enabled: live.enabled } : draft;
        let view: AutomationView | null;
        if (entry.proposalId) {
          view = (await answer(entry.proposalId, 'approve', rule)).view;
        } else {
          view = (
            await rpc.call('automations.upsert', { ...(entry.id ? { id: entry.id } : {}), rule })
          ).automation;
          putView(view);
        }
        if (!view) return;
        const saved = view;
        const typed = editors()[key]?.form;
        const form = formOf(automationDraftOf(saved), saved.resolved);
        // What was typed while it was being saved stays, as a change to the saved rule.
        const next = typed && typed !== entry.form ? typed : form;
        if (key !== saved.id) forget(key);
        setEditors((current) => ({
          ...current,
          [saved.id]: {
            id: saved.id,
            proposalId: null,
            form: next,
            saved: form,
            fresh: next === form,
          },
        }));
        if (openKey() === key) setOpenKey(saved.id);
      }),

    proposalsFor: (turnId: string): readonly AutomationProposal[] =>
      Object.values(proposals())
        .filter((entry) => entry.turnId === turnId)
        .toSorted((a, b) => a.createdAt - b.createdAt),
    loadProposals: (threadId: string): void => {
      if (threads.has(threadId)) return;
      threads.add(threadId);
      void fetchProposals(threadId).then((failed) => {
        if (failed) threads.delete(threadId);
      });
    },
    resolve: (id: string, decision: 'approve' | 'dismiss'): Promise<string | null> =>
      attempt(() => answer(id, decision)),
    dispose: (): void => {
      for (const stop of stops) stop();
    },
  };
}
export type AutomationsStore = ReturnType<typeof createAutomationsStore>;

/** A project or session to choose, by name. */
interface Named {
  readonly id: string;
  readonly name: string;
}

/** What the automation views need from the shell around them. */
export interface AutomationsHost {
  readonly store: AutomationsStore;
  readonly models: HarnessModels;
  readonly projects: Accessor<readonly Named[]>;
  readonly currentProject: Accessor<string | null>;
  /** Newest first. `name` is empty for an untitled one. */
  readonly sessionsOf: (projectId: string) => readonly (Named & { readonly updatedAt: number })[];
  readonly openSession: (threadId: string) => void;
  readonly showBuilder: () => void;
  readonly closeBuilder: () => void;
}

export const AutomationsContext = createContext<AutomationsHost | null>(null);

/** Call it in a component body. */
export function useAutomations(): AutomationsHost {
  const host = useContext(AutomationsContext);
  if (!host) throw new Error('useAutomations: no AutomationsContext above this component');
  return host;
}
