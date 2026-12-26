import type { JSX } from '@solidjs/web';
import type { UpdateNote, UpdateRelease } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { SupportedLocale } from '../../../i18n/types';
import { formatDate } from '../../../lib/update-status';
import { Button } from '../../../primitives/controls/Button';
import { usePrimitiveTranslate } from '../../../primitives/shared';

const KINDS = [
  ['added', 'updates.log.new'],
  ['improved', 'updates.log.better'],
  ['fixed', 'updates.log.fixed'],
] as const;
const RECENT = 3;

export const hasNotes = (release: UpdateRelease): boolean =>
  KINDS.some(([kind]) => (release[kind]?.length ?? 0) > 0);

/**
 * A version's notes, a group per kind. Notes with a title sit side by side with their description below; the rest are
 * plain lines. `docs/RELEASING.md` shows the Markdown behind it.
 */
export function ReleaseNotes(props: { readonly release: UpdateRelease }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-set-notes">
      <For each={KINDS}>
        {([kind, label]) => (
          <Show when={props.release[kind]?.length}>
            <section class="ura-set-notes-kind">
              <h5>{t(label)}</h5>
              <NoteList notes={props.release[kind] ?? []} />
            </section>
          </Show>
        )}
      </For>
    </div>
  );
}

function NoteList(props: { readonly notes: readonly UpdateNote[] }): JSX.Element {
  const titled = createMemo(() => props.notes.filter((note) => note.title));
  const plain = createMemo(() => props.notes.filter((note) => !note.title));
  return (
    <div class="ura-set-notes-lists">
      <Show when={titled().length > 0}>
        <ul class="ura-set-notes-titled">
          <For each={titled()}>
            {(note) => (
              <li>
                <strong>{note.title}</strong>
                <span>{note.text}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={plain().length > 0}>
        <ul class="ura-set-notes-plain">
          <For each={plain()}>{(note) => <li>{note.text}</li>}</For>
        </ul>
      </Show>
    </div>
  );
}

/** Every published version, newest first. The one in the card above is left out, so nothing is listed twice. */
export function UpdateLog(props: {
  readonly releases: readonly UpdateRelease[];
  readonly installed: string;
  readonly shown: string | undefined;
  readonly locale: SupportedLocale;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [older, setOlder] = createSignal(false);
  const known = createMemo(() => props.releases.filter((entry) => entry.version !== props.shown));
  const own = createMemo(() => props.releases.findIndex((r) => r.version === props.installed));
  const versions = () => (older() ? known() : known().slice(0, RECENT));
  const isNewer = (entry: UpdateRelease) => own() > props.releases.indexOf(entry);
  return (
    <Show
      when={versions().length > 0}
      fallback={<p class="ura-set-section-note">{t('updates.log.empty')}</p>}
    >
      <ol class="ura-set-versions">
        <For each={versions()}>
          {(entry) => (
            <li>
              <div class="ura-set-version">
                <strong>{entry.version}</strong>
                <span>{formatDate(entry.date, props.locale)}</span>
                <Show when={entry.version === props.installed}>
                  <span class="ura-set-version-own">{t('updates.log.yours')}</span>
                </Show>
                <Show when={isNewer(entry)}>
                  <span>{t('updates.log.notInstalled')}</span>
                </Show>
              </div>
              <ReleaseNotes release={entry} />
            </li>
          )}
        </For>
      </ol>
      <Show when={!older() && known().length > RECENT}>
        <div class="ura-set-versions-more">
          <Button variant="ghost" onClick={() => setOlder(true)}>
            {t('updates.log.more')}
          </Button>
        </div>
      </Show>
    </Show>
  );
}
