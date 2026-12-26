import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Composer } from '../../../components/chat/Composer';
import { ComposerContextRing } from '../../../components/chat/composer/ComposerContextRing';
import { ComposerInlineEditor } from '../../../components/chat/composer/ComposerInlineEditor';
import { ComposerPlanDock } from '../../../components/chat/composer/ComposerPlanDock';
import { ComposerSendButton } from '../../../components/chat/composer/ComposerSendButton';
import { HarnessIcon } from '../../../components/chat/composer/harness-icons';
import { ModelEffortCapsule } from '../../../components/chat/composer/ModelEffortCapsule';
import type { PickerModel } from '../../../components/chat/composer/ModelPickerGroup';
import {
  CompactingBlock,
  CompactionDivider,
  CompactionSummaryDoc,
  HarnessSwitchDivider,
  ProfileSwitchDivider,
} from '../../../components/chat/timeline/ContextDividers';
import type { GenUiQuotedReference } from '../../../features/genui/GenUiQuotePopover';
import {
  createChatSession,
  type HydratedContextHandoff,
  type HydratedPlanEntry,
} from '../../../lib/chat-session';
import type { ComposerStoragePort } from '../../../lib/composer-preferences';
import { createEngineIpc } from '../../../lib/engine-ipc';
import {
  attachForgeRef,
  createOrderedDraft,
  type DraftPosition,
  insertTextAt,
} from '../../../lib/ordered-draft';
import { Button, RangeSlider, SegmentedControl } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

/**
 * The kit has no engine: every request fails, so the composer shows its offline, idle state. Each preview
 * keeps its composer settings in memory, starting empty, so it never reads or writes the app's saved ones.
 */
function kitChatSession() {
  let saved: string | null = null;
  const composerStorage: ComposerStoragePort = {
    load: () => saved,
    save: (preferences) => {
      saved = JSON.stringify(preferences);
    },
  };
  return createChatSession(
    createEngineIpc(async () => {
      throw new Error('The component kit has no engine.');
    }),
    { composerStorage },
  );
}

/** Same circumference the composer passes to its context ring (r = 8). */
const RING_CIRCUMFERENCE = 50.27;

const caption = (text: string): JSX.Element => (
  <span class="text-caption text-fg-muted">{text}</span>
);

type SendState = 'ready' | 'empty' | 'stop' | 'steer' | 'queue';

const SEND_STATES: readonly { value: SendState; label: string }[] = [
  { value: 'ready', label: 'Send' },
  { value: 'empty', label: 'Empty' },
  { value: 'stop', label: 'Stop' },
  { value: 'steer', label: 'Steer' },
  { value: 'queue', label: 'Queue' },
];

function SendButtonDemo(props: { readonly state: SendState }): JSX.Element {
  const running = () =>
    props.state === 'stop' || props.state === 'steer' || props.state === 'queue';
  return (
    <ComposerSendButton
      activeOpenTurnId={running() ? 'turn-kit' : null}
      isAcpUnavailable={false}
      canSendCurrent={props.state === 'ready'}
      canSendMidStream={props.state === 'steer' || props.state === 'queue'}
      effectiveMidStreamMode={props.state === 'queue' ? 'queue' : 'steer'}
      defaultMidStreamMode={props.state === 'queue' ? 'queue' : 'steer'}
      midStreamSending={false}
      onSendDraft={() => undefined}
      onStopActiveTurn={() => undefined}
      onSendMidStream={() => undefined}
    />
  );
}

/** Sample harnesses for the model picker demo, in the order they are added. */
const KIT_HARNESSES: readonly { id: string; name: string }[] = [
  { id: 'fake', name: 'Fake' },
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'gemini-cli', name: 'Gemini CLI' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'copilot-cli', name: 'Copilot CLI' },
  { id: 'cursor-agent', name: 'Cursor Agent' },
  { id: 'goose', name: 'Goose' },
  { id: 'aider', name: 'Aider' },
  { id: 'amp', name: 'Amp' },
];

/** Sample providers and their models for the model picker demo, in the order they are added. */
const KIT_PROVIDERS: readonly {
  id: string;
  name: string;
  models: readonly Omit<PickerModel, 'provider' | 'providerId'>[];
}[] = [
  { id: 'local', name: 'Local', models: [{ modelId: 'fake-v1', displayName: 'Fake v1' }] },
  {
    id: 'anthropic',
    name: 'Anthropic',
    models: [
      {
        modelId: 'opus',
        displayName: 'Opus',
        contextWindow: '1M',
        tag: 'Smart',
        efforts: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        modelId: 'sonnet',
        displayName: 'Sonnet',
        contextWindow: '1M',
        efforts: ['default', 'low', 'medium', 'high'],
      },
      {
        modelId: 'haiku',
        displayName: 'Haiku',
        contextWindow: '200K',
        tag: 'Fast',
        efforts: ['default', 'low', 'medium'],
      },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    models: [
      {
        modelId: 'gpt-large',
        displayName: 'GPT Large',
        contextWindow: '400K',
        efforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        modelId: 'gpt-mini',
        displayName: 'GPT Mini',
        contextWindow: '400K',
        tag: 'Fast',
        efforts: ['low', 'medium', 'high'],
      },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    models: [
      { modelId: 'or-qwen', displayName: 'Qwen Coder', contextWindow: '256K' },
      { modelId: 'or-kimi', displayName: 'Kimi', contextWindow: '128K' },
      { modelId: 'or-glm', displayName: 'GLM', contextWindow: '128K', needsKey: true },
    ],
  },
  {
    id: 'google',
    name: 'Google',
    models: [
      {
        modelId: 'gemini-pro',
        displayName: 'Gemini Pro',
        contextWindow: '1M',
        efforts: ['default', 'low', 'high'],
      },
    ],
  },
  {
    id: 'mistral',
    name: 'Mistral',
    models: [
      { modelId: 'devstral', displayName: 'Devstral', contextWindow: '128K', needsKey: true },
    ],
  },
];

/** The model and effort buttons with sliders for how many harnesses and providers the picker lists. */
function ModelPickerDemo(): JSX.Element {
  const [harnessCount, setHarnessCount] = createSignal(4);
  const [providerCount, setProviderCount] = createSignal(3);
  const [activeHarness, setActiveHarness] = createSignal('fake');
  const [selected, setSelected] = createSignal({ modelId: 'fake-v1', providerId: 'local' });
  const [favorites, setFavorites] = createSignal<ReadonlySet<string>>(
    new Set(['anthropic/sonnet']),
  );
  const [effort, setEffort] = createSignal(2);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);
  const harnesses = createMemo(() =>
    KIT_HARNESSES.slice(0, harnessCount()).map((harness) => ({
      id: harness.id,
      name: harness.name,
      icon: <HarnessIcon id={harness.id} />,
      inUse: harness.id === 'fake',
    })),
  );
  const models = createMemo<readonly PickerModel[]>(() =>
    KIT_PROVIDERS.slice(0, providerCount()).flatMap((provider) =>
      provider.models.map((model) => ({
        ...model,
        provider: provider.name,
        providerId: provider.id,
        favorite: favorites().has(`${provider.id}/${model.modelId}`),
      })),
    ),
  );
  const modelName = () =>
    models().find(
      (model) => model.modelId === selected().modelId && model.providerId === selected().providerId,
    )?.displayName ?? 'Fake v1';
  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap gap-6">
        <RangeSlider
          ariaLabel="Harnesses"
          label="Harnesses"
          value={harnessCount()}
          min={1}
          max={KIT_HARNESSES.length}
          step={1}
          valueText={String(harnessCount())}
          onChange={(value) => {
            setHarnessCount(value);
            if (!KIT_HARNESSES.slice(0, value).some((harness) => harness.id === activeHarness()))
              setActiveHarness('fake');
          }}
        />
        <RangeSlider
          ariaLabel="Providers"
          label="Providers"
          value={providerCount()}
          min={1}
          max={KIT_PROVIDERS.length}
          step={1}
          valueText={String(providerCount())}
          onChange={setProviderCount}
        />
      </div>
      <div class="flex justify-end">
        <ModelEffortCapsule
          harnesses={harnesses()}
          activeHarnessId={activeHarness()}
          onSelectTab={setActiveHarness}
          models={models()}
          modelName={modelName()}
          selectedModelId={selected().modelId}
          selectedProviderId={selected().providerId}
          onSelectModel={(_harness, modelId, providerId) =>
            setSelected({ modelId, providerId: providerId ?? 'local' })
          }
          onToggleFavorite={(_harness, modelId, providerId) =>
            setFavorites((prev) => {
              const key = `${providerId ?? 'local'}/${modelId}`;
              const next = new Set(prev);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            })
          }
          onAddProvider={() => undefined}
          onOpenProviders={() => undefined}
          onOpenHarnesses={() => undefined}
          effort={effort()}
          onEffortChange={setEffort}
          pickerOpen={pickerOpen()}
          setPickerOpen={setPickerOpen}
          effortOpen={effortOpen()}
          setEffortOpen={setEffortOpen}
        />
      </div>
      {caption(
        'Open the model button to see the picker. Every harness here shows the same sample models.',
      )}
    </div>
  );
}

/** The sample plan for the plan dock demo. */
const KIT_PLAN_STEPS: readonly string[] = [
  'Read how the composer lays out its shell',
  'Dock the plan as a tab on the composer',
  'Open it for approval, then close it again',
  'Add the dock to the component kit',
  'Run the checks and update the kit',
];

/**
 * Plays a plan the way an agent would: Ask for approval opens the dock, a decision closes it, and Next step
 * moves the plan on. Open the dock yourself first to see that it then stays open.
 */
function PlanDockDemo(props: { readonly withComposer?: boolean }): JSX.Element {
  const [step, setStep] = createSignal(1);
  const [awaiting, setAwaiting] = createSignal(false);
  const [log, setLog] = createSignal('Nothing decided yet.');
  const entries = createMemo<readonly HydratedPlanEntry[]>(() =>
    KIT_PLAN_STEPS.map((content, index) => ({
      content,
      priority: 'medium',
      status: index < step() ? 'completed' : index === step() ? 'in_progress' : 'pending',
    })),
  );
  const decide = (what: string) => {
    setAwaiting(false);
    setLog(what);
  };
  const plan = () => ({
    entries: entries(),
    live: step() < KIT_PLAN_STEPS.length,
    awaitingDecision: awaiting(),
    onApprove: () => decide('Approved the plan.'),
    onDecline: () => decide('Declined the plan.'),
    onAdjust: (note: string) => decide(`Asked for a change: ${note}`),
  });
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={awaiting()}
          onClick={() => setAwaiting(true)}
        >
          Ask for approval
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={step() >= KIT_PLAN_STEPS.length}
          onClick={() => setStep((value) => value + 1)}
        >
          Next step
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setStep(1)}>
          Restart
        </Button>
        {caption(log())}
      </div>
      {props.withComposer ? (
        <Composer session={kitChatSession()} plan={plan()} />
      ) : (
        <div>
          <div class="ura-chat-column ura-chat-composer-dock">
            <ComposerPlanDock {...plan()} />
          </div>
          <div class="ura-chat-column ura-chat-composer-shell p-4 text-caption text-fg-muted">
            Composer
          </div>
        </div>
      )}
    </div>
  );
}

type HandoffDemo = HydratedContextHandoff['strategy'] | 'none';

const HANDOFF_DEMOS: readonly { value: HandoffDemo; label: string }[] = [
  { value: 'lean-snapshot-replay', label: 'Summary' },
  { value: 'cache-prefix-reuse', label: 'Cache' },
  { value: 'warm-session-delta', label: 'Warm' },
  { value: 'none', label: 'Unknown' },
];

const DEMO_MODEL_SUMMARY = `## Goal
Add chat markers for harness switches and context compaction to the Usagii timeline.

## Decisions
- The harness switch is a wavy line with "From → To" and a note on what happened to the context.
- Compaction is a dashed line under the last summarised turn.

## Done so far
- Dividers built and tested in \`ContextDividers.tsx\`.
- Kit pages added under Chat Timeline.

## Open
- Show compaction live while it runs.

### Pinned Plan & Decisions (Verbatim)
- [plan event_id=42] Keep commits local until the user says push.`;

const DEMO_SNAPSHOT_SUMMARY = `### Files touched
- packages/ui/src/components/chat/timeline/ContextDividers.tsx
- packages/ui/src/styles/index.css

### Last requests
- Design a line for a harness switch.
- Show what compaction did to the context.`;

const DIVIDER_HARNESSES = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
] as const;

const demoHandoff = (strategy: HandoffDemo): HydratedContextHandoff | undefined =>
  strategy === 'none'
    ? undefined
    : {
        fromHarness: 'claude-code',
        toHarness: 'codex',
        fromModel: null,
        toModel: null,
        strategy,
        snapshotTokens: 1840,
        savedTokensEstimate: strategy === 'cache-prefix-reuse' ? 12_400 : 0,
      };

/** A slice of chat with the divider between two short turns, at timeline width. */
const DividerScene = (props: { readonly children: JSX.Element }): JSX.Element => (
  <div class="flex w-full flex-col gap-4">
    <p class="text-body text-fg-secondary">Earlier turn: the refactor plan is done.</p>
    {props.children}
    <p class="text-body text-fg-secondary">Next turn: carry on with step 2.</p>
  </div>
);

export const chatDocs: readonly ComponentDocEntry[] = [
  {
    id: 'composer',
    name: 'Composer',
    section: 'chat',
    status: 'canonical',
    summary:
      'The chat composer: a rich draft field with @ file references, / commands and pasted images, over one toolbar row. The left group holds Attach, the Permissions pill, the context ring and the Agent preset pill; the right group holds the model and effort capsule, dictation and the Send button. Quoted GenUI blocks sit as inline chips at the top of the draft. Below the container width the Permissions and Agent preset pills fold into one menu. Shown here with no engine, so it sits idle on the fake harness.',
    importStatement: "import { Composer } from '../components/chat/Composer';",
    sourcePath: 'packages/ui/src/components/chat/Composer.tsx',
    guidelines: {
      doUse: [
        'One composer per chat surface, docked under the timeline.',
        'Pass quotedReferences to show GenUI block quotes as inline chips in the draft.',
        'Attach sessions, files and pull requests with attachForgeRef at the caret; they show as chips in line with the text.',
        'Let the session own the draft, model, effort and send queue.',
      ],
      avoid: [
        'Nesting alerts or banners inside the input. Dock an InlineAlert above the shell instead.',
        'Adding a second send path. Mid-stream Steer and Queue already go through the Send button.',
      ],
    },
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description: 'Owns the draft, harness, model, effort, permissions and the active turn.',
      },
      {
        name: 'models',
        type: 'ComposerModelSource',
        description: 'Provider registry hooks for the model picker, owned by the shell.',
      },
      {
        name: 'contextSession / workspaceSession',
        type: 'ContextSession / WorkspaceSession',
        description: 'Feed the context ring and @ file references.',
      },
      {
        name: 'activeTurnSendMode',
        type: "'steer' | 'queue'",
        defaultValue: "'steer'",
        description: 'What Send does while a turn is running.',
      },
      {
        name: 'slashCommands',
        type: 'SlashCommandRegistry',
        description: 'The / command menu. Defaults to the shared registry.',
      },
      {
        name: 'quotedReferences',
        type: 'readonly GenUiQuotedReference[]',
        description:
          'GenUI block quotes shown as inline chips; hover or focus one to read its comment.',
      },
    ],
    playground: () => <Composer session={kitChatSession()} />,
    examples: [
      {
        title: 'With quoted GenUI blocks',
        description:
          'Quotes from GenUI blocks sit as chips at the top of the draft. Hover one to read its comment; they go out with the next send.',
        render: () => {
          const [quotes, setQuotes] = createSignal<readonly GenUiQuotedReference[]>([
            {
              id: 'q-1',
              blockId: 'block-chart',
              kind: 'chart',
              title: 'Weekly token spend',
              comment: 'Why did Thursday spike?',
            },
            {
              id: 'q-2',
              blockId: 'block-table',
              kind: 'table',
              title: 'Failing tests',
              comment: 'Start with the engine ones.',
            },
          ]);
          return (
            <Composer
              session={kitChatSession()}
              quotedReferences={quotes()}
              onRemoveQuotedReference={(id) => setQuotes((prev) => prev.filter((q) => q.id !== id))}
            />
          );
        },
      },
    ],
    keywords: ['chat', 'input', 'prompt', 'send', 'message box'],
  },
  {
    id: 'composer-send-button',
    name: 'ComposerSendButton',
    section: 'chat',
    status: 'canonical',
    summary:
      "The composer's one action button. Idle it is a dark Send pill that turns accent on hover, disabled while the draft is empty. While a turn runs it becomes Stop, a red square on a soft neutral disc, or, once the draft has text, an accent Steer or Queue button.",
    guidelines: {
      doUse: [
        'Let the composer drive it: it switches between Send, Stop, Steer and Queue from the session state.',
        'Keep it the only send path, so Enter and the button always do the same thing.',
      ],
      avoid: [
        'Adding a second send or stop button next to it.',
        "Restyling Stop: its red square (the theme's error colour) is how people find it mid-turn.",
      ],
    },
    importStatement:
      "import { ComposerSendButton } from '../components/chat/composer/ComposerSendButton';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerSendButton.tsx',
    props: [
      {
        name: 'activeOpenTurnId',
        type: 'string | null',
        description: 'The running turn. Null shows Send.',
      },
      {
        name: 'canSendCurrent',
        type: 'boolean',
        description: 'Enables Send when the draft can go.',
      },
      {
        name: 'canSendMidStream',
        type: 'boolean',
        description: 'While a turn runs, swaps Stop for Steer or Queue.',
      },
      {
        name: 'effectiveMidStreamMode',
        type: "'steer' | 'queue'",
        description: 'Which mid-stream action the button takes.',
      },
      {
        name: 'onSendDraft / onStopActiveTurn / onSendMidStream',
        type: 'callbacks',
        description: 'Fired by Send, Stop, and Steer or Queue.',
      },
    ],
    playground: () => {
      const [state, setState] = createSignal<SendState>('ready');
      return (
        <div class="flex items-center gap-4">
          <SegmentedControl
            ariaLabel="Send button state"
            compact
            value={state()}
            onChange={setState}
            options={SEND_STATES}
          />
          <SendButtonDemo state={state()} />
        </div>
      );
    },
    examples: [
      {
        title: 'Every state',
        render: () => (
          <div class="flex items-center gap-6">
            <For each={SEND_STATES}>
              {(s) => (
                <div class="flex flex-col items-center gap-2">
                  <SendButtonDemo state={s.value} />
                  {caption(s.label)}
                </div>
              )}
            </For>
          </div>
        ),
      },
    ],
    keywords: ['send', 'stop', 'steer', 'queue'],
  },
  {
    id: 'composer-plan-dock',
    name: 'ComposerPlanDock',
    section: 'chat',
    status: 'canonical',
    summary:
      "The agent's plan, docked as a tab on top of the composer instead of inline in the timeline. Collapsed, its header names the step in progress and its number, like the thinking block. It opens by itself when the plan needs your approval, decline or adjustment, and closes again once you decide, unless you opened it yourself, in which case it stays open until you close it.",
    importStatement:
      "import { ComposerPlanDock } from '../components/chat/composer/ComposerPlanDock';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerPlanDock.tsx',
    guidelines: {
      doUse: [
        "Let the composer show it: by default it docks the latest turn's plan while the turn runs or has steps left.",
        "Pass the composer's plan prop to drive the decision buttons yourself.",
      ],
      avoid: [
        'Rendering the plan inline in the timeline as well. The timeline keeps plans only for finished turns.',
      ],
    },
    props: [
      {
        name: 'entries',
        type: 'readonly HydratedPlanEntry[]',
        description: 'The plan steps, each completed, in_progress or pending.',
      },
      {
        name: 'live',
        type: 'boolean',
        description: 'The agent is working the plan: the header shimmers and its icon spins.',
      },
      {
        name: 'awaitingDecision',
        type: 'boolean',
        description:
          'The plan waits on you. The dock opens by itself and shows Approve, Adjust and Decline.',
      },
      {
        name: 'onApprove / onDecline',
        type: '() => void',
        description: 'Each button shows only when its handler is set.',
      },
      {
        name: 'onAdjust',
        type: '(note: string) => void',
        description: 'Adjust opens a note field; Send changes calls this with the note.',
      },
    ],
    playground: () => <PlanDockDemo withComposer />,
    examples: [
      {
        title: 'Dock on its own',
        description: 'The same dock over a stand-in for the composer shell.',
        render: () => <PlanDockDemo />,
      },
    ],
    keywords: ['plan', 'checklist', 'todo', 'approval', 'dock', 'composer'],
  },
  {
    id: 'model-picker',
    name: 'ModelPicker',
    section: 'chat',
    status: 'canonical',
    summary:
      "The model button's popover. Harness tabs run along the top, then a filter field, then each provider's models in a collapsible group, with starred models gathered under Favorites. Use the sliders to add harnesses and providers.",
    guidelines: {
      doUse: [
        "Open it from the composer's model button so the harness and model stay tied to the session.",
        'Let people star models; starred ones collect under Favorites at the top.',
        'Let the picker grow and shrink with its list: switching harness, folding a provider, filtering or searching eases its height, and new rows in view fade in.',
      ],
      avoid: [
        'Listing models outside the picker in a separate menu.',
        'Hiding a harness tab instead of turning it off in Settings.',
      ],
    },
    importStatement:
      "import { ModelEffortCapsule } from '../components/chat/composer/ModelEffortCapsule';",
    sourcePath: 'packages/ui/src/components/chat/composer/ModelPicker.tsx',
    props: [
      {
        name: 'harnesses',
        type: 'readonly PickerHarness[]',
        description: 'One tab each, always shown, even for a single harness.',
      },
      {
        name: 'models',
        type: 'readonly PickerModel[]',
        description: "The active harness's models, grouped by their provider.",
      },
      {
        name: 'onAddProvider',
        type: '() => void',
        description:
          'The plus button at the right of the footer; the shell opens provider settings.',
      },
      {
        name: 'onOpenProviders',
        type: '() => void',
        description:
          'Optional. The provider settings button beside it; left out without a handler.',
      },
      {
        name: 'onOpenHarnesses',
        type: '() => void',
        description:
          'Optional. The harness settings button, last in the footer; left out without a handler.',
      },
    ],
    playground: () => <ModelPickerDemo />,
    keywords: ['model', 'harness', 'provider', 'favorites', 'picker'],
  },
  {
    id: 'composer-context-ring',
    name: 'ComposerContextRing',
    section: 'chat',
    status: 'canonical',
    summary:
      "A small ring on the left of the composer toolbar, beside the Permissions pill, that fills as the conversation uses up the model's context window. Its tooltip gives the exact count, and pressing it opens the context breakdown card (ContextXRayPopover).",
    guidelines: {
      doUse: [
        'Keep it on the left of the composer toolbar, beside the Permissions pill.',
        'Let the tooltip carry the exact token count.',
      ],
      avoid: [
        'Turning it into a progress bar or text readout in the toolbar.',
        'Showing it for models that report no context window.',
      ],
    },
    importStatement:
      "import { ComposerContextRing } from '../components/chat/composer/ComposerContextRing';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerContextRing.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Tooltip and accessible name.' },
      {
        name: 'circumference',
        type: 'number',
        description: 'Ring circumference; the composer passes 50.27.',
      },
      {
        name: 'dashOffset',
        type: 'number',
        description: 'circumference × (1 − used / 100).',
      },
    ],
    playground: () => {
      const [used, setUsed] = createSignal(42);
      return (
        <div class="flex items-center gap-4">
          <ComposerContextRing
            label={`${used()}% of context used`}
            circumference={RING_CIRCUMFERENCE}
            dashOffset={RING_CIRCUMFERENCE * (1 - used() / 100)}
          />
          <RangeSlider
            ariaLabel="Context used"
            label="Context used"
            value={used()}
            min={0}
            max={100}
            step={1}
            valueText={`${used()}%`}
            onChange={setUsed}
          />
        </div>
      );
    },
    keywords: ['context', 'tokens', 'window'],
  },
  {
    id: 'composer-inline-editor',
    name: 'ComposerInlineEditor',
    section: 'chat',
    status: 'canonical',
    summary:
      'The message box inside the composer. Text and chips share one flow: an attached session, file or pull request, or a pasted image, sits as a chip where the caret was, and the text wraps around it. Backspace next to a chip, or its X, removes it.',
    importStatement:
      "import { ComposerInlineEditor } from '../components/chat/composer/ComposerInlineEditor';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerInlineEditor.tsx',
    guidelines: {
      doUse: [
        'Attach with attachForgeRef and the caret from onActivePosChange, so the chip lands where the person is typing.',
        'Let Backspace, Delete and the chip X remove an attachment; undo brings it back.',
        'Keep the draft as ordered parts, so a session chip still sends as a session reference.',
      ],
      avoid: [
        'Showing attachments in a separate row above or below the text.',
        'Putting markup in the box: paste takes plain text, and formatting shortcuts do nothing.',
        "Reading an attached session's queue: the session is read as a peek when the draft is sent, so its queued turns never start.",
      ],
    },
    props: [
      {
        name: 'draft',
        type: 'OrderedDraftState',
        description: 'The draft to show: text parts and chips, in order.',
      },
      {
        name: 'onUpdateDraft',
        type: '(updater: (prev) => OrderedDraftState) => void',
        description: 'Applies an edit (typing, a removed chip) to the draft.',
      },
      {
        name: 'onActivePosChange',
        type: '(pos: DraftPosition) => void',
        description: 'Reports the caret; attachments and pasted images go there.',
      },
      {
        name: 'onPaste',
        type: '(ev: ClipboardEvent, pos: DraftPosition) => void',
        description: 'Takes pasted images; anything it leaves goes in as plain text.',
      },
      {
        name: 'onKeyDown',
        type: '(ev: KeyboardEvent) => void',
        description: 'The composer keys: Enter sends, Shift+Enter breaks the line.',
      },
    ],
    playground: () => {
      const session = {
        refId: 'session:demo',
        label: 'Fix the login redirect',
        kindTag: 'session' as const,
      };
      const file = { refId: 'file:src/auth.ts', label: 'src/auth.ts', kindTag: 'file' as const };
      const pr = { refId: 'pr:75', label: 'Composer redesign', kindTag: 'pr' as const };
      const seeded = () => {
        let state = insertTextAt(createOrderedDraft(''), 'Compare ');
        state = attachForgeRef(state, session);
        state = insertTextAt(state, ' with the redirect in ');
        state = attachForgeRef(state, file);
        return insertTextAt(state, ' and tell me what changed.');
      };
      const [draft, setDraft] = createSignal(seeded());
      const [caret, setCaret] = createSignal<DraftPosition | undefined>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <div class="ura-chat-composer-shell">
            <ComposerInlineEditor
              draft={draft()}
              onUpdateDraft={(updater) => setDraft(updater)}
              onActivePosChange={setCaret}
              onPaste={() => undefined}
              onKeyDown={() => undefined}
            />
          </div>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => setDraft((prev) => attachForgeRef(prev, pr, caret()))}
          >
            Attach a pull request at the caret
          </Button>
        </div>
      );
    },
    keywords: ['attach', 'attachment', 'session', 'chip', 'composer', 'inline', 'editor'],
  },
  {
    id: 'timeline-profile-divider',
    name: 'ProfileSwitchDivider',
    section: 'timeline',
    status: 'canonical',
    summary:
      'A plain line in a shared session, above the first message written in another profile: "Continued in Work".',
    guidelines: {
      doUse: [
        'Let the timeline place it: it draws one wherever the profile changed between two turns.',
      ],
      avoid: ['Showing it in a session that was only ever used in one profile.'],
    },
    importStatement:
      "import { ProfileSwitchDivider } from '../components/chat/timeline/ContextDividers';",
    sourcePath: 'packages/ui/src/components/chat/timeline/ContextDividers.tsx',
    props: [
      {
        name: 'name',
        type: 'string | undefined',
        description: 'The profile the session went on in; left out when it was deleted.',
      },
    ],
    playground: () => (
      <DividerScene>
        <ProfileSwitchDivider name="Work" />
      </DividerScene>
    ),
    keywords: ['profile', 'shared', 'session', 'divider', 'timeline'],
  },
  {
    id: 'timeline-harness-divider',
    name: 'HarnessSwitchDivider',
    section: 'timeline',
    status: 'canonical',
    summary:
      'A wavy line in the chat above the first turn that ran on another harness. It reads "Claude Code → Codex" with each harness icon, and one line under it says what the new harness got of the chat: a short summary, the cached history, or its own earlier session plus changes.',
    guidelines: {
      doUse: [
        'Let the timeline place it: it draws one wherever two turns in a row ran on different harnesses.',
        'Word the note from the handoff the engine recorded, so it says what actually happened to the context.',
      ],
      avoid: [
        'Drawing it for a model change inside the same harness; that is not a switch.',
        'Using the wavy line for anything else, so it keeps meaning "the harness changed here".',
      ],
    },
    importStatement:
      "import { HarnessSwitchDivider } from '../components/chat/timeline/ContextDividers';",
    sourcePath: 'packages/ui/src/components/chat/timeline/ContextDividers.tsx',
    props: [
      { name: 'fromId / toId', type: 'string', description: 'Harness ids, for the icons.' },
      {
        name: 'fromLabel / toLabel',
        type: 'string',
        description: 'Harness names shown either side of the arrow.',
      },
      {
        name: 'handoff',
        type: 'HydratedContextHandoff',
        description:
          'The recorded handoff. Its strategy picks the note; absent says the history was passed on.',
      },
    ],
    playground: () => {
      const [strategy, setStrategy] = createSignal<HandoffDemo>('lean-snapshot-replay');
      return (
        <div class="flex w-full flex-col items-center gap-6">
          <SegmentedControl
            ariaLabel="What happened to the context"
            compact
            value={strategy()}
            onChange={setStrategy}
            options={HANDOFF_DEMOS}
          />
          <DividerScene>
            <HarnessSwitchDivider
              fromId={DIVIDER_HARNESSES[0].id}
              fromLabel={DIVIDER_HARNESSES[0].name}
              toId={DIVIDER_HARNESSES[1].id}
              toLabel={DIVIDER_HARNESSES[1].name}
              handoff={demoHandoff(strategy())}
            />
          </DividerScene>
        </div>
      );
    },
    examples: [
      {
        title: 'Every context note',
        render: () => (
          <div class="flex w-full flex-col gap-4">
            <For each={HANDOFF_DEMOS}>
              {(demo) => (
                <HarnessSwitchDivider
                  fromId="claude-code"
                  fromLabel="Claude Code"
                  toId="codex"
                  toLabel="Codex"
                  handoff={demoHandoff(demo.value)}
                />
              )}
            </For>
          </div>
        ),
      },
    ],
    keywords: [
      'harness',
      'switch',
      'handoff',
      'divider',
      'timeline',
      'context',
      'wavy',
      'squiggle',
    ],
  },
  {
    id: 'timeline-compaction-divider',
    name: 'CompactionDivider',
    section: 'timeline',
    status: 'canonical',
    summary:
      'A dashed line in the chat under the last turn that compaction summarised, Context compacted. The label is a toggle: it opens the compacted context in place under the line, as muted text in a short area, with who wrote it, how far it shrank, and icon buttons for Copy and Open beside the chat (CompactionSummaryDoc in the side panel). While compaction runs, the live row streams the summary in the same place as the model writes it, like the thinking block. Run compaction plays one; a box on the right stands in for the side panel.',
    guidelines: {
      doUse: [
        'Let the timeline place it after the turn the compaction cut at, so everything above it is the summarised part.',
        'Show it for compaction you start from the Compact button and for compaction that runs on its own.',
        'Let the label open the summary in place; the side panel is there for a long read.',
      ],
      avoid: [
        'Hiding it after a while; it is the only mark of where the context was cut.',
        'Putting token counts on the line itself; they belong with the opened summary.',
        'Opening a finished summary by default; it stays folded so the chat reads on.',
      ],
    },
    importStatement:
      "import { CompactionDivider, CompactionSummaryDoc } from '../components/chat/timeline/ContextDividers';",
    sourcePath: 'packages/ui/src/components/chat/timeline/ContextDividers.tsx',
    props: [
      {
        name: 'compaction',
        type: '{ sourceTokens, keptTokens, pinnedTokens, summaryMd?, summaryTruncated?, stage?, modelUsed?, manual? }',
        description:
          'Tokens before and kept, plus the checkpoint document and who wrote it. No summaryMd (older rows) leaves a plain line with nothing to open.',
      },
      {
        name: 'onOpenSummary',
        type: '(compaction) => void',
        description:
          'Opens the summary in the side panel. Without it the opened summary has no Open beside the chat button.',
      },
      {
        name: 'summaryActive',
        type: 'boolean',
        description: 'The side panel shows this summary; its icon button stays pressed.',
      },
    ],
    playground: () => {
      const [source, setSource] = createSignal<'model' | 'snapshot' | 'none'>('model');
      const [open, setOpen] = createSignal<'turn' | 'live' | null>(null);
      const [live, setLive] = createSignal<{ startedAt: number; summaryMd?: string } | null>(null);
      let streamTimer: ReturnType<typeof setInterval> | undefined;
      onCleanup(() => clearInterval(streamTimer));
      const compaction = createMemo(() => ({
        sourceTokens: 48_200,
        keptTokens: 6_000,
        pinnedTokens: 400,
        ...(source() === 'none'
          ? {}
          : {
              summaryMd: source() === 'model' ? DEMO_MODEL_SUMMARY : DEMO_SNAPSHOT_SUMMARY,
              stage: source() === 'model' ? ('stage2' as const) : ('stage1' as const),
              modelUsed:
                source() === 'model' ? 'openrouter:claude-haiku-4.5' : 'deterministic-snapshot',
              manual: source() === 'snapshot',
              summaryTruncated: source() === 'snapshot',
            }),
      }));
      // Plays a compaction: the summary arrives a few words at a time, then the line settles.
      const run = () => {
        clearInterval(streamTimer);
        const words = DEMO_MODEL_SUMMARY.split(/(?<=\s)/);
        let shown = 0;
        setLive({ startedAt: Date.now() });
        streamTimer = setInterval(() => {
          shown += 3;
          if (shown >= words.length) {
            clearInterval(streamTimer);
            setLive(null);
            if (open() === 'live') setOpen('turn');
            return;
          }
          setLive((prev) => (prev ? { ...prev, summaryMd: words.slice(0, shown).join('') } : prev));
        }, 160);
      };
      return (
        <div class="flex w-full flex-col items-center gap-6">
          <div class="flex flex-wrap items-center justify-center gap-3">
            <SegmentedControl
              ariaLabel="Summary"
              compact
              value={source()}
              onChange={(value) => {
                setSource(value as 'model' | 'snapshot' | 'none');
                if (value === 'none' && open() === 'turn') setOpen(null);
              }}
              options={[
                { value: 'model', label: 'Model summary' },
                { value: 'snapshot', label: 'No model' },
                { value: 'none', label: 'Older row' },
              ]}
            />
            <Button variant="secondary" size="sm" onClick={run} disabled={live() !== null}>
              Run compaction
            </Button>
          </div>
          <div class="flex w-full items-stretch gap-4">
            <div class="flex min-w-0 flex-1 items-center">
              <DividerScene>
                <Show
                  when={live()}
                  fallback={
                    <CompactionDivider
                      compaction={compaction()}
                      onOpenSummary={() => setOpen('turn')}
                      summaryActive={open() === 'turn'}
                    />
                  }
                >
                  {(running) => (
                    <CompactingBlock
                      compaction={{ manual: true, ...running() }}
                      onOpenSummary={() => setOpen('live')}
                      summaryActive={open() === 'live'}
                    />
                  )}
                </Show>
              </DividerScene>
            </div>
            <div class="ura-compaction-summary-frame" data-kit-side-panel="true">
              <CompactionSummaryDoc
                compaction={open() === 'turn' && source() !== 'none' ? compaction() : null}
                live={open() === 'live' ? (live() ? { manual: true, ...live()! } : null) : null}
              />
            </div>
          </div>
        </div>
      );
    },
    keywords: [
      'compact',
      'compaction',
      'compacting',
      'summary',
      'checkpoint',
      'document',
      'divider',
      'timeline',
      'context',
      'side panel',
      'tokens',
    ],
  },
  {
    id: 'timeline-compacting-block',
    name: 'CompactingBlock',
    section: 'timeline',
    status: 'canonical',
    summary:
      'A live row at the end of the chat while the context is being compacted. The dashed lines move, the title shimmers and the time it has taken counts up; screen readers also hear why it is running. When the first summary text arrives the row opens by itself, unless you have already opened or closed it for this compaction, and streams it under the line, following the newest lines like the thinking block; the label folds it again. When compaction finishes it goes away and the CompactionDivider appears in its place.',
    guidelines: {
      doUse: [
        'Drive it from the chat session (compactionInProgress), which follows the engine for both kinds of compaction.',
        'Keep it at the end of the chat, after the last turn, where the divider will land.',
      ],
      avoid: [
        'Showing it for a compaction that had nothing to do; the engine sends no state then.',
      ],
    },
    importStatement:
      "import { CompactingBlock } from '../components/chat/timeline/ContextDividers';",
    sourcePath: 'packages/ui/src/components/chat/timeline/ContextDividers.tsx',
    props: [
      {
        name: 'compaction',
        type: '{ manual: boolean, startedAt: number, summaryMd? }',
        description: 'Whether you started it, when, for the elapsed time, and the summary so far.',
      },
      {
        name: 'onOpenSummary',
        type: '() => void',
        description:
          'Opens the summary being written in the side panel, as an icon button under the streaming text.',
      },
      {
        name: 'summaryActive',
        type: 'boolean',
        description: 'The side panel shows this live summary; its icon button stays pressed.',
      },
      {
        name: 'now',
        type: '() => number',
        description: 'Clock for the elapsed time. Tests pass a fixed one.',
      },
    ],
    playground: () => {
      const [manual, setManual] = createSignal(false);
      const [startedAt, setStartedAt] = createSignal(Date.now());
      return (
        <div class="flex w-full flex-col items-center gap-6">
          <SegmentedControl
            ariaLabel="Started by"
            compact
            value={manual() ? 'manual' : 'auto'}
            onChange={(value) => {
              setManual(value === 'manual');
              setStartedAt(Date.now());
            }}
            options={[
              { value: 'auto', label: 'On its own' },
              { value: 'manual', label: 'Compact button' },
            ]}
          />
          <DividerScene>
            <CompactingBlock
              compaction={{ manual: manual(), startedAt: startedAt() }}
              onOpenSummary={() => undefined}
            />
          </DividerScene>
        </div>
      );
    },
    keywords: [
      'compact',
      'compacting',
      'compaction',
      'progress',
      'live',
      'timeline',
      'context',
      'status',
    ],
  },
];
