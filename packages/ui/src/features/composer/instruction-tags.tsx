/** `@` for subagents and `!` for files while writing instructions in Settings, with the chat's own menu. */
import { createContext, useContext } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { MarkdownAddon, MarkdownEditorApi } from '../../primitives/markdown-editor';
import {
  createMentionProviderRegistry,
  type MentionCandidate,
  type MentionPrefix,
} from '../../registries/mentionRegistry';
import { ComposerTriggerPopover, TRIGGER_MENU_ID, triggerOptionId } from './ComposerTriggerPopover';
import { createComposerTriggerController } from './trigger-controller';

export interface InstructionTagSources {
  /** Subagents that are switched on. */
  readonly agents: () => readonly { readonly id: string; readonly name: string }[];
  /** Whether a project is open in the app, for text that belongs to none. */
  readonly hasProject: () => boolean;
  /** Files of `project` (its folder), or of the project open in the app. */
  readonly searchFiles: (query: string, project?: string) => Promise<readonly string[]>;
}

export const InstructionTagsContext = createContext<InstructionTagSources | null>(null);

const FILE = '!';

/**
 * What to pass as `<MarkdownEditor addon />`; undefined when there is nothing to tag from. Instructions reach agents as
 * plain text, some straight from disk, so a subagent stays `@id` and a file becomes its path in backticks.
 */
export function useInstructionTags(
  project?: () => string,
): ((editor: MarkdownEditorApi) => MarkdownAddon) | undefined {
  const t = usePrimitiveTranslate();
  const sources = useContext(InstructionTagsContext);
  if (!sources) return undefined;
  const row = (
    prefix: MentionPrefix,
    kind: string,
    label: string,
    ref: string,
    detail?: string,
  ): MentionCandidate => ({ id: `${prefix}${label}`, prefix, kind, ref, label, detail });

  const canFind = (): boolean => project !== undefined || sources.hasProject();

  return (editor) => {
    const registry = createMentionProviderRegistry([
      {
        prefix: '@',
        kind: 'agent',
        mode: 'named',
        label: 'Subagents',
        search: () =>
          sources.agents().map(({ id, name }) => ({
            ...row('@', 'agent', name, `@${id}`, `@${id}`),
            id: `@${id}`,
            keyword: id,
          })),
      },
      {
        prefix: FILE,
        kind: 'file',
        mode: 'named',
        label: 'Files',
        search: async (query) =>
          canFind()
            ? (await sources.searchFiles(query, project?.())).map((path) =>
                row(FILE, 'file', path, path),
              )
            : [],
      },
    ]);
    const menu = createComposerTriggerController({
      registry: () => registry,
      text: () => editor.typing().text,
      caret: () => editor.typing().caret,
      excludePrefixes: ['/', '$', '#'],
    });
    const pick = (candidate: MentionCandidate): void => {
      const trigger = menu.active();
      if (!trigger) return;
      const text = candidate.prefix === FILE ? `\`${candidate.ref}\`` : candidate.ref;
      const { text: all, caret } = editor.typing();
      editor.replace(trigger.start, caret, /^\s/.test(all.slice(caret)) ? text : `${text} `);
    };
    return {
      buttons: [
        { token: '@', hint: t('mdEditor.tagAgent') },
        {
          token: FILE,
          get hint() {
            return t(canFind() ? 'mdEditor.tagFile' : 'mdEditor.tagFile.none');
          },
          get disabled() {
            return !canFind();
          },
        },
      ],
      // Longest first, so `@review` never colors only the start of `@reviewer`.
      tokens: () =>
        sources
          .agents()
          .map(({ id }) => `@${id}`)
          .sort((a, b) => b.length - a.length),
      anchorAt: () => menu.active()?.start,
      menu: () =>
        menu.open() ? { id: TRIGGER_MENU_ID, option: triggerOptionId(menu.activeIndex()) } : null,
      onKeyDown: (event) => {
        const result = menu.handleKey(event);
        if (result.type === 'pick') pick(result.candidate);
        return result.type !== 'none';
      },
      view: () => (
        <ComposerTriggerPopover
          open={menu.open()}
          prefix={menu.active()?.prefix ?? null}
          candidates={menu.candidates()}
          activeIndex={menu.activeIndex()}
          placement="down"
          anchorEl={editor.anchor}
          onHover={menu.setActiveIndex}
          onPick={pick}
          onClose={() => menu.dismiss()}
        />
      ),
    };
  };
}
