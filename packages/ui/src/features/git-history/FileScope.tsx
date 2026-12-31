import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { IconButton } from '../../primitives/controls/IconButton';
import { Input } from '../../primitives/controls/Input';
import { PillButton } from '../../primitives/controls/PillButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { ChevronDown, FileTypeIcon, Folder, X } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { splitPath } from './format';

const SEARCH_DEBOUNCE_MS = 120;
const RESULTS_MAX = 30;

export type SearchFiles = (query: string) => Promise<readonly string[]>;

/** Files offered as buttons: recent ones at once, search results as they arrive. */
export function FileChoices(props: {
  readonly paths: readonly string[];
  readonly selected?: string | null;
  readonly onPick: (path: string) => void;
}): JSX.Element {
  return (
    <div class="ura-history-choices">
      <For each={props.paths}>
        {(path) => (
          <UnstyledButton
            variant="history-row"
            title={path}
            aria-pressed={props.selected === path ? 'true' : 'false'}
            onClick={() => props.onPick(path)}
          >
            <FileTypeIcon path={path} class="w-4 h-4 shrink-0" />
            <span class="ura-history-file-name">{splitPath(path).base}</span>
            <span class="ura-history-file-dir">{splitPath(path).dir}</span>
          </UnstyledButton>
        )}
      </For>
    </div>
  );
}

/** The file both views are about, and the menu that changes it. */
export function FileScope(props: {
  readonly file: string | null;
  readonly allowAll: boolean;
  readonly suggestions: readonly string[];
  readonly searchFiles?: SearchFiles;
  readonly onPick: (path: string | null) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [query, setQuery] = createSignal('');
  const [found, setFound] = createSignal<{
    readonly query: string;
    readonly paths: readonly string[];
  }>();

  createEffect(
    () => (open() ? query().trim() : ''),
    (needle) => {
      const search = props.searchFiles;
      if (!needle || !search) return;
      let current = true;
      const timer = setTimeout(() => {
        search(needle)
          .then((paths) => {
            if (current) setFound({ query: needle, paths: paths.slice(0, RESULTS_MAX) });
          })
          .catch(() => undefined);
      }, SEARCH_DEBOUNCE_MS);
      return () => {
        current = false;
        clearTimeout(timer);
      };
    },
  );

  const choices = createMemo((): readonly string[] => {
    const needle = query().trim().toLowerCase();
    if (!needle) return props.suggestions;
    const local = props.suggestions.filter((path) => path.toLowerCase().includes(needle));
    const last = found();
    // Until the reply for this text is here, keep only earlier results that still fit it.
    const searched =
      last?.query === query().trim()
        ? last.paths
        : (last?.paths.filter((path) => path.toLowerCase().includes(needle)) ?? []);
    return [...new Set([...local, ...searched])].slice(0, RESULTS_MAX);
  });
  const settled = () => !props.searchFiles || found()?.query === query().trim();
  const close = (): void => {
    setOpen(false);
    setQuery('');
    setFound(undefined);
  };
  const pick = (path: string | null): void => {
    close();
    props.onPick(path);
  };

  return (
    <div class="ura-history-scope">
      <PillButton
        size="sm"
        variant="ghost"
        ref={setAnchor}
        ariaHasPopup="dialog"
        ariaExpanded={open()}
        title={props.file ?? undefined}
        leadingIcon={
          <Show
            when={props.file}
            fallback={<Folder class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          >
            {(path) => <FileTypeIcon path={path()} class="w-4 h-4 shrink-0" />}
          </Show>
        }
        trailingIcon={<ChevronDown class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
        onClick={() => (open() ? close() : setOpen(true))}
      >
        <span class="ura-history-scope-name">
          {props.file
            ? splitPath(props.file).base
            : t(props.allowAll ? 'git.history.allFiles' : 'git.history.chooseFile')}
        </span>
      </PillButton>
      <Show when={props.file && props.allowAll}>
        <IconButton
          ariaLabel={t('git.history.showAllFiles')}
          dataTooltip={t('git.history.showAllFiles')}
          size="xs"
          icon={<X class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          onClick={() => props.onPick(null)}
        />
      </Show>
      <GlassPopover
        open={open()}
        onClose={close}
        anchorEl={anchor}
        align="end"
        role="dialog"
        ariaLabel={t('git.history.chooseFile')}
        padding="compact"
        width="md"
      >
        <div class="ura-history-picker">
          <Show when={props.searchFiles}>
            <Input
              label={t('git.history.findFile')}
              hideLabel
              value={query()}
              placeholder={t('git.history.findFile')}
              autocomplete="off"
              onInput={setQuery}
              inputRef={(el) => queueMicrotask(() => el.focus({ preventScroll: true }))}
            />
          </Show>
          <Show when={props.allowAll && !query().trim()}>
            <UnstyledButton
              variant="history-row"
              aria-pressed={props.file === null ? 'true' : 'false'}
              onClick={() => pick(null)}
            >
              <Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
              <span class="ura-history-file-name">{t('git.history.allFiles')}</span>
            </UnstyledButton>
          </Show>
          <FileChoices paths={choices()} selected={props.file} onPick={pick} />
          <Show when={query().trim() && choices().length === 0 && settled()}>
            <p class="ura-history-note">{t('git.history.noFileMatch')}</p>
          </Show>
        </div>
      </GlassPopover>
    </div>
  );
}
