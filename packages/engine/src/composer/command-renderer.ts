import {
  type CommandInput,
  commandValues,
  decodeComposerRefArg,
  type EnvelopePillInput,
  encodeComposerRefArg,
  fileRef,
  fileRefPath,
  parseTemplate,
  type SlashCommandDef,
  type Snippet,
  type TemplateNode,
  templateTabStops,
} from '@usagii/shared';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';

/** What one `` !`cmd` `` printed: masked, and cut when it was long. */
export interface CommandOutput {
  readonly text: string;
  readonly tokenCount: number;
}

/** Where a command file gets what it names. */
export interface CommandRenderSources {
  /** A `{{name}}` that is no argument, such as `{{git.branch}}`; `undefined` leaves it as written. */
  readonly contextValue: (name: string) => string | undefined;
  readonly runShell: (command: string) => Promise<CommandOutput>;
  /** What an `@…` or `$…` in the file refers to; `null` when it is just text. */
  readonly attachment: (ref: string) => Promise<EnvelopePillInput | null>;
  readonly snippet: (name: string) => Snippet | undefined;
}

/** A rendered message: its text, and what goes into the envelope ahead of it. */
export interface RenderedCommand {
  readonly prompt: string;
  readonly pills: readonly EnvelopePillInput[];
}

const REF_LABEL_MAX = 120;

/** The chip of one command's output. */
function outputPill(command: string, index: number, output: CommandOutput): EnvelopePillInput {
  const shown = maskSecretsWithPlaceholders(command).text;
  const label = shown.length > REF_LABEL_MAX ? `${shown.slice(0, REF_LABEL_MAX)}…` : shown;
  // Two commands can read the same once cut or masked.
  const id = label === command ? command : `${index + 1}. ${label}`;
  return {
    prefix: '@',
    kind: 'terminal',
    ref: `@terminal:${encodeComposerRefArg(id)}`,
    label,
    content: output.text,
    tokenCount: output.tokenCount,
  };
}

/** The shell commands of a file, each once, in the order they run. */
export function templateShellCommands(nodes: readonly TemplateNode[]): string[] {
  return [...new Set(nodes.flatMap((node) => (node.type === 'shell' ? [node.command] : [])))];
}

/**
 * @primitive renderCommand (a command file → the message it sends)
 * @invariants
 * - The result is a user turn: what the file attaches (`@file`, `$skill`, the output of `` !`cmd` ``) goes into the
 *   envelope ahead of the text. Nothing reaches the system prompt.
 * - The file is read once (`parseTemplate`). Arguments, command output and snippets are put in as they are and are
 *   never read for further tokens; only a snippet's own `{{name}}` places are filled.
 * - Shell commands run one after another, exactly as written in the file.
 * @consumers `registerCommandsFeature`, `packages/engine/test/command-renderer.test.ts`
 */
export async function renderCommand(
  def: Pick<SlashCommandDef, 'template' | 'argumentsSchema'>,
  input: CommandInput,
  sources: CommandRenderSources,
): Promise<RenderedCommand> {
  const nodes = parseTemplate(
    def.template ?? '',
    (def.argumentsSchema ?? []).map(({ name }) => name),
  );
  const argument = commandValues(def, input);
  const value = (name: string): string | undefined => argument(name) ?? sources.contextValue(name);
  const outputs = new Map<string, EnvelopePillInput>();
  for (const [index, command] of templateShellCommands(nodes).entries()) {
    outputs.set(command, outputPill(command, index, await sources.runShell(command)));
  }
  const pills: EnvelopePillInput[] = [];
  let prompt = '';
  for (const node of nodes) {
    if (node.type === 'text') prompt += node.text;
    else if (node.type === 'variable') prompt += value(node.name) ?? node.raw;
    else if (node.type === 'shell') {
      const pill = outputs.get(node.command);
      if (pill) pills.push(pill);
      prompt += pill?.ref ?? node.raw;
    } else if (node.type === 'snippet') {
      const snippet = sources.snippet(node.token.name);
      prompt += snippet ? fillSnippet(snippet.body, value) : node.token.raw;
    } else {
      const found = await sources.attachment(node.token.raw);
      // `@src/a.ts` goes out as `@file:src/a.ts`, the form a sent file is known by later.
      const pill =
        found?.kind === 'file' && fileRefPath(found.ref) === null
          ? { ...found, ref: fileRef(decodeComposerRefArg(found.ref.slice(1))) }
          : found;
      if (pill) pills.push(pill);
      prompt += pill?.ref ?? node.token.raw;
    }
  }
  return { prompt: prompt.trim(), pills };
}

function fillSnippet(body: string, value: (name: string) => string | undefined): string {
  let out = '';
  let from = 0;
  for (const { name, start, end } of templateTabStops(body)) {
    out += body.slice(from, start) + (value(name) ?? body.slice(start, end));
    from = end;
  }
  return out + body.slice(from);
}
