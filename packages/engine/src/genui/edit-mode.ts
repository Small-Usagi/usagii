/**
 * @primitive Cache-safe GenUI editMode target resolver & dynamic turn-tail builder (engine service).
 * @invariants
 * - Never mutates the static system prompt prefix (`compileGenUiCatalogBundle` / `assembleStaticSystemPrefix`);
 *   all `editMode` instructions, target OpenUI Lang source, and on-demand `Mock*` schemas are emitted
 *   exclusively into the dynamic turn-level context tail (`uiAnswerDelta`).
 * - Primary target resolution: explicit `editTargetBlockId` or quoted `[Ref: ... (#blockId)]` header.
 * - Secondary target resolution: implicit targeting ONLY when the immediately preceding assistant turn
 *   contains an OpenUI block AND the user prompt clearly asks to modify/swap/restyle that shown UI/mock
 *   (never hijacking workspace file or code edit requests).
 * - Security & subagent guards: always returns `null` in subagents (`isSubagent: true`); scrubs any
 *   credential-like tokens or `SecretInput` sensitive payloads before injecting OpenUI source.
 * @consumers `DurableChatService`, `packages/engine/test/`
 */
import { compileMockCatalogTail, detectMockIntent } from './mock-catalog';

export interface ResolvedOpenUiBlock {
  readonly blockId: string;
  readonly turnId: string;
  readonly source: string;
}

export interface ResolveEditTargetInput {
  readonly prompt: string;
  readonly explicitEditTargetBlockId?: string | null;
  readonly isSubagent?: boolean;
  readonly lookupBlockById: (blockId: string) => ResolvedOpenUiBlock | null;
  readonly lookupLatestPreviousTurnBlock: () => ResolvedOpenUiBlock | null;
}

export interface GenUiTurnEditPlan {
  readonly editTarget: ResolvedOpenUiBlock | null;
  readonly includeMockCatalog: boolean;
  readonly dynamicTail: string | null;
}

/** Matches `[Ref: Chart — Revenue (#genui-turn1-1)]` headers emitted by `formatQuotedReferencesForPrompt`. */
const QUOTED_BLOCK_REF_RE = /\[Ref:[^\]]*?\(#([A-Za-z0-9_.:-]+)\)\]/g;

/** Extracts all explicitly quoted GenUI `blockId` values from a prompt preamble. */
export function extractQuotedBlockIds(prompt: string): readonly string[] {
  const ids: string[] = [];
  QUOTED_BLOCK_REF_RE.lastIndex = 0;
  for (let m = QUOTED_BLOCK_REF_RE.exec(prompt); m !== null; m = QUOTED_BLOCK_REF_RE.exec(prompt)) {
    const id = m[1]?.trim();
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/** Patterns indicating the user is asking about workspace files, code, or tooling — never hijack. */
const WORKSPACE_OR_CODE_RE =
  /(?:\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|css|scss|html|md|rs|py|go|java|toml|yaml|yml|sql|sh)\b|(?:^|\s)(?:packages|src|src-tauri|scripts|docs|tests?)\/|```(?!openui)|(?:\b(?:refactor|compile|typecheck|unit\s+test|git\s+(?:diff|commit|push|branch)|pull\s+request|function|class|interface|endpoint|migration|file|repo|codebase)\b))/i;

/** Patterns indicating the user clearly wants to modify, swap, or restyle the shown UI/mock. */
const IMPLICIT_UI_EDIT_RE =
  /\b(?:change|switch|convert|turn|swap|replace|update|edit|modify|restyle|style|make|add|remove|delete|rename|sort|hide|show|toggle|set)\b[\s\S]{0,80}\b(?:chart|bar\s*chart|line\s*chart|donut|radar|table|column|row|form|field|tab|tabs|card|cards|widget|block|mock|mockup|preview|canvas|button|sidebar|nav|accent|color|colour|theme|dark\s*mode|light\s*mode|density|compact|spacious|striped|bordered|tone|variant|radius|font|title|label|header|it\s+(?:to|a|into|dark|light|compact|striped|bordered|blue|green|red|purple|amber|more|less))\b/i;

/**
 * Returns true only when `prompt` clearly asks to modify, swap, or restyle a shown UI block/mock
 * and does NOT reference workspace files, source paths, or code changes.
 */
export function isImplicitUiEditPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 600) return false;
  if (WORKSPACE_OR_CODE_RE.test(trimmed)) return false;
  return IMPLICIT_UI_EDIT_RE.test(trimmed);
}

const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g;
const SECRET_KV_RE =
  /((?:api[_-]?key|secret|token|password|passwd|private[_-]?key|ephemeralValue)\s*[:=]\s*["'])([^"']{4,})(["'])/gi;
const SECRET_INPUT_CALL_RE = /\bSecretInput\s*\(/;

/**
 * Redacts credential-like literals and scrubs sensitive `SecretInput` values before placing
 * existing OpenUI Lang source into the dynamic `editMode` turn tail.
 */
export function sanitizeOpenUiSourceForEditContext(source: string): string {
  let cleaned = source.replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]');
  cleaned = cleaned.replace(SECRET_KV_RE, '$1[REDACTED_SECRET]$3');
  if (SECRET_INPUT_CALL_RE.test(cleaned)) {
    cleaned = cleaned.replace(/(placeholder\s*[:=]\s*["'])([^"']*)(["'])/gi, '$1[REDACTED]$3');
  }
  return cleaned;
}

const TIMELINE_STYLE_HINTS =
  'Optional timeline styling props (scoped inside `.genui-block-content`, never affecting app chrome): `accent` (#hex/rgb/hsl), `tone` (neutral|accent|info|success|warning|error), `variant` (default|subtle|elevated|outline), `density` (compact|comfortable|spacious), `striped` (boolean), `bordered` (boolean).';

/**
 * Resolves the target OpenUI block (if any), whether to expose the on-demand `Mock*` catalog,
 * and builds the dynamic turn-level tail string (or `null`) without touching the static prompt prefix.
 */
export function buildGenUiTurnEditPlan(input: ResolveEditTargetInput): GenUiTurnEditPlan {
  if (input.isSubagent) {
    return { editTarget: null, includeMockCatalog: false, dynamicTail: null };
  }

  let editTarget: ResolvedOpenUiBlock | null = null;

  // Primary path: explicit editTargetBlockId or quoted `[Ref: ... (#blockId)]` in prompt.
  const explicitId =
    input.explicitEditTargetBlockId?.trim() || extractQuotedBlockIds(input.prompt)[0];
  if (explicitId) {
    editTarget = input.lookupBlockById(explicitId);
  } else if (isImplicitUiEditPrompt(input.prompt)) {
    // Secondary path: immediately preceding assistant turn's OpenUI block.
    editTarget = input.lookupLatestPreviousTurnBlock();
  }

  const includeMockCatalog = detectMockIntent(input.prompt, editTarget?.source ?? null);
  const sections: string[] = [];

  if (editTarget) {
    const safeSource = sanitizeOpenUiSourceForEditContext(editTarget.source);
    sections.push(
      [
        `<genui_edit_mode target_block_id="${editTarget.blockId}">`,
        'You are editing an existing OpenUI block in-place via `mergeStatements`.',
        'Emit ONLY the added or modified OpenUI Lang statements inside a single ```openui fence (assign `id = null` to remove a statement). Keep unchanged statement IDs and `root` valid so existing live state (`$variables`, active tabs, inputs) is preserved.',
        TIMELINE_STYLE_HINTS,
        'Current OpenUI Lang source:',
        '```openui',
        safeSource,
        '```',
        '</genui_edit_mode>',
      ].join('\n'),
    );
  }

  if (includeMockCatalog) {
    sections.push(compileMockCatalogTail());
  }

  return {
    editTarget,
    includeMockCatalog,
    dynamicTail: sections.length > 0 ? sections.join('\n\n') : null,
  };
}
