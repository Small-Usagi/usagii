import type { JSX } from '@solidjs/web';
import type { GitDiffFile } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { GitCommitDetail, GitHistoryStore } from '../../lib/git-history-store';
import { inferSyntaxLanguageFromPath } from '../../lib/syntax-theme';
import { SyntaxTokenLineContent, useShikiTokenLines } from '../../primitives/code';
import { IconButton } from '../../primitives/controls/IconButton';
import { PillButton } from '../../primitives/controls/PillButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { ChevronRight, Copy, FileTypeIcon } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion/Collapse';
import { toast } from '../../primitives/overlay/GlassToastHost';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { formatFullDate, splitPath, unwrapBody } from './format';

const PATCH_LINES_STEP = 200;
const FILES_STEP = 12;
const BODY_CLAMP_CHARS = 260;
/** Subjects up to these lengths fit the row in any pane, and in a wide one. */
const SUBJECT_FITS = 36;
const SUBJECT_FITS_WIDE = 64;
const TAG_CHARS = 20;

export function CopySha(props: { readonly oid: string; readonly shortOid: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <span class="ura-history-sha">
      <code>{props.shortOid}</code>
      <IconButton
        ariaLabel={t('git.history.copySha')}
        dataTooltip={t('git.history.copySha')}
        size="xs"
        icon={<Copy class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />}
        onClick={() => {
          void navigator.clipboard
            ?.writeText(props.oid)
            .then(() => toast.success(t('git.history.copiedSha')))
            .catch(() => undefined);
        }}
      />
    </span>
  );
}

function PatchView(props: {
  readonly file: GitDiffFile;
  readonly truncated: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [limit, setLimit] = createSignal(PATCH_LINES_STEP);
  const all = createMemo(() =>
    props.file.hunks.flatMap((hunk) => [
      { kind: 'hunk' as const, text: hunk.header },
      ...hunk.lines.map((line) => ({ kind: line.kind, text: line.text })),
    ]),
  );
  const shown = createMemo(() => all().slice(0, limit()));
  const { lines } = useShikiTokenLines({
    code: () =>
      shown()
        .map((line) => (line.kind === 'hunk' ? '' : line.text))
        .join('\n'),
    lang: () => inferSyntaxLanguageFromPath(props.file.newPath) ?? 'text',
  });
  const rest = () => all().length - shown().length;
  return (
    <Show
      when={all().length > 0}
      fallback={<p class="ura-history-note">{t('git.history.noTextDiff')}</p>}
    >
      <div class="ura-history-patch">
        <For each={shown()}>
          {(line, i) => (
            <div class="ura-history-patch-line" data-kind={line.kind}>
              <span class="ura-history-patch-sign">
                {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
              </span>
              <Show when={line.kind !== 'hunk'} fallback={line.text}>
                <SyntaxTokenLineContent tokens={lines()[i()] ?? [{ content: line.text }]} />
              </Show>
            </div>
          )}
        </For>
      </div>
      <Show when={rest() > 0}>
        <PillButton size="xs" variant="ghost" onClick={() => setLimit((n) => n + PATCH_LINES_STEP)}>
          {t('git.blame.showMoreLines', { count: Math.min(PATCH_LINES_STEP, rest()) })}
        </PillButton>
      </Show>
      <Show when={rest() === 0 && props.truncated}>
        <p class="ura-history-note">{t('git.history.diffCut')}</p>
      </Show>
    </Show>
  );
}

function CommitFile(props: {
  readonly store: GitHistoryStore;
  readonly oid: string;
  readonly file: GitDiffFile;
  readonly onBlame: (filePath: string, oid: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const path = createMemo(() => splitPath(props.file.newPath));
  const patch = createMemo(() => props.store.patch(props.oid, props.file.newPath));
  // Many hovered files can push this patch out of the cache while it is on screen.
  const shownPatch = createMemo<GitCommitDetail | undefined>((prev) => patch()?.value ?? prev);
  const prefetch = (): void => {
    if (props.file.isBinary) return;
    void props.store.loadPatch(props.oid, props.file.newPath, props.file.oldPath);
  };
  return (
    <li class="ura-history-file" data-open={open() ? 'true' : 'false'}>
      <div class="ura-history-file-row" onPointerEnter={prefetch}>
        <UnstyledButton
          variant="history-row"
          aria-expanded={open() ? 'true' : 'false'}
          title={props.file.newPath}
          onFocus={prefetch}
          onClick={() => {
            prefetch();
            setOpen((value) => !value);
          }}
        >
          <ChevronRight class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <FileTypeIcon path={props.file.newPath} class="w-4 h-4 shrink-0" />
          <span class="ura-history-file-name">{path().base}</span>
          <span class="ura-history-file-dir">{path().dir}</span>
        </UnstyledButton>
        <Show
          when={!props.file.isBinary}
          fallback={<span class="ura-history-count">{t('git.history.binary')}</span>}
        >
          <span class="ura-history-count">
            <span class="ura-ctx-diff-add">{`+${props.file.addedCount}`}</span>
            <span class="ura-ctx-diff-del">{`−${props.file.removedCount}`}</span>
          </span>
        </Show>
        <Show when={!props.file.isBinary && props.file.status !== 'deleted'}>
          <PillButton
            size="xs"
            variant="ghost"
            onClick={() => props.onBlame(props.file.newPath, props.oid)}
          >
            {t('git.explorer.blame')}
          </PillButton>
        </Show>
      </div>
      <Collapse open={open()} lazy>
        <Show
          when={!props.file.isBinary}
          fallback={<p class="ura-history-note">{t('git.history.noTextDiff')}</p>}
        >
          <Show
            when={shownPatch() || patch()?.status !== 'error'}
            fallback={<p class="ura-history-note">{t('git.history.detailFailed')}</p>}
          >
            <Show
              when={shownPatch()}
              fallback={<div class="ura-history-patch ura-history-skeleton" aria-busy="true" />}
            >
              {(value) => (
                <Show
                  when={value().files[0]}
                  fallback={<p class="ura-history-note">{t('git.history.noTextDiff')}</p>}
                >
                  {(file) => <PatchView file={file()} truncated={value().truncated} />}
                </Show>
              )}
            </Show>
          </Show>
        </Show>
      </Collapse>
    </li>
  );
}

/** What a commit row opens onto: its message, facts and files, each file with its own diff. */
export function CommitDetail(props: {
  readonly store: GitHistoryStore;
  readonly oid: string;
  readonly shortOid: string;
  readonly dateIso: string;
  readonly subject: string;
  /** The row shows a branch or tag label, which leaves less room for the subject. */
  readonly tagged: boolean;
  readonly onBlame: (filePath: string, oid: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [fullBody, setFullBody] = createSignal(false);
  const [fileLimit, setFileLimit] = createSignal(FILES_STEP);
  const entry = createMemo(() => props.store.detail(props.oid));
  createEffect(
    () => props.oid,
    (oid) => {
      void props.store.loadDetail(oid);
    },
  );
  const body = createMemo(() => unwrapBody(entry()?.value?.body ?? ''));
  const subjectRoom = (): 'wide' | 'none' | undefined => {
    const length = props.subject.length + (props.tagged ? TAG_CHARS : 0);
    if (length <= SUBJECT_FITS) return undefined;
    return length <= SUBJECT_FITS_WIDE ? 'wide' : 'none';
  };
  const longBody = () => body().length > BODY_CLAMP_CHARS || body().split('\n').length > 4;
  return (
    <>
      <Show when={subjectRoom()}>
        {(room) => (
          <p class="ura-history-subject" data-fits={room()}>
            {props.subject}
          </p>
        )}
      </Show>
      <Show when={body()}>
        <p class="ura-history-body" data-clamped={longBody() && !fullBody() ? 'true' : undefined}>
          {body()}
        </p>
        <Show when={longBody()}>
          <div class="ura-history-body-more">
            <PillButton size="xs" variant="ghost" onClick={() => setFullBody((value) => !value)}>
              {t(fullBody() ? 'git.history.lessMessage' : 'git.history.fullMessage')}
            </PillButton>
          </div>
        </Show>
      </Show>
      <div class="ura-history-facts">
        <CopySha oid={props.oid} shortOid={props.shortOid} />
        <span>{formatFullDate(props.dateIso)}</span>
        <Show when={entry()?.value}>
          {(detail) => (
            <span class="ura-history-count">
              <span>
                {detail().fileCount === 1
                  ? t('git.history.oneFile')
                  : t('git.history.fileCount', { count: detail().fileCount })}
              </span>
              <span class="ura-ctx-diff-add">{`+${detail().addedCount}`}</span>
              <span class="ura-ctx-diff-del">{`−${detail().removedCount}`}</span>
            </span>
          )}
        </Show>
      </div>
      <Show
        when={entry()?.status !== 'error'}
        fallback={
          <div class="ura-history-note">
            {t('git.history.detailFailed')}
            <PillButton
              size="xs"
              variant="secondary"
              onClick={() => void props.store.loadDetail(props.oid)}
            >
              {t('git.explorer.retryFolder')}
            </PillButton>
          </div>
        }
      >
        <Show
          when={entry()?.value}
          fallback={<div class="ura-history-files ura-history-skeleton" aria-busy="true" />}
        >
          {(detail) => (
            <>
              <ul class="ura-history-files">
                <For each={detail().files.slice(0, fileLimit())}>
                  {(file) => (
                    <CommitFile
                      store={props.store}
                      oid={props.oid}
                      file={file}
                      onBlame={props.onBlame}
                    />
                  )}
                </For>
              </ul>
              <Show
                when={detail().files.length > fileLimit()}
                fallback={
                  <Show when={detail().truncated}>
                    <p class="ura-history-note">
                      {t('git.history.filesCut', { count: detail().files.length })}
                    </p>
                  </Show>
                }
              >
                <PillButton
                  size="xs"
                  variant="ghost"
                  onClick={() => setFileLimit((n) => n + FILES_STEP * 4)}
                >
                  {t('git.history.moreFiles', { count: detail().files.length - fileLimit() })}
                </PillButton>
              </Show>
            </>
          )}
        </Show>
      </Show>
    </>
  );
}
