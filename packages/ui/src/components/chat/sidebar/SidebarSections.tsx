import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { DashedOutline } from '../../../primitives/display/DashedOutline';
import { Archive2, ChevronRight, PenLine, Pin, Plus } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';

/** The Pinned section: every pinned session, above the projects. */
export function PinnedSection(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const bodyId = createUniqueId();
  return (
    <div class="ura-sidebar-group">
      <button
        type="button"
        aria-expanded={props.open ? 'true' : 'false'}
        aria-controls={bodyId}
        onClick={() => props.onToggle()}
        class="ura-sidebar-group-header ura-sidebar-pinned-header"
      >
        <span class="ura-sidebar-swap" aria-hidden="true">
          <Pin class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
          <ChevronRight
            class="ura-sidebar-swap-hover ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
            data-open={props.open ? 'true' : undefined}
          />
        </span>
        <span class="truncate">{t('chat.threads.section.pinned')}</span>
      </button>
      <Collapse id={bodyId} open={props.open}>
        <div class="ura-sidebar-group-body">{props.children}</div>
      </Collapse>
    </div>
  );
}

export interface WorkspaceSectionProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  /** False while archived or done sessions show, which start no session. */
  readonly canCreate: boolean;
  readonly hasContent: boolean;
  readonly onCreate: () => void;
  readonly children: JSX.Element;
}

/** Sessions in no project, under the same header as a project's, with a + that starts one. */
export function WorkspaceSection(props: WorkspaceSectionProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const bodyId = createUniqueId();
  const newLabel = (): string =>
    t('chat.threads.newInProject', { project: t('chat.threads.chatGroup') });
  return (
    <div class="ura-sidebar-group" data-sb-loose>
      <div class="ura-sidebar-group-header ura-sidebar-project-header">
        <button
          type="button"
          aria-label={t('chat.threads.chatGroup')}
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={bodyId}
          data-icon-size="14"
          onClick={() => props.onToggle()}
          class="ura-sidebar-group-toggle ura-icon-pressable"
        >
          <span class="ura-sidebar-swap" aria-hidden="true">
            <Archive2 class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
            <ChevronRight
              class="ura-sidebar-swap-hover ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
              data-open={props.open ? 'true' : undefined}
            />
          </span>
        </button>
        <button
          type="button"
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={bodyId}
          onClick={() => props.onToggle()}
          class="ura-sidebar-group-name flex-1 min-w-0 inline-flex items-center border-0 bg-transparent p-0 text-left text-caption font-label cursor-pointer"
        >
          <span class="truncate">{t('chat.threads.chatGroup')}</span>
        </button>
        <Show when={props.canCreate}>
          <div class="ura-sidebar-group-trail">
            <div class="ura-sidebar-project-actions">
              <button
                type="button"
                aria-label={newLabel()}
                title={newLabel()}
                data-icon-size="14"
                onClick={() => props.onCreate()}
                class="ura-sidebar-group-action ura-icon-pressable"
              >
                <Plus class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </div>
        </Show>
      </div>
      <Collapse id={bodyId} open={props.open}>
        <div class="ura-sidebar-group-body">
          <Show
            when={props.hasContent}
            fallback={
              <button
                type="button"
                data-sidebar-new-row="true"
                title={t('chat.threads.empty')}
                onClick={() => props.onCreate()}
                class="ura-sidebar-new-row"
              >
                <DashedOutline />
                <PenLine class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span class="truncate">{newLabel()}</span>
              </button>
            }
          >
            {props.children}
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
