/** Settings → About: which Usagii this is, whether there is a newer one, and where to report a problem. */
import type { JSX } from '@solidjs/web';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import { Button, usePrimitiveTranslate } from '../../components/primitives';
import { useAppRpc } from '../../lib/app-rpc';
import { createCopyFeedback } from '../../lib/copy-feedback';
import { createUpdateStatus } from '../../lib/update-status';
import { AppWordmark, MoonProgress } from '../../primitives';
import {
  ArrowRight,
  ArrowUpRight,
  Bug,
  Check,
  Code,
  Copy,
  Download,
  FileText,
  FlaskConical,
  Globe,
  WindowsLogo,
} from '../../primitives/icon';

const REPO = 'https://github.com/Small-Usagi/usagii';

export interface AboutPageProps {
  readonly onOpenUpdates: () => void;
}

interface About {
  readonly version: string;
  readonly os: string;
  readonly osBuild: string;
  readonly webview?: string;
  readonly channel: 'stable' | 'beta';
}

/** In English in every language, because the people who read reports share it. */
function detailsOf(about: About): string {
  return [
    `Usagii ${about.version} (${about.channel})`,
    `${about.os} (${about.osBuild})`,
    ...(about.webview ? [`WebView2 ${about.webview}`] : []),
  ].join('\n');
}

export function AboutPage(props: AboutPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const status = createUpdateStatus();
  const feedback = createCopyFeedback();
  const [about, setAbout] = createSignal<About>();
  const [openFailed, setOpenFailed] = createSignal(false);
  let alive = true;
  const load = (): void => {
    void rpc.call('updates.about', {}).then(
      (result) => {
        if (alive) setAbout(result);
      },
      () => undefined,
    );
  };
  const stop = rpc.onReconnect(load);
  load();
  onCleanup(() => {
    alive = false;
    stop();
  });

  const line = (): string => {
    const version = status.target();
    switch (status.moment()) {
      case 'current':
      case 'updated':
        return t('about.current');
      case 'available':
        return t('updates.status.available', { version });
      case 'downloading':
        return t('about.downloading', { version });
      case 'ready':
      case 'busy':
      case 'waiting':
      case 'installing':
        return t('about.ready', { version });
      case 'refused':
        return t('about.refused');
      case 'failed':
        return t('about.failed', { version });
      case 'checking':
        return t('updates.status.checking');
      case 'offline':
        return t('updates.status.offline');
      case 'idle':
        return t('updates.status.idle');
      case 'unknown':
        return t('updates.status.unknown');
    }
  };
  const waiting = (): boolean =>
    ['available', 'downloading', 'ready', 'busy', 'waiting', 'refused', 'failed'].includes(
      status.moment(),
    );

  const open = async (url: string): Promise<void> => {
    setOpenFailed(false);
    try {
      await rpc.call('updates.open', { url });
    } catch {
      if (alive) setOpenFailed(true);
    }
  };
  const reportUrl = (): string => {
    const details = about();
    const body = `**What happened?**\n\n\n**What did you expect?**\n\n\n${details ? detailsOf(details) : ''}`;
    return `${REPO}/issues/new?body=${encodeURIComponent(body)}`;
  };
  const links = [
    { id: 'report', glyph: Bug, url: reportUrl },
    { id: 'source', glyph: Code, url: () => REPO },
    { id: 'license', glyph: FileText, url: () => `${REPO}/blob/main/LICENSE` },
  ] as const;

  return (
    <div class="ura-set-appearance">
      <div class="ura-set-about">
        <div class="ura-set-stage">
          <div class="ura-set-stage-main" data-setting-id="about.version">
            <div class="ura-set-stage-text">
              <AppWordmark label="Usagii" class="ura-set-about-word" />
              <p class="ura-set-about-version">
                {t('about.version', { version: status.version() || '...' })}
              </p>
              <p class="ura-set-stage-info" role="status">
                {line()}
              </p>
              <div class="ura-set-stage-actions">
                <Button
                  variant={waiting() ? 'primary' : 'secondary'}
                  leadingIcon={
                    <Show
                      when={waiting()}
                      fallback={<ArrowRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                    >
                      <Download class="stroke-icon w-4 h-4" aria-hidden="true" />
                    </Show>
                  }
                  onClick={() => props.onOpenUpdates()}
                >
                  {waiting() ? t('about.seeUpdate') : t('about.goToUpdates')}
                </Button>
              </div>
            </div>
            <MoonProgress class="ura-set-about-moon" value={status.lit()} label="Usagii" />
          </div>
          <Show when={about()}>
            {(details) => (
              <div class="ura-set-about-strip">
                <span>
                  <WindowsLogo class="stroke-icon w-4 h-4" aria-hidden="true" />
                  {details().os}
                </span>
                <Show when={details().webview}>
                  {(webview) => (
                    <span>
                      <Globe class="stroke-icon w-4 h-4" aria-hidden="true" />
                      {`WebView2 ${webview().split('.')[0]}`}
                    </span>
                  )}
                </Show>
                <span>
                  <FlaskConical class="stroke-icon w-4 h-4" aria-hidden="true" />
                  {t(`updates.channel.${details().channel}`)}
                </span>
                <span class="ura-set-about-copy">
                  <Button
                    variant="ghost"
                    leadingIcon={
                      <Show
                        when={feedback.copiedKey()}
                        fallback={<Copy class="stroke-icon w-4 h-4" aria-hidden="true" />}
                      >
                        <Check class="stroke-icon w-4 h-4" aria-hidden="true" />
                      </Show>
                    }
                    onClick={() => feedback.copy('details', detailsOf(details()))}
                  >
                    {feedback.copiedKey() ? t('about.copied') : t('about.copy')}
                  </Button>
                </span>
              </div>
            )}
          </Show>
        </div>
        <div class="ura-set-about-links">
          <For each={links}>
            {(link) => (
              <button
                type="button"
                class="ura-set-about-link"
                data-link={link.id}
                data-setting-id={`about.${link.id}`}
                onClick={() => void open(link.url())}
              >
                <span class="ura-set-about-glyph">
                  <link.glyph size={26} class="stroke-icon" aria-hidden="true" />
                </span>
                <span class="ura-set-about-out">
                  <ArrowUpRight size={16} class="stroke-icon" aria-hidden="true" />
                </span>
                <strong>{t(`about.${link.id}`)}</strong>
                <span class="ura-set-about-info">{t(`about.${link.id}.info`)}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={openFailed()}>
          <p class="ura-set-error-text" role="status">
            {t('about.openFailed')}
          </p>
        </Show>
      </div>
    </div>
  );
}
