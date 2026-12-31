import { basename } from 'node:path';
import {
  decodeComposerRefArg,
  parseUserTurnEnvelope,
  THREAD_TITLE_MAX_GRAPHEMES,
} from '@usagii/shared';

/**
 * @primitive AutoTitler (`draftThreadTitle`, `refineThreadTitle`, `clampThreadTitle`)
 * @invariants
 * - Pure, synchronous and local: no model call, no I/O, and the prompt sent to the model is never
 *   read back or changed, so provider prompt caches are untouched.
 * - Titles are cut only between graphemes, and between words where the script has them, using
 *   module-level `Intl.Segmenter` instances (Japanese, Chinese and emoji safe).
 * - Work is bounded: at most `HEAD_CHARS + TAIL_CHARS` of a prompt are analysed.
 * - It only proposes titles; `ThreadOpsStore.setThreadTitle` decides whether one may be stored.
 * @consumers `DurableChatService` (`thread.send`, turn end), `packages/engine/test/auto-titler.test.ts`
 */

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Wire limit of a thread title. */
const TITLE_MAX_BYTES = 256;
const HEAD_CHARS = 6_000;
const TAIL_CHARS = 2_000;
const MAX_CANDIDATES = 80;
/** Score from which a sentence alone is a trustworthy title. */
const HIGH_CONFIDENCE_SCORE = 4;

const VERBS =
  'implement|fix|refactor|debug|add|migrate|optimi[sz]e|create|build|update|remove|delete|rename|investigate|write|review|improve|explain|replace|support|convert|move|port|upgrade|document|test|integrate|design|extract|simplify|clean up|set up|find|check|make|change|show|prevent|handle|enable|disable';
const LEADING_VERB_RE = new RegExp(`^(?:${VERBS})\\b`, 'i');
const ANY_VERB_RE = new RegExp(`\\b(?:${VERBS})\\b`, 'gi');
/** Request verbs in Japanese and Chinese; Japanese puts them last, so position is not scored. */
const CJK_VERB_RE =
  /修正|修复|修復|実装|实现|實作|實現|追加|添加|新增|削除|删除|刪除|変更|改善|优化|優化|最適化|重构|重構|リファクタ|移行|迁移|遷移|調査|调试|調試|デバッグ|更新|作成|创建|建立/;

/** Politeness and self-reference before the actual request. */
const OPENER_RE =
  /^(?:(?:hey|hi|hello|ok(?:ay)?|so|please|kindly|now|also|then|and|but)\b[\s,!.:-]*|(?:can|could|would|will) you\b\s*|(?:i(?:'d| would) like(?: you)? to|i (?:want|need)(?: you)? to|we (?:want|need|have) to|let'?s|help me(?: to)?|you (?:should|need to|must)|your task is to)\b\s*)/i;
const PREAMBLE_RE =
  /^(?:currently\b|right now\b|for context\b|some context\b|as (?:background|context)\b|background\b|context\b|so basically\b|basically\b|at the moment\b|we (?:currently )?have\b|there(?:'s| is| are)\b|i(?:'m| am) (?:working|building|using|trying)\b|i was\b|yesterday\b|last (?:week|night|month)\b|現在は|今は|背景|目前|当前|當前)/i;
const BOILERPLATE_RE =
  /^(?:(?:first,?\s+)?(?:please\s+)?(?:read|see|check|follow|review)\b.{0,80}\.md\b|(?:context|background|note|notes|constraints?|requirements?)\s*[::])/i;

const GOAL_WORDS =
  'goals?|tasks?|objectives?|problems?|features?|bugs?|issues?|request|todo|目標|目标|目的|任务|任務|タスク|課題|問題|问题|機能|功能';
const GOAL_HEADING_RE = new RegExp(
  `^#{1,6}\\s*(?:\\d+[.)]\\s*)?(?:the\\s+)?(?:${GOAL_WORDS})\\s*(?:[::—-]\\s*(.*))?$`,
  'i',
);
const GOAL_LABEL_RE = new RegExp(
  `^(?:\\*\\*|__)?(?:${GOAL_WORDS})(?:\\*\\*|__)?\\s*[::](?:\\*\\*|__)?\\s*(.*)$`,
  'i',
);

const PATH_RE = /(?:[\w@.-]+[\\/])+([\w@.-]+\.[A-Za-z]\w{0,7})/g;
const FILE_NAME =
  '[\\w@-]+(?:\\.[\\w@-]+)*\\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|swift|rb|php|cs|cpp|css|html|json|toml|ya?ml|md|sql|sh|vue|svelte)';
const IDENTIFIER_RE = new RegExp(
  `(?<![\\w.])(?:${FILE_NAME}|[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+|[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*)+)(?![\\w])`,
  'g',
);

/** Lines of pasted data (JSON, logs, stack frames, tables, rules), never prose. */
const DUMP_LINE_RE =
  /^\s*(?:[{}[\]](?:.*[{}[\],])?$|"[^"]{1,80}"\s*:|\[?\d{4}-\d\d-\d\d[T ]\d\d:|\[?\d\d:\d\d:\d\d|\[?(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL)\]?[\s:]|at \S.*[:(]|[-=*_|+~]{3,}\s*$|\||[$>]\s)/;

/** Words that carry no subject on their own: a prompt made only of these is "vague". */
const VAGUE_WORDS = new Set(
  'a an the this that these those it its is are was be do does did not no in on at of for from to with and or my our your me i we you what whats why how where when who wrong broken happening going up error errors issue issues problem problems bug bugs please pls help here there thing things stuff now all same again just also can could would hey hi hello thanks look into at get got rid out file files code 这个 這個 这 這 これ この 帮我 幫我 请 請 を の て ください して'.split(
    ' ',
  ),
);
/** Never left dangling at the end of a cut title. */
const TRAILING_WORD_RE =
  /\s+(?:a|an|the|and|or|of|for|to|in|on|at|with|by|from|into|plus|as|that|which|when|so|but|is|are|if|then|via)$/i;

export type TitleConfidence = 'high' | 'low';

export interface ThreadTitleDraft {
  readonly title: string;
  readonly confidence: TitleConfidence;
}

function isCjk(ch: string | undefined): boolean {
  return (
    ch !== undefined &&
    /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef\u3000-\u303f]/.test(ch)
  );
}

function trimTitleEnd(text: string): string {
  let out = text.trim();
  for (;;) {
    const next = out
      .replace(/[\s,;:.!、。,.;:!—–\-/&+([{「『“"'`]+$/u, '')
      .replace(TRAILING_WORD_RE, '');
    if (next === out) return out;
    out = next;
  }
}

/** Cuts `text` to `maxGraphemes` (and the wire byte limit) on a word boundary where possible. */
export function clampThreadTitle(text: string, maxGraphemes = THREAD_TITLE_MAX_GRAPHEMES): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  let count = 0;
  let bytes = 0;
  let end = flat.length;
  for (const { segment, index } of graphemes.segment(flat)) {
    bytes += Buffer.byteLength(segment, 'utf8');
    if (count >= maxGraphemes || bytes > TITLE_MAX_BYTES) {
      end = index;
      break;
    }
    count += 1;
  }
  if (end === flat.length) return flat.replace(/[\s,;:.、。,;:]+$/u, '');
  let cut = 0;
  for (const { index } of words.segment(flat.slice(0, end + 64))) {
    if (index > end) break;
    const before = flat[index - 1];
    const after = flat[index];
    // Identifiers such as `auto-titler.ts` are several segments: only break at a space or in CJK.
    if (before === ' ' || after === ' ' || isCjk(before) || isCjk(after)) cut = index;
  }
  const hard = flat.slice(0, end);
  return trimTitleEnd(cut > 0 ? flat.slice(0, cut) : hard) || hard;
}

function capitalize(text: string): string {
  // Identifiers keep their case: `useThing`, `auth.ts`.
  const first = text.split(/\s/, 1)[0] ?? '';
  return /^[a-z]+[,:]?$/.test(first) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function stripOpeners(text: string): string {
  let out = text.trim();
  for (let i = 0; i < 6; i += 1) {
    const next = out.replace(OPENER_RE, '').trim();
    if (next === out || next === '') break;
    out = next;
  }
  return out;
}

/** Removes pasted data and markup, keeping prose and inline identifiers. */
function cleanLines(prompt: string): string[] {
  const bounded =
    prompt.length > HEAD_CHARS + TAIL_CHARS
      ? `${prompt.slice(0, HEAD_CHARS)}\n${prompt.slice(-TAIL_CHARS)}`
      : prompt;
  const out: string[] = [];
  let fence: string | null = null;
  for (const raw of bounded.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (mark) {
      if (fence === null) fence = mark.charAt(0);
      else if (fence === mark.charAt(0)) fence = null;
      continue;
    }
    if (fence !== null || DUMP_LINE_RE.test(raw)) continue;
    const line = raw
      .replace(/!?\[([^\]\n]{0,200})\]\([^)\s]{0,2000}\)/g, '$1')
      .replace(/\bhttps?:\/\/\S+/g, '')
      // Raw mention refs (`@file:src/a.ts`; `!file:…` in older chats): the envelope already names them.
      .replace(/(^|\s)[!@$#][a-z]+:\S+/g, '$1')
      .replace(
        /(^|\s)[@!](?:diff|staged|errors|terminal|runtime|browser|checklist|pinned)\b/g,
        '$1',
      )
      .replace(/\[(?:image|issue|pr|file|session|browser)[ :][^\]\n]{0,200}\]/g, '')
      .replace(/`+([^`\n]+)`+/g, '$1')
      .replace(PATH_RE, '$1')
      .replace(/\*\*|__/g, '');
    out.push(line);
  }
  return out;
}

const stripListMarker = (line: string): string =>
  line
    .replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+/, '')
    .replace(/^#{1,6}\s*/, '')
    .trim();

function graphemeLength(text: string): number {
  let n = 0;
  for (const _ of graphemes.segment(text)) n += 1;
  return n;
}

function firstSentence(text: string): string {
  for (const { segment } of sentences.segment(text)) {
    if (segment.trim()) return segment.trim();
  }
  return text.trim();
}

/** Priority 1: the text under an explicit goal heading or label. */
function goalSection(lines: readonly string[]): string | null {
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    const match = GOAL_HEADING_RE.exec(line) ?? GOAL_LABEL_RE.exec(line);
    if (!match) continue;
    const inline = match[1]?.trim();
    if (inline) return firstSentence(inline);
    for (const next of lines.slice(i + 1, i + 12)) {
      const body = stripListMarker(next);
      if (!body || BOILERPLATE_RE.test(body)) continue;
      if (/^\s*#{1,6}\s/.test(next)) break;
      return firstSentence(body);
    }
  }
  return null;
}

function contentWords(text: string): string[] {
  const out: string[] = [];
  for (const { segment, isWordLike } of words.segment(text)) {
    if (!isWordLike) continue;
    const word = segment.toLowerCase().replace(/['’]/g, '');
    if (VAGUE_WORDS.has(word) || LEADING_VERB_RE.test(word) || CJK_VERB_RE.test(word)) continue;
    out.push(word);
  }
  return out;
}

const identifiersIn = (text: string): string[] => text.match(IDENTIFIER_RE) ?? [];

function leadingVerb(text: string): string | null {
  return LEADING_VERB_RE.exec(stripOpeners(text))?.[0] ?? null;
}

/** Priority 2: names a short prompt after what is attached to it. */
function attachmentTitle(
  text: string,
  refs: ReturnType<typeof parseUserTurnEnvelope>['refs'],
): string | null {
  // An annotation is labelled `Button · "Fix padding"`: the note is the request.
  const note = refs.find((ref) => ref.kind === 'browser')?.label?.match(/ · "(.+)"$/)?.[1];
  if (note) return capitalize(note);
  const targets = refs.flatMap((ref) => {
    const arg = decodeComposerRefArg(ref.ref.slice(ref.ref.indexOf(':') + 1));
    const hasArg = ref.ref.includes(':');
    if (ref.kind === 'errors') {
      // Chip refs read `TypeError in auth.ts:42`; the line number is noise in a title.
      return [{ rank: 0, verb: 'Fix', target: hasArg ? arg.replace(/:\d+$/, '') : 'errors' }];
    }
    if (ref.kind === 'file' || ref.kind === 'symbol' || ref.kind === 'folder') {
      const name = basename((ref.label || arg).replaceAll('\\', '/'));
      return name ? [{ rank: 1, verb: 'Review', target: name }] : [];
    }
    if (ref.kind === 'diff' || ref.kind === 'staged') {
      return [{ rank: 2, verb: 'Review', target: ref.kind === 'diff' ? 'diff' : 'staged changes' }];
    }
    if (ref.kind === 'command' || ref.kind === 'workflow') {
      return [{ rank: 3, verb: 'Run', target: ref.label || arg }];
    }
    return [];
  });
  const anchor = targets.sort((a, b) => a.rank - b.rank)[0];
  if (!anchor) return null;
  return capitalize(`${leadingVerb(text) ?? anchor.verb} ${anchor.target}`);
}

interface Candidate {
  readonly text: string;
  readonly score: number;
}

/** The request inside "currently X, can you fix Y": what follows the last request marker. */
function requestClause(sentence: string): string {
  const marker =
    /(?:\b(?:can|could|would) you(?: please)?|\bplease|\bi (?:want|need) (?:you )?to|\bwe (?:want|need) to|\bso let'?s)\s+/gi;
  let clause = sentence;
  for (const match of sentence.matchAll(marker)) {
    const rest = sentence.slice(match.index + match[0].length);
    if (LEADING_VERB_RE.test(rest)) clause = rest;
  }
  return clause;
}

function scoreSentence(raw: string, index: number, total: number): Candidate {
  const clause = requestClause(raw);
  const text = stripOpeners(clause);
  const length = graphemeLength(text);
  let score = 0;
  if (LEADING_VERB_RE.test(text)) score += 5;
  else if (CJK_VERB_RE.test(text)) score += 4;
  else if (text.search(ANY_VERB_RE) >= 0) score += 1;
  if (/[??]\s*$/.test(raw)) score += index >= total - 2 ? 4 : 1;
  score += Math.min(2, identifiersIn(text).length) * 1.5;
  if (BOILERPLATE_RE.test(raw.trim())) score -= 8;
  else if (clause === raw && PREAMBLE_RE.test(stripOpeners(raw))) score -= 4;
  if (contentWords(text).length === 0) score -= 4;
  if (length > 160) score -= 3;
  return { text, score };
}

/** Last resort for dense text: the dominant action verb plus the two most used identifiers. */
function denseTitle(text: string): string | null {
  const byCount = (items: readonly string[]): string[] => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([item]) => item);
  };
  const names = byCount(identifiersIn(text)).slice(0, 2);
  if (names.length === 0) return null;
  const verb = byCount((text.match(ANY_VERB_RE) ?? []).map((v) => v.toLowerCase()))[0];
  return capitalize(`${verb ?? 'update'} ${names.join(' and ')}`);
}

/**
 * Phase 1: a title for the first prompt of a thread, or `null` when it holds nothing to name.
 * `submitted` is the turn text as sent, including any user turn envelope.
 */
export function draftThreadTitle(submitted: string): ThreadTitleDraft | null {
  const envelope = parseUserTurnEnvelope(submitted);
  const lines = cleanLines(envelope.prompt);
  const finish = (text: string, confidence: TitleConfidence): ThreadTitleDraft | null => {
    const title = clampThreadTitle(capitalize(stripOpeners(text)));
    return title ? { title, confidence } : null;
  };

  const goal = goalSection(lines);
  if (goal) return finish(goal, 'high');

  const text = lines.map(stripListMarker).filter(Boolean).join('\n').trim();
  if (contentWords(text).length === 0 && identifiersIn(text).length === 0) {
    const anchored = attachmentTitle(text, envelope.refs);
    if (anchored) return finish(anchored, 'high');
  }
  if (!text) return null;

  const parts: string[] = [];
  for (const line of text.split('\n')) {
    for (const { segment } of sentences.segment(line)) {
      if (segment.trim()) parts.push(segment.trim());
    }
  }
  // Keep both ends: the request is usually the first or the last thing said.
  const kept =
    parts.length > MAX_CANDIDATES
      ? [...parts.slice(0, MAX_CANDIDATES / 2), ...parts.slice(-MAX_CANDIDATES / 2)]
      : parts;
  let best: Candidate | null = null;
  kept.forEach((part, index) => {
    const candidate = scoreSentence(part, index, kept.length);
    if (!best || candidate.score > best.score) best = candidate;
  });
  const winner = best as Candidate | null;
  if (!winner) return null;
  if (winner.score >= HIGH_CONFIDENCE_SCORE) return finish(winner.text, 'high');
  if (graphemeLength(text) > 160) {
    const dense = denseTitle(text);
    if (dense) return finish(dense, 'low');
  }
  // A short phrase that already names its subject ("Login page contrast") is a fine title.
  const complete =
    kept.length === 1 &&
    contentWords(winner.text).length >= 3 &&
    graphemeLength(winner.text) <= THREAD_TITLE_MAX_GRAPHEMES;
  return finish(winner.text, complete ? 'high' : 'low');
}

const GENERIC_HEADING_RE =
  /^(?:summary|overview|plan|changes?|results?|analysis|answer|solution|introduction|next steps?|steps?|notes?|conclusion|findings|what (?:i|changed)|tl;?dr|概要|まとめ|計画|变更|變更|总结|總結|摘要)\b/i;

/** The first specific `##` heading of an answer, outside code fences. */
function firstHeading(answer: string): string | null {
  for (const line of cleanLines(answer.slice(0, HEAD_CHARS))) {
    const heading = /^##\s+(.+?)\s*#*$/.exec(line.trim())?.[1]?.trim();
    if (!heading || GENERIC_HEADING_RE.test(heading) || contentWords(heading).length === 0)
      continue;
    return heading;
  }
  return null;
}

/**
 * Phase 2: a better title for a low-confidence draft from what the first turn produced. Returns
 * `null` when no signal is specific enough, which keeps the draft.
 */
export function refineThreadTitle(signals: {
  readonly firstChecklistItem?: string | null;
  /** First file the turn edited, with its only top-level symbol when there is exactly one. */
  readonly editedFile?: { readonly path: string; readonly symbol?: string | null } | null;
  readonly assistantText?: string;
}): string | null {
  const item = signals.firstChecklistItem ? cleanLines(signals.firstChecklistItem).join(' ') : '';
  if (item.trim()) return clampThreadTitle(capitalize(item.trim()));
  if (signals.editedFile) {
    const file = basename(signals.editedFile.path.replaceAll('\\', '/'));
    const { symbol } = signals.editedFile;
    if (file) return clampThreadTitle(symbol ? `Update ${symbol} in ${file}` : `Update ${file}`);
  }
  const heading = firstHeading(signals.assistantText ?? '');
  return heading ? clampThreadTitle(capitalize(heading)) : null;
}
