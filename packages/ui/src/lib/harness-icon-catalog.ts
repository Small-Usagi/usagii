import { ICON_MANIFEST } from '../assets/provider-icons/manifest';
import { PROVIDER_ICON_CATALOG, resolveBrandIconTint } from './provider-icon-catalog';

export type HarnessGlyphKind =
  | 'code'
  | 'zap'
  | 'terminal'
  | 'sparkles'
  | 'compass'
  | 'layers'
  | 'cpu';

export interface HarnessIconSpec {
  /** Bundled vendor SVG file name inside `src/assets/provider-icons/` when a real brand mark applies. */
  readonly assetPath?: string;
  /** Lucide fallback glyph when no vendor SVG applies (`direct`, `custom:*`, unknown). */
  readonly glyph?: HarnessGlyphKind;
  /** Brand tint `#rrggbb` or CSS variable token. */
  readonly tint: string;
}

const HARNESS_MANIFEST_ENTRIES = ICON_MANIFEST.filter((entry) => entry.kind === 'harness');

/**
 * Real monochrome vendor SVG marks for built-in harnesses, derived from the harness entries of
 * `assets/provider-icons/manifest.ts` (harnesses without a mark fall back to `DEFAULT_SPEC`). Kept
 * separate from `PROVIDER_ICON_CATALOG` so the provider catalog preserves exact 1:1 parity with
 * `BUILTIN_PROVIDERS`.
 */
export const HARNESS_ICON_CATALOG: Readonly<Record<string, HarnessIconSpec>> = Object.fromEntries(
  HARNESS_MANIFEST_ENTRIES.map((entry) => [entry.id, { assetPath: entry.file, tint: entry.tint }]),
);

const HARNESS_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
  HARNESS_MANIFEST_ENTRIES.flatMap((entry) =>
    (entry.aliases ?? []).map((alias) => [alias, entry.id] as const),
  ),
);

const OPENROUTER_ICON = PROVIDER_ICON_CATALOG.openrouter;

const EXTRA_HARNESS_ICONS: Readonly<Record<string, HarnessIconSpec>> = {
  ...(OPENROUTER_ICON
    ? { openrouter: { assetPath: OPENROUTER_ICON.assetPath, tint: OPENROUTER_ICON.tint } }
    : {}),
  direct: { glyph: 'zap', tint: 'var(--ura-fg-primary)' },
  'direct-api': { glyph: 'zap', tint: 'var(--ura-fg-primary)' },
  api: { glyph: 'zap', tint: 'var(--ura-fg-primary)' },
};

const DEFAULT_SPEC: HarnessIconSpec = { glyph: 'terminal', tint: 'var(--ura-fg-secondary)' };

export function canonicalHarnessIconId(harnessId: string): string {
  const key = harnessId.toLowerCase();
  return Object.hasOwn(HARNESS_ALIASES, key) ? (HARNESS_ALIASES[key] ?? key) : key;
}

export function getHarnessIconSpec(harnessId: string): HarnessIconSpec {
  const key = canonicalHarnessIconId(harnessId);
  if (Object.hasOwn(HARNESS_ICON_CATALOG, key)) {
    return HARNESS_ICON_CATALOG[key] ?? DEFAULT_SPEC;
  }
  if (Object.hasOwn(EXTRA_HARNESS_ICONS, key)) {
    return EXTRA_HARNESS_ICONS[key] ?? DEFAULT_SPEC;
  }
  return DEFAULT_SPEC;
}

export function harnessIconTint(spec: HarnessIconSpec): string {
  return spec.tint.startsWith('var(') ? spec.tint : resolveBrandIconTint(spec.tint);
}

/**
 * Official install & sign-in CLI commands launched in Usagii's terminal when the user clicks Install / Connect.
 * Settings installs harnesses in the engine (`HarnessInstaller`) and uses `install` only for the ones that can't be
 * installed that way.
 * An ACP adapter's install also installs the vendor CLI its Connect command runs: a global npm
 * install links only a package's own bins, so the adapter alone leaves `claude` / `codex` / `pi`
 * off PATH.
 */
export interface HarnessCliCommands {
  readonly install?: string;
  readonly connect?: string;
  /** Signs the harness out; only for CLIs that document it. */
  readonly disconnect?: string;
}

/** Works from every Windows shell, so it has no `$` or double quotes inside. */
function inPowerShell(script: string, options = ''): string {
  return `powershell -NoProfile ${options}-Command "${script}"`;
}

/** Usagii's terminals keep the PATH Usagii started with, which misses a program installed since. */
const NEW_PATH = `Set-Item Env:Path (${['Process', 'Machine', 'User']
  .map((place) => `[Environment]::GetEnvironmentVariable('Path','${place}')`)
  .join(', ')} -join ';')`;

const HARNESS_CLI_COMMANDS: Readonly<Record<string, HarnessCliCommands>> = {
  'claude-code': {
    install: 'npm install -g @agentclientprotocol/claude-agent-acp @anthropic-ai/claude-code',
    connect: 'claude auth login',
    disconnect: 'claude auth logout',
  },
  codex: {
    install: 'npm install -g @agentclientprotocol/codex-acp @openai/codex',
    connect: 'codex login',
    disconnect: 'codex logout',
  },
  'gemini-cli': {
    install: 'npm install -g @google/gemini-cli',
    connect: 'gemini',
  },
  opencode: {
    install: 'npm install -g opencode-ai',
    connect: 'opencode auth login',
  },
  'copilot-cli': {
    install: 'npm install -g @github/copilot',
    connect: 'copilot login',
  },
  pi: {
    install: 'npm install -g @spacering/pi-acp @earendil-works/pi-coding-agent',
    connect: 'pi',
  },
  'oh-my-pi': {
    install: 'npm install -g @oh-my-pi/pi-coding-agent',
    connect: 'omp',
  },
  jouzu: {
    install: 'npm install -g jouzu',
    connect: 'jouzu',
  },
  crush: {
    install: 'npm install -g @charmland/crush',
    connect: 'crush',
  },
  typo: {
    install: 'npm install -g free-typo-code',
    connect: 'typo',
  },
  'step-code': {
    install: inPowerShell(
      `irm 'https://static-openapi.stepfun.com/stepcode/install.ps1' | iex; ${NEW_PATH}; step login`,
    ),
    connect: inPowerShell(`${NEW_PATH}; step login`),
    disconnect: inPowerShell(`${NEW_PATH}; step logout`),
  },
  'cursor-agent': {
    connect: 'cursor-agent login',
  },
  antigravity: {
    connect: 'agy auth login',
  },
  'command-code': {
    install: 'npm install -g command-code',
    connect: 'command-code login',
  },
  'grok-build': {
    connect: 'grok login',
  },
  'kimi-code': {
    connect: 'kimi login',
  },
  'qwen-code': {
    install: 'npm install -g @qwen-code/qwen-code',
    connect: 'qwen',
  },
  goose: {
    connect: 'goose configure',
  },
  hermes: {
    // Its installer ends with Hermes's own setup, where a provider and model are picked.
    install: inPowerShell(`iex (irm 'https://hermesagent.com/install.ps1')`),
    connect: inPowerShell(`${NEW_PATH}; hermes model`),
  },
  aider: {
    // Aider's own two ways: uv when the user has it, else its installer, which brings uv along.
    install: inPowerShell(
      `${NEW_PATH}; if (Get-Command uv -ErrorAction SilentlyContinue) { uv tool install --force --python python3.12 --with pip aider-chat@latest } else { irm 'https://aider.chat/install.ps1' | iex }`,
      '-ExecutionPolicy ByPass ',
    ),
  },
  'codebuddy-code': {
    install: 'npm install -g @tencent-ai/codebuddy-code',
    connect: 'codebuddy',
  },
  'factory-droid': {
    install: 'npm install -g droid',
    connect: 'droid',
  },
  'mistral-vibe': {
    install: 'uv tool install --python 3.14 mistral-vibe',
    connect: 'vibe',
  },
  kilo: {
    install: 'npm install -g @kilocode/cli',
    connect: 'kilo auth login',
  },
  cline: {
    install: 'npm install -g cline',
    connect: 'cline auth',
  },
  'kiro-cli': {
    // Its script stops here when it fails, so the sign-in only opens after it worked.
    install: inPowerShell(
      `irm 'https://cli.kiro.dev/install.ps1' | iex; ${NEW_PATH}; kiro-cli login`,
    ),
    connect: inPowerShell(`${NEW_PATH}; kiro-cli login`),
    disconnect: inPowerShell(`${NEW_PATH}; kiro-cli logout`),
  },
  amp: {
    // The adapter drives the Amp CLI, which must also be installed and signed in.
    install: 'npm install -g @sourcegraph/amp amp-acp',
    connect: 'amp login',
  },
  qoder: {
    install: 'npm install -g @qoder-ai/qodercli',
    connect: 'qodercli login',
  },
  devin: {
    install: 'npm install -g devin',
    connect: 'devin auth login',
    disconnect: 'devin auth logout',
  },
  auggie: {
    install: 'npm install -g @augmentcode/auggie',
    connect: 'auggie auth login',
    disconnect: 'auggie auth logout',
  },
  junie: {
    // No install: its npm package doesn't support Windows.
    connect: 'junie',
  },
  blackbox: {
    install: 'npm install -g @blackbox_ai/blackbox-cli',
    connect: 'blackbox configure',
  },
  'deepseek-harness': {
    install: 'npm install -g @deepseek-ai/dsh',
    // Opens its settings page, where the DeepSeek key is entered.
    connect: 'dsh web',
  },
  'mimo-code': {
    connect: 'mimo auth login',
  },
  fx: {
    // Installed only inside WSL (`WSL_INSTALLS`).
    connect: 'fx login',
  },
  perch: {
    install: 'npm install -g perchai-cli',
    connect: 'perch login',
    disconnect: 'perch logout',
  },
  'muse-code': {
    connect: 'muse',
  },
  autohand: {
    connect: 'autohand --login',
  },
  // The next ones have no `connect`: they use a key from Settings > Providers.
  'glm-acp-agent': {
    install: 'npm install -g glm-acp-agent',
  },
  'minimax-code': {
    install: 'npm install -g @minimax-ai/code-acp',
  },
  bob: {
    install: 'npm install -g @ibm/bob',
  },
  deepagents: {
    // Its vendor libraries have to be next to it.
    install: 'npm install -g deepagents-acp @langchain/anthropic @langchain/openai',
  },
};

/**
 * The vendors' own Linux installers, for harnesses without an npm package that brings the ACP program or whose vendor
 * recommends this one. The others use the npm command above.
 */
const WSL_INSTALLS: Readonly<Record<string, string>> = {
  'cursor-agent': 'curl -fsS https://cursor.com/install | bash',
  antigravity: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  'grok-build': 'curl -fsSL https://x.ai/cli/install.sh | bash',
  'kimi-code': 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
  goose:
    'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash',
  hermes: 'curl -fsSL https://hermesagent.com/install.sh | bash',
  'mistral-vibe': 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
  'kiro-cli': 'curl -fsSL https://cli.kiro.dev/install | bash',
  'step-code': 'curl -fsSL https://static-openapi.stepfun.com/stepcode/install.sh | bash',
  junie: 'curl -fsSL https://junie.jetbrains.com/install.sh | bash',
  'mimo-code': 'curl -fsSL https://mimo.xiaomi.com/install | bash',
  fx: 'curl -fsSL https://fx.sh/setup.sh | bash',
  'muse-code': 'curl -fsSL https://dev.meta.ai/install.sh | bash',
};

/** The commands for a harness inside WSL, before `wslCommand`. */
export function getWslHarnessCommands(harnessId: string): HarnessCliCommands {
  const commands = getHarnessCliCommands(harnessId);
  const key = canonicalHarnessIconId(harnessId);
  const install = Object.hasOwn(WSL_INSTALLS, key) ? WSL_INSTALLS[key] : commands.install;
  if (key === 'kiro-cli') {
    return { install, connect: 'kiro-cli login', disconnect: 'kiro-cli logout' };
  }
  if (key === 'hermes') return { install, connect: 'hermes model' };
  if (key === 'step-code') return { install, connect: 'step login', disconnect: 'step logout' };
  return { ...commands, install };
}

/**
 * Runs a command in the user's own shell, which knows where nvm and the vendors' installers put programs; Usagii's WSL
 * terminal is a plain `sh`. `commandDir`: the open profile's command files, so a sign-in lands in that profile.
 */
export function wslCommand(command: string, commandDir?: string): string {
  const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const inner = commandDir ? `export PATH=${quoted(commandDir)}:"$PATH"; ${command}` : command;
  return `"\${SHELL:-/bin/sh}" -lic ${quoted(inner)}`;
}

/** Sign-in through the ACP adapter Usagii installed: there may be no separate vendor CLI. */
const ADAPTER_COMMANDS: Readonly<Record<string, HarnessCliCommands>> = {
  'claude-code': {
    connect: 'claude-agent-acp.cmd --cli auth login',
    disconnect: 'claude-agent-acp.cmd --cli auth logout',
  },
  codex: { connect: 'codex-acp.cmd cli login', disconnect: 'codex-acp.cmd cli logout' },
  // Only the ACP program is installed.
  'mistral-vibe': { connect: 'vibe-acp.cmd --setup' },
};

/** The same command on Usagii's own copy, with the extension so Git Bash finds the command file too. */
export const ownCopyCommand = (command?: string): string | undefined =>
  command?.replace(/^\S+/, '$&.cmd');

/** `ownCopy`: Usagii installed it, so its command files in the engine's `bin` folder are used. */
export function getHarnessCliCommands(harnessId: string, ownCopy = false): HarnessCliCommands {
  const key = canonicalHarnessIconId(harnessId);
  const commands = Object.hasOwn(HARNESS_CLI_COMMANDS, key)
    ? (HARNESS_CLI_COMMANDS[key] ?? {})
    : {};
  if (!ownCopy) return commands;
  const adapter = Object.hasOwn(ADAPTER_COMMANDS, key) ? ADAPTER_COMMANDS[key] : undefined;
  return (
    adapter ?? {
      connect: ownCopyCommand(commands.connect),
      disconnect: ownCopyCommand(commands.disconnect),
    }
  );
}
