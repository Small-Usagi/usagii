/** Roles this repo already has for Usagii or another tool, ticked and saved without leaving the settings page. */
import type { JSX } from '@solidjs/web';
import type { RepoAgentImportCandidate, RepoAgentScanError, SubagentProfile } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Button } from '../../../primitives/controls/Button';
import { Checkbox } from '../../../primitives/controls/Checkbox';
import { Switch } from '../../../primitives/controls/Switch';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { Folder } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { RoleTile, roleColor, roleIcon } from '../shared/RoleTile';
import { rowIcon } from '../shared/SettingsRows';

export const MAX_ROLES = 16;

/** Reads the current repo's agent files and saves the picked ones; both reject when the engine can't. */
export interface RepoRoles {
  readonly scan: (includeOthers: boolean) => Promise<{
    readonly candidates: readonly RepoAgentImportCandidate[];
    readonly errors: readonly RepoAgentScanError[];
  }>;
  readonly save: (profiles: readonly SubagentProfile[]) => Promise<void>;
}

type Found = Awaited<ReturnType<RepoRoles['scan']>>;

const commandsOf = (agent: RepoAgentImportCandidate) =>
  (agent.profile.hooks ?? []).flatMap((hook) => (hook.command ? [hook.command] : []));

export function ImportRolesPage(props: {
  readonly repo: RepoRoles;
  readonly saved: readonly SubagentProfile[];
  readonly onDone: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [others, setOthers] = createSignal(true);
  const [found, setFound] = createSignal<Found>();
  const [ticks, setTicks] = createSignal<Readonly<Record<string, boolean>>>({});
  const [failed, setFailed] = createSignal<'scan' | 'save'>();
  const [saving, setSaving] = createSignal(false);

  createEffect(
    () => ({ includeOthers: others(), repo: props.repo }),
    ({ includeOthers, repo }) => {
      let stale = false;
      repo.scan(includeOthers).then(
        (result) => {
          if (stale) return;
          setFailed(undefined);
          setFound(result);
        },
        () => {
          if (stale) return;
          setFound(undefined);
          setFailed('scan');
        },
      );
      return () => {
        stale = true;
      };
    },
  );

  const agents = createMemo(() => found()?.candidates ?? []);
  const replaces = (agent: RepoAgentImportCandidate) =>
    props.saved.find((profile) => profile.id === agent.replacesProfileId);
  // Whatever replaces a role or runs commands from the repo has to be picked on purpose.
  const ticked = (agent: RepoAgentImportCandidate) =>
    ticks()[agent.sourcePath] ?? (!agent.replacesProfileId && commandsOf(agent).length === 0);
  const chosen = createMemo(() => agents().filter(ticked));
  const tooMany = () =>
    new Set([...props.saved, ...chosen().map((agent) => agent.profile)].map((role) => role.id))
      .size > MAX_ROLES;
  const nothing = () => {
    const result = found();
    return result && result.candidates.length === 0 && result.errors.length === 0;
  };
  const status = () => {
    if (failed() === 'save') return t('subagentsPage.import.saveFailed');
    return tooMany() ? t('subagentsPage.import.tooMany', { max: MAX_ROLES }) : '';
  };

  const save = async () => {
    setSaving(true);
    setFailed(undefined);
    try {
      await props.repo.save(chosen().map((agent) => agent.profile));
      props.onDone();
    } catch {
      setFailed('save');
      setSaving(false);
    }
  };

  return (
    <div class="ura-set-gallery ura-set-sections-single">
      <PropertyGroup label={t('subagentsPage.import.where')}>
        <PropertyRow
          label={t('subagentsPage.import.others.label')}
          description={t('subagentsPage.import.others.info')}
          settingId="subagents.import.others"
          leading={rowIcon(Folder)}
        >
          <Switch
            ariaLabel={t('subagentsPage.import.others.label')}
            checked={others()}
            disabled={saving()}
            onChange={setOthers}
          />
        </PropertyRow>
      </PropertyGroup>
      <Show
        when={found() && !nothing()}
        fallback={
          <p class="ura-set-section-note" role="status">
            {t(
              failed() === 'scan'
                ? 'subagentsPage.import.scanFailed'
                : nothing()
                  ? 'subagentsPage.import.none'
                  : 'subagentsPage.import.looking',
            )}
          </p>
        }
      >
        <PropertyGroup label={t('subagentsPage.import.found')}>
          <For each={agents()} keyed={(agent) => agent.sourcePath}>
            {(agent) => (
              <PropertyRow
                label={agent().profile.name}
                description={
                  <span class="ura-set-import-notes">
                    <span>{agent().profile.role || t('subagentsPage.role.noDescription')}</span>
                    <span>{agent().sourcePath}</span>
                    <Show when={replaces(agent())}>
                      {(role) => (
                        <span class="ura-set-warn-text">
                          {t('subagentsPage.import.replaces', { name: role().name })}
                        </span>
                      )}
                    </Show>
                    <For each={commandsOf(agent())}>
                      {(command) => (
                        <span class="ura-set-warn-text">
                          {t('subagentsPage.import.runs')} <code>{command}</code>
                        </span>
                      )}
                    </For>
                    <For each={agent().warnings}>{(note) => <span>{note}</span>}</For>
                  </span>
                }
                leading={
                  <RoleTile icon={roleIcon(agent().profile)} color={roleColor(agent().profile)} />
                }
              >
                <Checkbox
                  ariaLabel={t('subagentsPage.import.tick', { name: agent().profile.name })}
                  checked={ticked(agent())}
                  disabled={saving()}
                  onChange={(on) => setTicks((before) => ({ ...before, [agent().sourcePath]: on }))}
                />
              </PropertyRow>
            )}
          </For>
          <For each={found()?.errors ?? []}>
            {(file) => (
              <PropertyRow
                label={file.sourcePath}
                description={
                  <span class="ura-set-error-text">
                    {t('subagentsPage.import.unreadable', { reason: file.reason })}
                  </span>
                }
                leading={rowIcon(Folder)}
              >
                {null}
              </PropertyRow>
            )}
          </For>
        </PropertyGroup>
        <footer class="ura-set-kb-footer">
          <p class="ura-set-kb-footer-status" role="status">
            {status()}
          </p>
          <Button
            variant="primary"
            loading={saving()}
            disabled={chosen().length === 0 || tooMany()}
            onClick={() => void save()}
          >
            {chosen().length === 0
              ? t('subagentsPage.import.submit')
              : t('subagentsPage.import.submitCount', { count: chosen().length })}
          </Button>
        </footer>
      </Show>
    </div>
  );
}
