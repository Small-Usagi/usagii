import type { GithubSource } from './acp-registry';

/** How Usagii installs one harness into its own folder. */
export interface HarnessSource {
  /** Its id in the official ACP registry, which has the vendor's downloads and how to start each agent. */
  readonly registryId?: string;
  /** The vendor's own GitHub release, for harnesses the registry doesn't have. */
  readonly github?: GithubSource;
  /** npm packages, for harnesses without a checked Windows download or when that download fails. */
  readonly packages?: readonly string[];
  /** The program that speaks ACP. */
  readonly bin: string;
  /** Measured on Windows; shown as "about". */
  readonly approxMb: number;
}

/**
 * @primitive HARNESS_SOURCES
 * @invariants
 * - The first package has the ACP program. An adapter that starts another CLI lists that CLI too;
 *   `claude-agent-acp` and `codex-acp` bring theirs along.
 * - Harnesses that are missing here can't be installed by Usagii: the vendor publishes no checksum for its Windows
 *   download (Cursor), only has a Windows installer (Kiro), or it needs Python (Aider, Hermes).
 * @consumers `HarnessInstaller`
 */
export const HARNESS_SOURCES: Readonly<Record<string, HarnessSource>> = {
  'claude-code': {
    registryId: 'claude-acp',
    packages: ['@agentclientprotocol/claude-agent-acp'],
    bin: 'claude-agent-acp',
    approxMb: 390,
  },
  codex: {
    registryId: 'codex-acp',
    packages: ['@agentclientprotocol/codex-acp'],
    bin: 'codex-acp',
    approxMb: 520,
  },
  'gemini-cli': {
    registryId: 'gemini',
    packages: ['@google/gemini-cli'],
    bin: 'gemini',
    approxMb: 140,
  },
  opencode: { registryId: 'opencode', packages: ['opencode-ai'], bin: 'opencode', approxMb: 270 },
  'copilot-cli': {
    registryId: 'github-copilot-cli',
    packages: ['@github/copilot'],
    bin: 'copilot',
    approxMb: 220,
  },
  pi: {
    packages: ['@spacering/pi-acp', '@earendil-works/pi-coding-agent'],
    bin: 'pi-acp',
    approxMb: 130,
  },
  'oh-my-pi': { packages: ['@oh-my-pi/pi-coding-agent'], bin: 'omp', approxMb: 370 },
  antigravity: { registryId: 'antigravity-acp', bin: 'agy', approxMb: 330 },
  'grok-build': {
    registryId: 'grok-build',
    packages: ['@xai-official/grok'],
    bin: 'grok',
    approxMb: 250,
  },
  'kimi-code': {
    registryId: 'kimi-code',
    packages: ['@moonshot-ai/kimi-code'],
    bin: 'kimi',
    approxMb: 60,
  },
  'qwen-code': {
    registryId: 'qwen-code',
    packages: ['@qwen-code/qwen-code'],
    bin: 'qwen',
    approxMb: 220,
  },
  goose: { registryId: 'goose', bin: 'goose', approxMb: 180 },
  'codebuddy-code': {
    registryId: 'codebuddy-code',
    packages: ['@tencent-ai/codebuddy-code'],
    bin: 'codebuddy',
    approxMb: 420,
  },
  'factory-droid': {
    registryId: 'factory-droid',
    packages: ['droid'],
    bin: 'droid',
    approxMb: 190,
  },
  'mistral-vibe': { registryId: 'mistral-vibe', bin: 'vibe-acp', approxMb: 260 },
  kilo: { registryId: 'kilo', packages: ['@kilocode/cli'], bin: 'kilo', approxMb: 340 },
  cline: { registryId: 'cline', packages: ['cline'], bin: 'cline', approxMb: 320 },
  // Not the registry's download: the adapter alone can't work without the Amp CLI.
  amp: { packages: ['amp-acp', '@sourcegraph/amp'], bin: 'amp-acp', approxMb: 280 },
  qoder: {
    registryId: 'qoder',
    packages: ['@qoder-ai/qodercli'],
    bin: 'qodercli',
    approxMb: 130,
  },
  devin: { registryId: 'devin', packages: ['devin'], bin: 'devin', approxMb: 270 },
  auggie: {
    registryId: 'auggie',
    packages: ['@augmentcode/auggie'],
    bin: 'auggie',
    approxMb: 50,
  },
  'deepseek-harness': { packages: ['@deepseek-ai/dsh'], bin: 'dsh', approxMb: 670 },
  // GitHub's checksum. Its npm package fetches the program from a server without one.
  'mimo-code': {
    github: {
      repo: 'XiaomiMiMo/MiMo-Code',
      asset: 'mimocode-windows-x64-baseline.zip',
      program: 'mimo.exe',
    },
    bin: 'mimo',
    approxMb: 140,
  },
  // The registry has no checksum for it, but its GitHub release does. Its npm package doesn't support Windows.
  junie: { registryId: 'junie', bin: 'junie', approxMb: 300 },
  'command-code': { packages: ['command-code'], bin: 'command-code', approxMb: 60 },
  perch: { packages: ['perchai-cli'], bin: 'perch', approxMb: 100 },
  'muse-code': { registryId: 'muse-code', bin: 'muse', approxMb: 120 },
  autohand: { registryId: 'autohand', bin: 'autohand', approxMb: 90 },
  'crow-cli': { registryId: 'crow-cli', bin: 'crow-cli', approxMb: 60 },
  'glm-acp-agent': {
    registryId: 'glm-acp-agent',
    packages: ['glm-acp-agent'],
    bin: 'glm-acp-agent',
    approxMb: 40,
  },
  'minimax-code': {
    registryId: 'minimax-code',
    packages: ['@minimax-ai/code-acp'],
    bin: 'code-acp',
    approxMb: 120,
  },
  'gitlab-duo': { registryId: 'gitlab-duo', bin: 'duo', approxMb: 110 },
  bob: { registryId: 'bob', packages: ['@ibm/bob'], bin: 'bob', approxMb: 140 },
  deepagents: {
    registryId: 'deepagents',
    // It loads the vendor's library by name when a chat starts, and doesn't bring any along.
    packages: ['deepagents-acp', '@langchain/anthropic', '@langchain/openai'],
    bin: 'deepagents-acp',
    approxMb: 110,
  },
  poolside: { registryId: 'poolside', bin: 'pool', approxMb: 100 },
  vtcode: { registryId: 'vtcode', bin: 'vtcode', approxMb: 60 },
  stakpak: { registryId: 'stakpak', bin: 'stakpak', approxMb: 70 },
  jouzu: { packages: ['jouzu'], bin: 'jouzu', approxMb: 310 },
  // Its npm package fetches the program from Charm's GitHub release and checks it.
  crush: { packages: ['@charmland/crush'], bin: 'crush', approxMb: 140 },
  // Its npm package fetches the program from Typo's GitHub release and checks it. The size is of the unpacked archive.
  typo: { packages: ['free-typo-code'], bin: 'typo', approxMb: 55 },
  // Added up from npm's package sizes, not measured.
  blackbox: { packages: ['@blackbox_ai/blackbox-cli'], bin: 'blackbox', approxMb: 420 },
};
