/** Settings → Harnesses → Browse → Set up: how to try a harness that runs only inside WSL, and where to report back. */
import type { JSX } from '@solidjs/web';
import type { HarnessSummary } from '@usagii/shared';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { Button, usePrimitiveTranslate } from '../../components/primitives';
import { useAppRpc } from '../../lib/app-rpc';
import { createCopyFeedback } from '../../lib/copy-feedback';
import { getWslHarnessCommands, wslCommand } from '../../lib/harness-icon-catalog';
import { type AboutDetails, detailsOf, reportUrl } from '../../lib/report-link';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Check } from '../../primitives/icon';

/** Harnesses that still need people to try them inside WSL. */
export const WSL_GUIDES: ReadonlySet<string> = new Set(['fx']);

const WSL_INSTALL_COMMAND = 'wsl --install -d Ubuntu';

export interface HarnessWslGuideProps {
  readonly harnessId: string;
  readonly name: string;
  readonly harness?: HarnessSummary;
  /** Every distro with a project in it. */
  readonly distros: readonly string[];
  /** The distro picked in the list, if any. */
  readonly distro?: string;
  readonly onRunCommand?: (command: string, distro?: string) => void;
}

export function HarnessWslGuide(props: HarnessWslGuideProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const copy = createCopyFeedback();
  const [openFailed, setOpenFailed] = createSignal(false);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const place = createMemo(() => {
    const known = props.harness?.wsl ?? [];
    const distro =
      props.distro ||
      known.find((entry) => entry.availability === 'available')?.distro ||
      props.distros[0];
    const there = known.find((entry) => entry.distro === distro);
    const works = there?.availability === 'available' || there?.blocker === 'auth_required';
    return {
      distro,
      there,
      works,
      broken: !works && there !== undefined && there.blocker !== 'binary_not_found',
    };
  });
  const run = (command: string | undefined): void => {
    const { distro, there } = place();
    if (command && distro) props.onRunCommand?.(wslCommand(command, there?.commandDir), distro);
  };
  const commands = createMemo(() => getWslHarnessCommands(props.harnessId));
  const installText = (): string => {
    const { distro, there, works, broken } = place();
    if (works) {
      return there?.verifiedVersion
        ? t('harnessesPage.install.doneVersion', { version: there.verifiedVersion })
        : t('harnessesPage.install.done');
    }
    if (broken) return t('harnessesPage.install.broken');
    return distro ? t('harnessesPage.install.runsScript') : t('harnessesPage.guide.needsProject');
  };

  const report = async (): Promise<void> => {
    setOpenFailed(false);
    const { distro, there } = place();
    const about = await rpc
      .call('updates.about', {})
      .catch((): AboutDetails | undefined => undefined);
    const url = reportUrl({
      title: `${props.name} in WSL: `,
      questions: [
        'What worked?',
        'What went wrong, and at which step?',
        'Was there an error message?',
      ],
      details: [
        ...(about ? [detailsOf(about)] : []),
        `WSL distro: ${distro ?? 'none found'}`,
        `${props.name}: ${there?.verifiedVersion ?? there?.blocker ?? 'not found'}`,
      ],
    });
    try {
      await rpc.call('updates.open', { url });
    } catch {
      if (alive) setOpenFailed(true);
    }
  };

  const step = (number: number, done: boolean): JSX.Element => (
    <span class="ura-set-step" data-done={done ? 'true' : undefined}>
      {done ? <Check class="stroke-icon w-3.5 h-3.5" aria-hidden="true" /> : number}
    </span>
  );

  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('harnessesPage.guide.steps')}>
        <PropertyRow
          label={t('harnessesPage.guide.wsl')}
          description={
            place().distro
              ? t('harnessesPage.guide.wsl.done', { distro: place().distro ?? '' })
              : t('harnessesPage.guide.wsl.info', { command: WSL_INSTALL_COMMAND })
          }
          leading={step(1, Boolean(place().distro))}
        >
          <Show when={!place().distro}>
            <Button variant="secondary" onClick={() => copy.copy('wsl', WSL_INSTALL_COMMAND)}>
              {copy.copiedKey() ? t('about.copied') : t('harnessesPage.guide.copy')}
            </Button>
          </Show>
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.guide.project')}
          description={
            place().distro
              ? t('harnessesPage.guide.project.done', { distro: place().distro ?? '' })
              : t('harnessesPage.guide.project.info', {
                  button: t('chat.threads.addProject'),
                  path: '\\\\wsl.localhost\\Ubuntu\\home\\you\\app',
                })
          }
          leading={step(2, Boolean(place().distro))}
        >
          {null}
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.install.ariaRow', { name: props.name })}
          description={installText()}
          leading={step(3, place().works)}
        >
          <Show when={!place().works}>
            <Button
              variant="secondary"
              ariaLabel={t('harnessesPage.install.ariaRow', { name: props.name })}
              disabled={!place().distro || !commands().install || !props.onRunCommand}
              onClick={() => run(commands().install)}
            >
              {t('harnessesPage.install.button')}
            </Button>
          </Show>
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.signIn')}
          description={t('harnessesPage.guide.signIn.info', { command: commands().connect ?? '' })}
          leading={step(4, false)}
        >
          <Button
            variant="secondary"
            ariaLabel={t('harnessesPage.signInAria', { name: props.name })}
            disabled={!place().works || !commands().connect || !props.onRunCommand}
            onClick={() => run(commands().connect)}
          >
            {t('harnessesPage.signIn')}
          </Button>
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.guide.chat')}
          description={t('harnessesPage.guide.chat.info', { name: props.name })}
          leading={step(5, false)}
        >
          {null}
        </PropertyRow>
      </PropertyGroup>
      <PropertyGroup label={t('harnessesPage.guide.report')}>
        <PropertyRow
          label={t('harnessesPage.guide.try')}
          description={
            <ul class="ura-set-guide-list">
              <li>{t('harnessesPage.guide.try.ask')}</li>
              <li>{t('harnessesPage.guide.try.edit')}</li>
              <li>{t('harnessesPage.guide.try.stop')}</li>
              <li>{t('harnessesPage.guide.try.resume')}</li>
            </ul>
          }
        >
          {null}
        </PropertyRow>
        <PropertyRow
          label={t('harnessesPage.guide.report')}
          description={t('harnessesPage.guide.report.info')}
        >
          <Button variant="primary" onClick={() => void report()}>
            {t('harnessesPage.guide.report.button')}
          </Button>
        </PropertyRow>
      </PropertyGroup>
      <Show when={openFailed()}>
        <p class="ura-set-error-text" role="status">
          {t('about.openFailed')}
        </p>
      </Show>
    </div>
  );
}
