import type { AutoVerifyStatus } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { MarkdownReplyBody } from '../../../components/chat/timeline/MarkdownReplyBody';
import {
  ApprovalGateBlock,
  type ApprovalGateDecision,
  AutoVerifyReceiptBlock,
  GitGraphBlock,
  InlineDiffBlock,
  ReasoningPillBlock,
  SubagentCard,
} from '../../../features/chat/ChatInlineBlocks';
import { SubagentInspectorCard } from '../../../features/subagents/SubagentInspectorCard';
import { Button, SegmentedControl, Switch, toast } from '../../../primitives';
import {
  createKitRunSimulation,
  type KitRunProgress,
  kitFinishedSteps,
} from '../subagent-simulation';
import type { ComponentDocEntry } from '../types';

export const motionAndBlockDocs: readonly ComponentDocEntry[] = [
  {
    id: 'work-group-block',
    name: 'Work Group (ReasoningPillBlock)',
    section: 'timeline',
    status: 'canonical',
    summary:
      'What a turn did before its reply: one container for the thinking and tool calls between two messages of the agent. A finished turn folds to a "Worked for" line.',
    guidelines: {
      doUse: [
        'Let the timeline render it; it opens while it is worked on and folds when the agent writes.',
        'Show a failed step as a yellow triangle, so people can spot it.',
      ],
      avoid: [
        'One container per thought or tool call.',
        'Showing full output by default; keep it behind expand.',
      ],
    },
    importStatement: "import { ReasoningPillBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/components/chat/thinking/ThinkingBlock.tsx',
    keywords: ['thought', 'thinking', 'reasoning', 'tool', 'command', 'output', 'read', 'edit'],
    props: [
      {
        name: 'live',
        type: 'boolean',
        description: 'The turn is still running.',
      },
      {
        name: 'replying',
        type: 'boolean',
        description: 'The reply is being written, so the last group is done.',
      },
      {
        name: 'activity',
        type: 'readonly HydratedActivity[]',
        description: 'Thoughts, tool calls and messages in the order they happened.',
      },
      {
        name: 'duration',
        type: 'number',
        description: 'How long the turn took, in milliseconds.',
      },
      {
        name: 'pendingApprovals',
        type: 'readonly PendingApprovalItem[]',
        description: 'Questions to the user, shown in the newest group.',
      },
    ],
    playground: () => {
      const [live, setLive] = createSignal(true);
      return (
        <div class="flex flex-col gap-3">
          <ReasoningPillBlock
            id="kit-work-demo"
            kind="reasoning-pill"
            payload={{
              live: live(),
              duration: 252_000,
              thoughtText: '',
              plan: [],
              onOpenFile: (path) => toast.info(`Opened ${path} in sidepane`),
              activity: [
                {
                  id: 'act-0',
                  kind: 'thought',
                  text: 'The card sets its own radius. It should use `--ura-radius-panel` like the others.',
                },
                {
                  id: 'act-1',
                  kind: 'tool',
                  toolCallId: 'tool-1',
                  toolKind: 'read',
                  title: 'Read SectionCard.tsx',
                  status: 'completed',
                  paths: ['packages/ui/src/primitives/display/SectionCard.tsx'],
                },
                {
                  id: 'act-2',
                  kind: 'message',
                  text: 'Found it. I will change the style and run the check.',
                },
                {
                  id: 'act-3',
                  kind: 'tool',
                  toolCallId: 'tool-2',
                  toolKind: 'edit',
                  title: 'Edit controls.css',
                  status: 'completed',
                  paths: ['packages/ui/src/styles/controls.css'],
                },
                {
                  id: 'act-4',
                  kind: 'tool',
                  toolCallId: 'tool-3',
                  toolKind: 'execute',
                  title: 'shell',
                  description: 'Check the design tokens',
                  status: live() ? 'in_progress' : 'completed',
                  command: 'bun run check:ui-tokens',
                  summary: live() ? undefined : 'Checked 148 UI files, 0 problems.',
                },
              ],
            }}
          />
          <Switch label="Working" checked={live()} onChange={setLive} />
        </div>
      );
    },
  },
  {
    id: 'approval-gate-block',
    name: 'ApprovalGateBlock',
    section: 'timeline',
    status: 'canonical',
    summary:
      "Inline permission gate for sensitive tool executions with Allow Once, Allow in session, and Reject actions; the answer then shows on the tool's own row.",
    guidelines: {
      doUse: [
        'Let the engine raise it before a sensitive tool runs.',
        'Keep Reject as easy to reach as Allow.',
      ],
      avoid: [
        "Approving on people's behalf or hiding the gate.",
        'Using it for questions; use GenUiChoice.',
      ],
    },
    importStatement: "import { ApprovalGateBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['approval', 'gate', 'permission', 'security', 'confirm'],
    props: [
      {
        name: 'items',
        type: 'readonly PendingApprovalItem[]',
        description: 'Pending approval requests.',
      },
      {
        name: 'onRespond',
        type: '(requestId, decision) => void',
        description: 'Handles allow_once, allow_tool_in_thread, or reject_once.',
      },
    ],
    playground: () => {
      const [decision, setDecision] = createSignal<ApprovalGateDecision | null>(null);
      return (
        <div class="flex flex-col gap-3">
          <ApprovalGateBlock
            id="kit-approval-demo"
            kind="approval-gate"
            payload={{
              items: decision()
                ? []
                : [
                    {
                      requestId: 'req-kit',
                      turnId: 'turn-kit',
                      toolCallId: 'call-kit',
                      title: 'Run bun run verify',
                      toolKey: 'shell.exec',
                      toolKind: 'execute',
                    },
                    {
                      requestId: 'req-kit-settings',
                      turnId: 'turn-kit',
                      toolCallId: 'call-kit-settings',
                      title: 'Change Usagii settings: Reviewer',
                      toolKey: 'mcp__usagii-settings__change',
                      toolKind: 'other',
                      change: {
                        area: 'agents',
                        action: 'set',
                        item: 'Reviewer',
                        project: false,
                        rows: [
                          { field: 'note', before: null, after: 'Audit', access: false },
                          { field: 'readOnly', before: true, after: false, access: true },
                          {
                            field: 'instructions',
                            before: 'Review for defects and risks.',
                            after:
                              'Review for defects and risks.\nAlways check that new code has tests.',
                            access: false,
                          },
                        ],
                      },
                    },
                  ],
              onRespond: (_id, d) => setDecision(d),
            }}
          />
          {decision() && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setDecision(null)}>
                Reset approval gate
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'inline-diff-block',
    name: 'InlineDiffBlock',
    section: 'timeline',
    status: 'canonical',
    summary:
      'Collapsible unified diff preview for edited files with per-hunk Revert and Ask actions.',
    guidelines: {
      doUse: [
        'Let the timeline show it after a file edit, collapsed by default for large diffs.',
        'Keep the per-hunk Revert and Ask actions.',
      ],
      avoid: [
        'Showing whole files; show the changed hunks.',
        'Using it for code that was not changed.',
      ],
    },
    importStatement: "import { InlineDiffBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['diff', 'patch', 'hunk', 'file', 'edit', 'code'],
    props: [
      { name: 'toolCallId', type: 'string', description: 'Associated tool call identifier.' },
      { name: 'filePath', type: 'string', description: 'Relative path of the modified file.' },
      {
        name: 'hunks',
        type: 'readonly InlineDiffHunkItem[]',
        description: 'Unified diff hunks with line ranges and patch text.',
      },
      {
        name: 'onRevertHunk / onAskHunk',
        type: 'function',
        description: 'Optional per-hunk revert and follow-up question handlers.',
      },
    ],
    playground: () => (
      <InlineDiffBlock
        id="kit-diff-demo"
        kind="inline-diff"
        payload={{
          toolCallId: 'diff-1',
          title: 'Edit SectionCard.tsx',
          filePath: 'packages/ui/src/primitives/display/SectionCard.tsx',
          summary: 'Borderless tonal surface & zero-snap Collapse body',
          exitCode: 0,
          hunks: [
            {
              hunkId: 'hunk-1',
              header: '@@ -68,7 +68,7 @@ export function SectionCard',
              startLine: 68,
              endLine: 74,
              patch:
                '- class="ura-ctx-card"\n' +
                '+ class={props.collapsible ? "ura-ctx-card ura-ctx-card-collapsible" : "ura-ctx-card"}\n' +
                '  data-section-card={props.collapsible ? (isOpen() ? "open" : "collapsed") : "open"}',
            },
          ],
          onRevertHunk: () => toast.warning('Revert hunk clicked'),
          onAskHunk: () => toast.info('Ask about hunk clicked'),
        }}
      />
    ),
  },
  {
    id: 'subagent-card',
    name: 'SubagentCard',
    section: 'timeline',
    status: 'canonical',
    summary:
      'Inline subagent worker card displaying role, Now + Next summary pill, step roadmap, and bounded return envelope.',
    guidelines: {
      doUse: [
        'Let the timeline show it for each subagent the turn starts.',
        'Keep the Now and Next summary short.',
      ],
      avoid: [
        "Streaming the subagent's full transcript into the card.",
        'Showing it for work that runs in the main turn.',
      ],
    },
    importStatement: "import { SubagentCard } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/blocks/SubagentCard.tsx',
    keywords: ['subagent', 'worker', 'delegation', 'steps', 'roadmap'],
    props: [
      {
        name: 'run',
        type: 'SubagentRunState',
        description:
          'Live subagent state including status, steps, activeToolActivity, and returnEnvelope.',
      },
      {
        name: 'defaultOpen',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Initial expanded state of the card.',
      },
    ],
    playground: () => {
      const [status, setStatus] = createSignal<'running' | 'completed'>('running');
      const startedAt = Date.now() - 12_000;
      return (
        <div class="flex flex-col gap-3">
          <SubagentCard
            id="kit-subagent-demo"
            kind="subagent-card"
            payload={{
              defaultOpen: true,
              onOpenSideChat: (runId) => toast.info(`Opened sidepane chat for ${runId}`),
              run: {
                runId: 'run-kit-1',
                profileId: 'explore',
                profileName: 'Explore Scout',
                roleKind: 'explore',
                executionMode: 'in_process',
                status: status(),
                currentStep: status() === 'completed' ? 3 : 2,
                totalSteps: 3,
                startedAt,
                finishedAt: status() === 'completed' ? startedAt + 18_000 : undefined,
                activeToolActivity:
                  status() === 'running' ? 'Scanning packages/ui/src/styles/index.css' : undefined,
                nextStepLabel: status() === 'running' ? 'Report drift findings' : undefined,
                steps: [
                  {
                    index: 1,
                    label: 'Map overlay primitives',
                    status: 'completed',
                    summary: 'Found 5 overlay modules',
                  },
                  {
                    index: 2,
                    label: 'Inspect CSS token rules',
                    status: status() === 'completed' ? 'completed' : 'running',
                  },
                  {
                    index: 3,
                    label: 'Report drift findings',
                    status: status() === 'completed' ? 'completed' : 'pending',
                  },
                ],
              },
            }}
          />
          <SegmentedControl
            ariaLabel="Subagent status"
            compact
            value={status()}
            onChange={setStatus}
            options={[
              { value: 'running', label: 'running (live timer)' },
              { value: 'completed', label: 'completed (18s)' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'subagent-inspector-card',
    name: 'SubagentInspectorCard',
    section: 'workspace',
    status: 'canonical',
    summary:
      "The side box's subagent card: role, model, status pill, a segmented step bar with hover tooltips, and buttons to open the side chat or collapse it to a compact tile of tool chips.",
    guidelines: {
      doUse: [
        "Use it in the side box's Subagents list, one card per subagent run.",
        'Collapse finished runs to the compact tile so running ones stay in view.',
      ],
      avoid: [
        'Using it in the chat timeline; SubagentCard is the inline card there.',
        'Showing internal ids such as in-process or the run id; it shows the model name.',
      ],
    },
    importStatement:
      "import { SubagentInspectorCard } from '../features/subagents/SubagentInspectorCard';",
    sourcePath: 'packages/ui/src/features/subagents/SubagentInspectorCard.tsx',
    keywords: ['subagent', 'inspector', 'side box', 'worker', 'steps', 'side chat'],
    props: [
      {
        name: 'run',
        type: 'SubagentRunState',
        description: 'Live subagent state: status, steps, timing and return envelope.',
      },
      {
        name: 'profile',
        type: 'SubagentProfile',
        description: 'The run’s profile, used for the role icon and the model subtitle.',
      },
      {
        name: 'pendingApproval',
        type: 'PendingApprovalItem',
        description: 'A tool approval waiting on the person; the card shows Allow and Reject.',
      },
      {
        name: 'sideChatActive',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Marks the card whose run is open in the side chat.',
      },
      {
        name: 'defaultCollapsed',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Starts as the compact tile of tool chips.',
      },
      {
        name: 'onOpenSideChat',
        type: '(runId: string) => void',
        description: 'Opens the run in the side chat.',
      },
      {
        name: 'onAbort',
        type: '(run: SubagentRunState) => void',
        description: 'Stops a running run.',
      },
      {
        name: 'onRetry',
        type: '(run: SubagentRunState) => void',
        description: 'Retries a failed run.',
      },
    ],
    playground: () => {
      const [status, setStatus] = createSignal<'running' | 'completed' | 'failed'>('running');
      // Running plays the steps live with their own lengths; the other states are fixed snapshots.
      const stepSec = [1.6, 3.4, 2.2, 1.2] as const;
      const live = createKitRunSimulation(stepSec);
      const baseMs = Date.now();
      const labels = [
        'Scan inspector files',
        'Read the revert flow',
        'Trace the protocol',
        'Return the call map',
      ];
      const progress = (): KitRunProgress => {
        if (status() === 'running') return live();
        if (status() === 'completed') {
          return {
            status: 'completed',
            currentStep: 4,
            startedAt: baseMs - 8_400,
            finishedAt: baseMs,
            steps: kitFinishedSteps(stepSec, baseMs),
          };
        }
        const [first] = kitFinishedSteps([stepSec[0]], baseMs - 2_000);
        return {
          status: 'running',
          currentStep: 2,
          startedAt: first?.startedAt ?? baseMs,
          steps: [
            first ?? { status: 'completed' },
            { status: 'failed', startedAt: baseMs - 2_000, finishedAt: baseMs },
            { status: 'skipped' },
            { status: 'skipped' },
          ],
        };
      };
      const run = () => {
        const p = progress();
        return {
          runId: 'run-kit-side-1',
          profileId: 'explore',
          profileName: 'Explore',
          roleKind: 'explore' as const,
          executionMode: 'in_process' as const,
          status: status() === 'failed' ? ('failed' as const) : p.status,
          currentStep: p.currentStep,
          totalSteps: 4,
          startedAt: p.startedAt,
          finishedAt: status() === 'failed' ? baseMs : p.finishedAt,
          returnEnvelope: p.status === 'completed' ? 'Mapped 2 call sites cleanly.' : undefined,
          steps: p.steps.map((step, i) => ({
            index: i + 1,
            label: labels[i] ?? '',
            ...step,
            ...(i === 0 && step.status === 'completed' ? { summary: 'Found 3 files' } : {}),
          })),
        };
      };
      const profile = {
        id: 'explore',
        name: 'Explore',
        role: 'Read-only codebase exploration',
        roleKind: 'explore' as const,
        modelTier: 'lightweight' as const,
        harnessId: 'gemini-cli',
        providerId: 'google',
        modelId: 'google/gemini-2.5-flash',
        reasoningEffort: 'low' as const,
        workspaceMode: 'read_only' as const,
        toolPolicies: { read_file: 'allow' as const, grep_search: 'allow' as const },
        maxTurns: 8,
      };
      return (
        <div class="flex flex-col gap-3">
          <div class="ura-ctx-cards w-inspector">
            <SubagentInspectorCard
              run={run()}
              profile={profile}
              onOpenSideChat={(runId) => toast.info(`Opened ${runId} in the side chat`)}
              onAbort={() => toast.warning('Stop clicked')}
              onRetry={() => toast.info('Retry clicked')}
            />
            <SubagentInspectorCard
              run={{ ...run(), runId: 'run-kit-side-2' }}
              profile={profile}
              defaultCollapsed
              onOpenSideChat={(runId) => toast.info(`Opened ${runId} in the side chat`)}
            />
          </div>
          <SegmentedControl
            ariaLabel="Subagent status"
            compact
            value={status()}
            onChange={setStatus}
            options={[
              { value: 'running', label: 'running' },
              { value: 'completed', label: 'completed' },
              { value: 'failed', label: 'failed' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'auto-verify-receipt',
    name: 'AutoVerifyReceiptBlock',
    section: 'timeline',
    status: 'canonical',
    summary:
      'What the check command said, as the same card as the tool calls, under the reply it belongs to. Opens in place to the command, its output and exit code.',
    guidelines: {
      doUse: [
        "Show it after automated checks run on a turn's changes.",
        'Leave it closed: the label says what happened, a click shows the output.',
      ],
      avoid: ['Showing it when no checks ran.', 'Using it for general status; use a Badge.'],
    },
    importStatement: "import { AutoVerifyReceiptBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/blocks/AutoVerifyReceipt.tsx',
    keywords: ['verify', 'receipt', 'tests', 'status', 'card'],
    props: [
      {
        name: 'status',
        type: '"running" | "passed" | "failed" | "skipped"',
        description: 'Current verification state.',
      },
      { name: 'command', type: 'string', description: 'Verification command executed.' },
      {
        name: 'summary',
        type: 'string',
        description: 'One-line outcome, shown when there is no output.',
      },
      { name: 'diagnostics', type: 'string', description: 'Output of a failed command.' },
      { name: 'fixing', type: 'boolean', description: 'The agent is fixing this failure now.' },
      {
        name: 'attempt / maxRetries',
        type: 'number',
        description: 'Which try this was, shown from the second one on.',
      },
    ],
    playground: () => {
      const [status, setStatus] = createSignal<AutoVerifyStatus>('passed');
      return (
        <div class="flex flex-col gap-3">
          <AutoVerifyReceiptBlock
            id="kit-verify-demo"
            kind="auto-verify-receipt"
            payload={{
              status: status(),
              attempt: 1,
              maxRetries: 2,
              command: 'bun run verify:changed',
              willRetry: true,
              fixing: true,
              exitCode: status() === 'failed' ? 1 : 0,
              durationMs: 41_000,
              startedAt: Date.now(),
              ...(status() === 'failed'
                ? {
                    diagnostics: 'badge.test.tsx:12\nexpected "New", received ""\n\n1 test failed.',
                  }
                : {}),
              summary:
                status() === 'passed'
                  ? '[check passed (exit 0): bun run verify:changed — 42 pass]'
                  : 'bun run verify:changed failed (exit 1)',
            }}
          />
          <SegmentedControl
            ariaLabel="Receipt status"
            compact
            value={status()}
            onChange={setStatus}
            options={[
              { value: 'running', label: 'running' },
              { value: 'passed', label: 'passed' },
              { value: 'failed', label: 'failed' },
              { value: 'skipped', label: 'cancelled' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'git-graph-block',
    name: 'GitGraphBlock',
    section: 'timeline',
    status: 'canonical',
    summary:
      'Inline commit graph block wrapping <CommitGraph variant="inline" /> with branch refs and Open Git action.',
    guidelines: {
      doUse: [
        'Use it in chat to show the branch history a turn touched.',
        'Offer Open Git for the full view.',
      ],
      avoid: ['Long histories inside chat.', 'Using it outside the timeline; use CommitGraph.'],
    },
    importStatement: "import { GitGraphBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['git', 'commits', 'graph', 'history', 'branch'],
    props: [
      {
        name: 'title / subtitle',
        type: 'string',
        description: 'Graph heading and branch summary.',
      },
      {
        name: 'statusLabel / statusTone',
        type: 'string / tone',
        description: 'Optional status badge in header.',
      },
      { name: 'items', type: 'readonly CommitGraphItem[]', description: 'Ordered commit nodes.' },
      { name: 'onOpenGit', type: '() => void', description: 'Opens the full Git pane.' },
    ],
    playground: () => (
      <GitGraphBlock
        id="kit-git-demo"
        kind="git-graph"
        payload={{
          title: 'docs/component-library-and-radii',
          subtitle: '3 recent commits',
          statusLabel: 'Completed',
          statusTone: 'success',
          onOpenGit: () => toast.info('Opened Git workspace'),
          items: [
            {
              id: '166b230d',
              shortId: '166b230',
              title: 'feat(ui): minimalist DataTable redesign & Animations section',
              author: 'usagii',
              timeLabel: '2m ago',
              parents: ['b72efca3'],
              refs: ['HEAD'],
              tone: 'accent',
            },
            {
              id: 'b72efca3',
              shortId: 'b72efca',
              title: 'style(ui): widen OrbitalIconSpinner orbit and use BrainIcon',
              author: 'usagii',
              timeLabel: '6m ago',
              parents: ['5c971606'],
            },
            {
              id: '5c971606',
              shortId: '5c97160',
              title: 'style(ui): redesign ActionCardGrid with horizontal add card',
              author: 'usagii',
              timeLabel: '11m ago',
            },
          ],
        }}
      />
    ),
  },
  {
    id: 'code-block',
    name: 'Code Block (markdown fence)',
    section: 'timeline',
    status: 'canonical',
    summary:
      'The .ura-code-block every fenced block in an assistant reply renders as: language header, line numbers, syntax colors, and Wrap and Copy buttons. Not a GenUI component: it comes from markdown, so agents get it by writing a ``` fence.',
    guidelines: {
      doUse: [
        'Write a fenced code block with its language in assistant replies; it renders as this block.',
        'Keep Wrap and Copy so long lines stay readable and code is easy to take.',
      ],
      avoid: [
        'Building a GenUI block for plain code; use the fence.',
        'Styling code with inline formatting instead of a fence.',
      ],
    },
    importStatement:
      "import { MarkdownReplyBody } from '../components/chat/timeline/MarkdownReplyBody';",
    sourcePath: 'packages/ui/src/lib/markdown.ts',
    keywords: ['code', 'block', 'fence', 'markdown', 'wrap', 'copy', 'syntax'],
    props: [
      {
        name: 'text',
        type: 'string',
        description:
          'Markdown source; each ``` fence (with an optional language) becomes one code block.',
      },
      {
        name: 'turnId',
        type: 'string',
        description: 'Reply id used for passage anchors.',
      },
    ],
    playground: () => (
      <MarkdownReplyBody
        turnId="kit-code-block-demo"
        text={[
          '```typescript',
          'export const cn = createCn(CN_THEME_EXTENSION);',
          '// Automatically resolves --ura-* theme scales & @utility classes without dropping tokens',
          "const label = 'Wrap and Copy sit in the header';",
          '```',
        ].join('\n')}
      />
    ),
  },
];
