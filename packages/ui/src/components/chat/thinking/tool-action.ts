import type { HydratedActivity } from '../../../lib/chat-session';

type Tool = Extract<HydratedActivity, { kind: 'tool' }>;

/** What a tool call does, for the words and the icon of its row. */
export type ToolAction =
  | 'read'
  | 'edit'
  | 'write'
  | 'execute'
  | 'searchText'
  | 'findFiles'
  | 'webSearch'
  | 'webPage'
  | 'other';

const WEB_SEARCH = /^(?:google_?)?web[_ ]?search|^search(?:ing|ed)? the web/i;
const WEB_PAGE = /^(?:web[_ ]?fetch|fetch_(?:url|page))(?:\b|_)/i;
const FIND_FILES = /^(?:glob|find|ls|list)(?:\b|_)/i;
const WRITE = /^(?:write|create)(?:\b|_)/i;
/** A bare tool name such as `grep` or `read_file`: it says nothing about this call. */
const TOOL_NAME = /^[a-z][a-z0-9]*(?:[_.-][a-z0-9]+)*$/i;
/** The verb a harness puts before a file or a pattern, which the row says in its own words. */
const LEADING_VERB =
  /^(?:read|write|edit|create|update|search(?:ing|ed)?(?: the web)?(?: for)?|grep|glob|find|list|open|fetch|patch)(?:[_ ]file)?:?\s+/i;

/** Harnesses name their tools freely, so the tool's first title decides where its kind is too wide. */
export function toolAction(tool: Tool): ToolAction {
  const name = tool.title;
  if (tool.toolKind === 'read' || tool.toolKind === 'execute') return tool.toolKind;
  if (tool.toolKind === 'edit') return WRITE.test(name) ? 'write' : 'edit';
  if (WEB_SEARCH.test(name)) return 'webSearch';
  if (WEB_PAGE.test(name) || (tool.toolKind === 'fetch' && tool.urls?.length)) return 'webPage';
  if (tool.toolKind === 'fetch') return tool.query ? 'webSearch' : 'webPage';
  if (tool.toolKind !== 'search') return 'other';
  if (tool.urls?.length) return 'webPage';
  return FIND_FILES.test(name) ? 'findFiles' : 'searchText';
}

/** What a title says about this very call, when the harness sent nothing more exact. */
export function titleTarget(tool: Tool): string | undefined {
  const title = tool.title.trim();
  const rest = title.replace(LEADING_VERB, '').replace(/^[`"']|[`"']$/g, '');
  if (!rest || rest === tool.toolCallId) return undefined;
  // A later title that is one plain word is the pattern or the file; the first one is the tool.
  const isFirst = title === (tool.name ?? title);
  return isFirst && rest === title && TOOL_NAME.test(rest) && !/\.\w+$/.test(rest)
    ? undefined
    : rest;
}

/** `usagii_render_ui` as words; a title that already is a sentence stays as it is. */
export function readableToolName(title: string): {
  readonly text: string;
  readonly isName: boolean;
} {
  const trimmed = title.trim();
  if (!TOOL_NAME.test(trimmed)) return { text: trimmed, isName: false };
  const words = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .toLowerCase();
  return { text: words, isName: true };
}
