/** Settings → Harnesses → Browse → Set up: a harness that comes with its own Windows installer. */
import type { JSX } from '@solidjs/web';
import type { HarnessRosterEntry } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { getHarnessCliCommands } from '../../lib/harness-icon-catalog';
import { Button, usePrimitiveTranslate } from '../../primitives';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { GuideStep } from './shared/GuideStep';

/** By harness: about how much its installer downloads, in MB; `null` where that was not measured. */
export const SETUP_GUIDES: Readonly<Record<string, number | null>> = {
  'kiro-cli': 450,
  // Its Windows version is a beta, which the guide says.
  'step-code': null,
};

/** Harnesses whose own check tells whether they are signed in. */
export const REPORTS_SIGN_IN = new Set(['claude-code', 'codex', 'opencode', 'kiro-cli']);

/** The line under the guide's title. */
export const setupDescription = (harnessId: string) =>
  SETUP_GUIDES[harnessId] === null
    ? 'harnessesPage.setup.rowPlain'
    : 'harnessesPage.setup.description';

export interface HarnessSetupGuideProps {
  readonly harnessId: string;
  readonly name: string;
  readonly entry?: HarnessRosterEntry;
  readonly onRunCommand?: (command: string) => void;
}

export function HarnessSetupGuide(props: HarnessSetupGuideProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const commands = createMemo(() => getHarnessCliCommands(props.harnessId));
  const found = createMemo(() => {
    const manifest = props.entry?.manifest;
    const certification = manifest?.certification;
    const works = certification?.state === 'available';
    return {
      signedIn: works && REPORTS_SIGN_IN.has(props.harnessId),
      installed: works || certification?.blocker === 'auth_required',
      outdated: certification?.blocker === 'version_unsupported',
      version: certification?.verifiedVersion ?? '',
      minimum: manifest?.minimumVersion ?? '',
    };
  });
  const installText = (): string => {
    const { installed, outdated, version, minimum } = found();
    if (installed) {
      return version
        ? t('harnessesPage.install.doneVersion', { version })
        : t('harnessesPage.install.done');
    }
    if (outdated) return t('harnessesPage.setup.outdated', { version, minimum });
    const size = SETUP_GUIDES[props.harnessId];
    return size
      ? t('harnessesPage.setup.install.info', { size: `${size} MB` })
      : t('harnessesPage.setup.install.beta');
  };
  const run = (command: string | undefined): void => {
    if (command) props.onRunCommand?.(command);
  };

  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('harnessesPage.guide.steps')}>
        <PropertyRow
          label={t('harnessesPage.install.ariaRow', { name: props.name })}
          description={installText()}
          leading={<GuideStep number={1} done={found().installed} />}
        >
          <Show when={!found().installed}>
            <Button
              variant="primary"
              ariaLabel={t(
                found().outdated ? 'harnessesPage.update.aria' : 'harnessesPage.install.ariaRow',
                { name: props.name },
              )}
              disabled={!props.onRunCommand || !commands().install}
              onClick={() => run(commands().install)}
            >
              {t(found().outdated ? 'harnessesPage.update.button' : 'harnessesPage.install.button')}
            </Button>
          </Show>
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.signIn')}
          description={t(
            found().signedIn
              ? 'harnessesPage.setup.signedIn'
              : found().installed
                ? REPORTS_SIGN_IN.has(props.harnessId)
                  ? 'harnessesPage.setup.signIn.info'
                  : 'harnessesPage.setup.signIn.orKey'
                : 'harnessesPage.setup.signIn.next',
          )}
          leading={<GuideStep number={2} done={found().signedIn} />}
        >
          <Show when={found().installed && !found().signedIn}>
            <Button
              variant="primary"
              ariaLabel={t('harnessesPage.signInAria', { name: props.name })}
              disabled={!props.onRunCommand || !commands().connect}
              onClick={() => run(commands().connect)}
            >
              {t('harnessesPage.signIn')}
            </Button>
          </Show>
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.guide.chat')}
          description={t(
            props.entry?.manifest.capabilities.nativeApprovals
              ? 'harnessesPage.setup.chat.info'
              : 'harnessesPage.setup.chat.fullAccess',
            { name: props.name, permission: t('chat.composer.permission.full') },
          )}
          leading={<GuideStep number={3} />}
        >
          {null}
        </PropertyRow>
      </PropertyGroup>
    </div>
  );
}
