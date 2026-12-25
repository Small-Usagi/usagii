import type { JSX } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { Checkbox } from '../../../components/primitives/Checkbox';
import { Textarea } from '../../../components/primitives/Textarea';
import {
  AttachmentChip,
  type AttachmentChipPreview,
  Button,
  CheckboxRowList,
  ColorPicker,
  clipAttachmentExcerpt,
  DatePicker,
  DetentSlider,
  InlineAttachmentBar,
  Input,
  NumberStepper,
  PropertyGroup,
  PropertyRow,
  RadioRowList,
  RangeSlider,
  ReorderList,
  SegmentedControl,
  Select,
  StickyActionBar,
  Switch,
  TagChipInput,
  toast,
} from '../../../primitives';
import { TitleInput } from '../../../primitives/form';
import {
  CircleCheck,
  FileTypeIcon,
  GitPullRequest,
  Globe,
  Image,
  IssueDot,
  MessageSquare,
  MessageSquareQuote,
  Pulse,
} from '../../../primitives/icon';
import {
  CornersCompare,
  type CornersMode,
  CornersToggle,
  StaticFloatingSurface,
} from '../concentric';
import type { ComponentDocEntry } from '../types';

const SPEC_MD =
  '# Design spec\n\nThe composer keeps one chip style for every attachment: files, pictures, sessions, pull requests, quotes and browser annotations.\n\n## Chips\n\n- Soft pill, no border\n- File-type icon, name, X\n- Pressing a chip opens a preview\n\n## Previews\n\nText files show their first lines. Long files fade out at the bottom.';
const QUEUE_TS =
  "import { createSignal } from 'solid-js';\n\nexport function useComposerQueue() {\n  const [items, setItems] = createSignal<string[]>([]);\n  const push = (text: string) => setItems((prev) => [...prev, text]);\n  const steer = (index: number) => setItems((prev) => prev.filter((_, i) => i !== index));\n  return { items, push, steer };\n}";

const EFFORT_OPTIONS = [
  { id: 'low', label: 'Low', tickLabel: 'Low' },
  { id: 'medium', label: 'Medium', tickLabel: 'Med' },
  { id: 'high', label: 'High', tickLabel: 'High' },
  { id: 'xhigh', label: 'X-High', tickLabel: 'XHigh' },
  { id: 'max', label: 'Max', tickLabel: 'Max' },
] as const;

const EFFORT_TONES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export const formDocs: readonly ComponentDocEntry[] = [
  {
    id: 'input',
    name: 'Input',
    section: 'forms',
    status: 'canonical',
    summary:
      '36px single-line field on the 12px control radius, with helper text, a clear button, an error state and an eye toggle for passwords.',
    guidelines: {
      doUse: [
        'Use it for one line of text, with a label and helper text when the format matters.',
        'Show the error state with a message that says how to fix it.',
      ],
      avoid: ['Using it for long text; use Textarea.', 'Placeholder text as the only label.'],
    },
    importStatement: "import { Input } from '../primitives';",
    sourcePath: 'packages/ui/src/components/primitives/Input.tsx',
    props: [
      {
        name: 'label',
        type: 'JSX.Element',
        description: 'Required accessible label (hide visually with hideLabel).',
      },
      { name: 'value', type: 'string', description: 'Controlled value.' },
      {
        name: 'type',
        type: '"text" | "search" | "url" | "email" | "password"',
        defaultValue: '"text"',
        description: 'Input type.',
      },
      {
        name: 'clearable',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Shows a trailing clear button when non-empty.',
      },
      {
        name: 'revealable',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Password only: adds an eye button that shows or hides the value.',
      },
      { name: 'helperText', type: 'string', description: 'Muted line under the field.' },
      {
        name: 'maxLength',
        type: 'number',
        description: 'Caps the length of the text and shows a used / max counter.',
      },
      {
        name: 'showCountFrom',
        type: 'number',
        defaultValue: '0',
        description: 'With maxLength, shows the counter only once the text is this long.',
      },
      { name: 'error', type: 'string', description: 'Inline error; replaces the helper text.' },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables interaction.',
      },
      { name: 'onInput', type: '(value: string) => void', description: 'Change callback.' },
    ],
    playground: () => {
      const [url, setUrl] = createSignal('https://api.usagii.dev/v1');
      const [key, setKey] = createSignal('sk-demo-0000');
      const [port, setPort] = createSignal('80a0');
      return (
        <div class="flex flex-col gap-3">
          <Input
            label="API Base URL"
            value={url()}
            clearable
            onInput={setUrl}
            helperText="Clear button appears while the field has text."
          />
          <Input label="API key" type="password" revealable value={key()} onInput={setKey} />
          <Input label="Port" value={port()} onInput={setPort} error="Use digits only." />
          <Input label="Workspace" value="usagii" disabled onInput={() => undefined} />
        </div>
      );
    },
  },
  {
    id: 'textarea',
    name: 'Textarea',
    section: 'forms',
    status: 'canonical',
    summary:
      'Multi-line field that grows with its text from 120px to 360px, with an optional mono face, helper text, error and length limit.',
    guidelines: {
      doUse: [
        'Use it for prompts, notes and anything longer than a line.',
        'Set a length limit when the backend has one, so people see the count.',
      ],
      avoid: [
        'Fixing its height; it grows from 120px to 360px on its own.',
        'Using it for code without the mono face.',
      ],
    },
    importStatement: "import { Textarea } from '../components/primitives/Textarea';",
    sourcePath: 'packages/ui/src/components/primitives/Textarea.tsx',
    props: [
      {
        name: 'label',
        type: 'JSX.Element',
        description: 'Required accessible label (hide visually with hideLabel).',
      },
      { name: 'value', type: 'string', description: 'Controlled value.' },
      {
        name: 'mono',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Uses the code font, for prompts and config.',
      },
      {
        name: 'maxLength',
        type: 'number',
        description: 'Caps the length of the text and shows a used / max counter.',
      },
      {
        name: 'showCountFrom',
        type: 'number',
        defaultValue: '0',
        description: 'With maxLength, shows the counter only once the text is this long.',
      },
      { name: 'helperText', type: 'string', description: 'Muted line under the field.' },
      { name: 'error', type: 'string', description: 'Inline error; replaces the helper text.' },
      { name: 'onInput', type: '(value: string) => void', description: 'Change callback.' },
    ],
    playground: () => {
      const [prompt, setPrompt] = createSignal(
        'Keep changes consistent with docs/DESIGN_SYSTEM.md.',
      );
      const [notes, setNotes] = createSignal('');
      return (
        <div class="flex flex-col gap-3">
          <Textarea label="System Prompt" mono value={prompt()} onInput={setPrompt} />
          <Textarea
            label="Release notes"
            placeholder="What changed in this build?"
            maxLength={280}
            helperText="Up to 280 characters."
            value={notes()}
            onInput={setNotes}
          />
        </div>
      );
    },
  },
  {
    id: 'select',
    name: 'Select',
    section: 'forms',
    status: 'canonical',
    summary:
      'PopoverPortal-backed listbox selector with groups, detail text, badges, and compact 28px mode.',
    guidelines: {
      doUse: [
        'Use it to pick one value from a list of more than about five options.',
        'Group options and add detail text when they need explaining.',
      ],
      avoid: [
        'Using it for two to five options that fit on screen; use SegmentedControl or RadioRowList.',
        'Building a custom dropdown with a popover and buttons.',
      ],
    },
    importStatement: "import { Select } from '../primitives';",
    sourcePath: 'packages/ui/src/components/primitives/Select.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Required label.' },
      {
        name: 'options',
        type: 'readonly SelectOption<T>[]',
        description: '{ value, label, group?, detail?, badge?, disabled? }.',
      },
      {
        name: 'variant',
        type: '"default" | "ghost" | "icon"',
        defaultValue: '"default"',
        description: 'Trigger visual style.',
      },
      {
        name: 'compact',
        type: 'boolean',
        defaultValue: 'false',
        description: '28px height instead of 36px.',
      },
      {
        name: 'corners',
        type: '"token" | "concentric"',
        defaultValue: '"token"',
        description:
          'Option corners: the fixed 8px row token, or parallel to the listbox corner (14 - 6 - 1 = 7px).',
      },
    ],
    playground: () => {
      const [model, setModel] = createSignal('claude-opus-4.6');
      const [corners, setCorners] = createSignal<CornersMode>('token');
      return (
        <div class="flex flex-col gap-4">
          <CornersToggle value={corners()} onChange={setCorners} />
          <Select
            label="Default Model"
            value={model()}
            onChange={setModel}
            corners={corners()}
            options={[
              { value: 'claude-opus-4.6', label: 'Claude Opus 4.6', badge: 'Recommended' },
              { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', detail: 'Fast agentic edits' },
              { value: 'gemini-4-neon', label: 'Gemini 4 Neon', detail: 'Long context' },
            ]}
          />
        </div>
      );
    },
    examples: [
      {
        title: 'Corners: token and concentric side by side',
        render: () => (
          <CornersCompare
            probe='[role="option"]'
            render={(mode) => (
              <StaticFloatingSurface
                role="listbox"
                corners={mode}
                rows={['Claude Opus 4.6', 'GPT-5.3 Codex', 'Gemini 4 Neon']}
              />
            )}
          />
        ),
      },
    ],
  },
  {
    id: 'switch',
    name: 'Switch',
    section: 'forms',
    status: 'canonical',
    summary:
      '36×20px on/off control (role="switch") whose thumb squashes on the snappy spring, with loading, disabled and error states.',
    guidelines: {
      doUse: [
        'Use it for a setting that takes effect at once, such as turning a feature on.',
        'Show the loading state while the change is saved.',
      ],
      avoid: [
        'Using it in a form that saves on submit; use Checkbox there.',
        'Labels that read as questions; say what the setting does.',
      ],
    },
    importStatement: "import { Switch } from '../primitives';",
    sourcePath: 'packages/ui/src/components/primitives/Switch.tsx',
    props: [
      { name: 'checked', type: 'boolean', description: 'Controlled state.' },
      { name: 'label', type: 'JSX.Element', description: 'Visible label to the right.' },
      { name: 'ariaLabel', type: 'string', description: 'Accessible name when there is no label.' },
      {
        name: 'loading',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Shows progress and blocks toggling while a save runs.',
      },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables interaction.',
      },
      { name: 'onChange', type: '(next: boolean) => void', description: 'Change callback.' },
    ],
    playground: () => {
      const [autoVerify, setAutoVerify] = createSignal(true);
      const [telemetry, setTelemetry] = createSignal(false);
      return (
        <div class="flex flex-col gap-2">
          <Switch label="Auto-verify after edits" checked={autoVerify()} onChange={setAutoVerify} />
          <Switch label="Share usage data" checked={telemetry()} onChange={setTelemetry} />
          <Switch label="Saving" checked loading onChange={() => undefined} />
          <Switch label="Managed by policy" checked disabled onChange={() => undefined} />
        </div>
      );
    },
  },
  {
    id: 'checkbox',
    name: 'Checkbox',
    section: 'forms',
    status: 'canonical',
    summary:
      '16×16px box on a 5px radius with a check mark, an indeterminate (mixed) state, and disabled and error states.',
    guidelines: {
      doUse: [
        'Use it for yes or no choices in a form, and for picking several items.',
        'Use the mixed state for a parent that has some children picked.',
      ],
      avoid: [
        'Using it for settings that apply at once; use Switch.',
        'A single checkbox for picking one of several options; use RadioRowList.',
      ],
    },
    importStatement: "import { Checkbox } from '../components/primitives/Checkbox';",
    sourcePath: 'packages/ui/src/components/primitives/Checkbox.tsx',
    props: [
      { name: 'checked', type: 'boolean', description: 'Controlled state.' },
      { name: 'label', type: 'JSX.Element', description: 'Visible label to the right.' },
      {
        name: 'indeterminate',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Sets aria-checked="mixed", for a parent of partly checked rows.',
      },
      {
        name: 'required',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Marks the box as required.',
      },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables interaction.',
      },
      { name: 'onChange', type: '(next: boolean) => void', description: 'Change callback.' },
    ],
    playground: () => {
      const [untracked, setUntracked] = createSignal(true);
      const [mixed, setMixed] = createSignal(false);
      return (
        <div class="flex flex-col gap-2">
          <Checkbox label="Include untracked files" checked={untracked()} onChange={setUntracked} />
          <Checkbox
            label="Indeterminate selection"
            checked={mixed()}
            indeterminate={!mixed()}
            onChange={setMixed}
          />
          <Checkbox label="Locked option" checked disabled onChange={() => undefined} />
        </div>
      );
    },
  },
  {
    id: 'segmented-control',
    name: 'SegmentedControl',
    section: 'forms',
    status: 'canonical',
    summary:
      '32px pill track (28px compact) with spring-animated sliding indicator for 2–5 mutually exclusive modes.',
    guidelines: {
      doUse: [
        'Use it for two to five modes that switch a view or a setting at once.',
        'Keep labels short, one or two words.',
        'Give every option an icon or none: a 14px glyph before each label (the sessions pane’s Active / Done).',
      ],
      avoid: [
        'More than five segments; use Select.',
        'Using it for navigation between pages; use Tabs.',
        'Icon-only segments: the label is the accessible name, so keep it.',
      ],
    },
    importStatement: "import { SegmentedControl } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/SegmentedControl.tsx',
    props: [
      {
        name: 'options',
        type: 'readonly SegmentOption<T>[]',
        description:
          '{ value, label, icon?, disabled? }. icon is a () => JSX.Element glyph shown before the label in .ura-segmented-icon (14px, aria-hidden).',
      },
      {
        name: 'variant',
        type: '"neutral" | "accent"',
        defaultValue: '"neutral"',
        description: 'Indicator fill style.',
      },
      {
        name: 'compact',
        type: 'boolean',
        defaultValue: 'false',
        description: '28px height instead of 32px.',
      },
    ],
    playground: () => {
      const [view, setView] = createSignal<'split' | 'unified' | 'preview'>('split');
      const [variant, setVariant] = createSignal<'neutral' | 'accent'>('neutral');
      const [sessionView, setSessionView] = createSignal<'active' | 'done'>('active');
      return (
        <div class="flex flex-col gap-3">
          <SegmentedControl
            ariaLabel="Diff view mode"
            variant={variant()}
            value={view()}
            onChange={setView}
            options={[
              { value: 'split', label: 'Split' },
              { value: 'unified', label: 'Unified' },
              { value: 'preview', label: 'Preview' },
            ]}
          />
          <SegmentedControl
            ariaLabel="Indicator variant"
            compact
            value={variant()}
            onChange={setVariant}
            options={[
              { value: 'neutral', label: 'neutral' },
              { value: 'accent', label: 'accent' },
            ]}
          />
          <SegmentedControl
            ariaLabel="Session view (with icons)"
            compact
            variant={variant()}
            value={sessionView()}
            onChange={setSessionView}
            options={[
              {
                value: 'active',
                label: 'Active',
                icon: () => <Pulse class="stroke-icon w-3.5 h-3.5 shrink-0" />,
              },
              {
                value: 'done',
                label: 'Done',
                icon: () => <CircleCheck class="stroke-icon w-3.5 h-3.5 shrink-0" />,
              },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'radio-row-list',
    name: 'RadioRowList',
    section: 'forms',
    status: 'canonical',
    summary:
      'Stacked 8px exclusive-choice radio rows with a soft-spring sliding selection highlight, an accent radio ring that thickens round a dark centre with a soft glow, descriptions, and inline disabled reasons.',
    guidelines: {
      doUse: [
        'Use it to pick one option when each needs a description.',
        'Say why an option is off with its disabled reason.',
      ],
      avoid: [
        'Using it for many short options; use Select.',
        'Picking several options; use CheckboxRowList.',
      ],
    },
    importStatement: "import { RadioRowList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/RadioRowList.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Accessible radiogroup label.' },
      {
        name: 'options',
        type: 'readonly RadioRowOption[]',
        description: '{ id, label, description?, disabledReason?, disabled? }.',
      },
      { name: 'value', type: 'string | null', description: 'Controlled selected option ID.' },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables all rows while keeping reasons visible.',
      },
      {
        name: 'onChange',
        type: '(id: string) => void',
        description: 'Called when a row is chosen.',
      },
    ],
    playground: () => {
      const [route, setRoute] = createSignal<string | null>('binary');
      return (
        <RadioRowList
          label="Authentication Route"
          value={route()}
          onChange={setRoute}
          options={[
            {
              id: 'binary',
              label: 'Official Binary',
              description: 'Uses signed local CLI credentials.',
            },
            { id: 'apikey', label: 'Direct API Key', description: 'Bring your own provider key.' },
            {
              id: 'enterprise',
              label: 'SSO Proxy',
              disabledReason: 'Requires enterprise license.',
            },
          ]}
        />
      );
    },
  },
  {
    id: 'checkbox-row-list',
    name: 'CheckboxRowList',
    section: 'forms',
    status: 'canonical',
    summary:
      'Multi-select sibling of RadioRowList: stacked 8px rows with a bold label, description and trailing squircle check; picked rows fill amber with an accent edge.',
    guidelines: {
      doUse: [
        'Use it to pick several options that each need a title and a description.',
        'Show how many are picked when the list is long.',
      ],
      avoid: [
        'Using it for a single yes or no; use Checkbox.',
        'Mixing it with radio rows in the same group.',
      ],
    },
    importStatement: "import { CheckboxRowList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/CheckboxRowList.tsx',
    keywords: ['checkbox', 'multi-select', 'multiple choice', 'rows', 'list'],
    props: [
      { name: 'label', type: 'string', description: 'Accessible group label.' },
      {
        name: 'options',
        type: 'readonly CheckboxRowOption[]',
        description: '{ id, label, description?, disabledReason?, disabled? }.',
      },
      {
        name: 'value',
        type: 'readonly string[]',
        description: 'Controlled picked option IDs, in pick order.',
      },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables all rows while keeping reasons visible.',
      },
      {
        name: 'onChange',
        type: '(next, id, checked) => void',
        description: 'Asks for the next set of picks after a row is toggled.',
      },
    ],
    playground: () => {
      const [picked, setPicked] = createSignal<readonly string[]>(['read']);
      return (
        <CheckboxRowList
          label="Subagent capabilities"
          value={picked()}
          onChange={(next) => setPicked(next)}
          options={[
            { id: 'read', label: 'Read files', description: 'Inspect source under packages/ui' },
            { id: 'tests', label: 'Run tests', description: 'Runs changed UI specs only' },
            { id: 'diff', label: 'Git diff', description: 'Reads uncommitted hunks' },
            {
              id: 'push',
              label: 'Push branches',
              disabledReason: 'Needs a connected GitHub account.',
            },
          ]}
        />
      );
    },
  },
  {
    id: 'detent-slider',
    name: 'DetentSlider',
    section: 'forms',
    status: 'canonical',
    summary:
      'Magnetic effort detent slider with real 24×24 draggable knob, breakaway stretch physics, and effort gradient fills.',
    guidelines: {
      doUse: [
        'Use it for effort or other settings with a few named steps.',
        'Label each step so people know what it means.',
      ],
      avoid: [
        'Using it for free numeric values; use RangeSlider.',
        'More than about five detents.',
      ],
    },
    importStatement: "import { DetentSlider } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/DetentSlider.tsx',
    props: [
      {
        name: 'options',
        type: 'readonly DetentOption[]',
        description: '≥2 steps ({ id, label, tickLabel? }).',
      },
      { name: 'value', type: 'number', description: 'Controlled step index.' },
      {
        name: 'tone',
        type: '"default"|"low"|"medium"|"high"|"xhigh"|"max"',
        defaultValue: '"default"',
        description: 'Effort gradient fill & glow.',
      },
      {
        name: 'sparkles',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Animated shimmer dots along track.',
      },
      {
        name: 'hideTicks',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Hides tick labels beneath track.',
      },
    ],
    playground: () => {
      const [idx, setIdx] = createSignal(2);
      const [sparkles, setSparkles] = createSignal(true);
      const [hideTicks, setHideTicks] = createSignal(false);
      const [disabled, setDisabled] = createSignal(false);

      return (
        <div class="flex flex-col gap-4">
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <DetentSlider
              ariaLabel="Reasoning effort"
              options={EFFORT_OPTIONS}
              value={idx()}
              tone={EFFORT_TONES[idx()] ?? 'default'}
              sparkles={sparkles()}
              hideTicks={hideTicks()}
              disabled={disabled()}
              onChange={setIdx}
            />
          </div>
          <div class="flex flex-wrap items-center gap-4">
            <Switch label="Sparkles" checked={sparkles()} onChange={setSparkles} />
            <Switch label="Hide ticks" checked={hideTicks()} onChange={setHideTicks} />
            <Switch label="Disabled" checked={disabled()} onChange={setDisabled} />
          </div>
        </div>
      );
    },
  },
  {
    id: 'range-slider',
    name: 'RangeSlider',
    section: 'forms',
    status: 'canonical',
    summary:
      "Numeric range slider: label with a muted hint, a mono value pill, a thin accent track and a round ringed thumb that grows while dragged. With few steps it is magnetic, using DetentSlider's motion: the thumb leans and stretches toward the pointer, then springs onto the nearest step. With many steps, or continuous set, it follows the pointer 1:1 and eases smoothly when you click the track.",
    guidelines: {
      doUse: [
        'Use it for numeric values within a range, with a unit or hint in the label.',
        'Keep few steps magnetic and use continuous for fine values.',
      ],
      avoid: [
        'Using it when people need an exact number; pair it with NumberStepper or use that instead.',
        'Hiding the value pill.',
      ],
    },
    importStatement: "import { RangeSlider } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/RangeSlider.tsx',
    props: [
      { name: 'value', type: 'number', description: 'Current numeric value.' },
      {
        name: 'min / max / step',
        type: 'number',
        defaultValue: '0 / 100 / 1',
        description: 'Range bounds and step.',
      },
      { name: 'label', type: 'JSX.Element', description: 'Heading above the track.' },
      {
        name: 'hint',
        type: 'string',
        description: 'Muted words after the label, shown in parentheses, e.g. continuous.',
      },
      { name: 'valueText', type: 'string', description: 'Readout in the value pill.' },
      {
        name: 'valueTone',
        type: "'accent' | 'success' | 'neutral'",
        defaultValue: "'accent'",
        description: 'Tint of the value pill.',
      },
      {
        name: 'continuous',
        type: 'boolean',
        defaultValue: 'true when there are more than 50 steps',
        description:
          'Smooth motion that follows the pointer. Set false for the magnetic step snap borrowed from DetentSlider.',
      },
    ],
    playground: () => {
      const [temp, setTemp] = createSignal(0.64);
      return (
        <RangeSlider
          ariaLabel="Temperature"
          label="Temperature"
          hint="continuous"
          value={temp()}
          min={0}
          max={1}
          step={0.01}
          valueText={temp().toFixed(2)}
          onChange={setTemp}
        />
      );
    },
    examples: [
      {
        title: 'Magnetic steps',
        render: () => {
          const [level, setLevel] = createSignal(2);
          return (
            <RangeSlider
              ariaLabel="Effort"
              label="Effort"
              hint="magnetic"
              value={level()}
              min={0}
              max={4}
              step={1}
              continuous={false}
              valueText={`Level ${level()}`}
              onChange={setLevel}
            />
          );
        },
      },
      {
        title: 'Percent with a neutral pill',
        render: () => {
          const [budget, setBudget] = createSignal(65);
          return (
            <RangeSlider
              ariaLabel="Context budget"
              label="Context Budget"
              value={budget()}
              min={10}
              max={100}
              step={5}
              valueText={`${budget()}%`}
              valueTone="neutral"
              onChange={setBudget}
            />
          );
        },
      },
      {
        title: 'Disabled',
        render: () => (
          <RangeSlider
            ariaLabel="Mic gain"
            label="Mic gain"
            hint="locked by policy"
            value={40}
            valueText="40%"
            disabled
            onChange={() => undefined}
          />
        ),
      },
    ],
  },
  {
    id: 'number-stepper',
    name: 'NumberStepper',
    section: 'forms',
    status: 'canonical',
    summary:
      'Increment/decrement numeric stepper with unit suffix and optional reset-to-default button.',
    guidelines: {
      doUse: [
        'Use it for small exact numbers, such as counts and limits.',
        'Add the reset button when there is a sensible default.',
      ],
      avoid: [
        'Using it for large ranges where a slider is quicker.',
        'Leaving off the unit when the number has one.',
      ],
    },
    importStatement: "import { NumberStepper } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/NumberStepper.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Required accessible label.' },
      { name: 'value', type: 'number', description: 'Controlled numeric value.' },
      { name: 'min / max', type: 'number', description: 'Required lower and upper bounds.' },
      {
        name: 'step',
        type: 'number',
        defaultValue: '1',
        description: 'Increment step (floored at 1).',
      },
      {
        name: 'unit',
        type: 'string',
        description: 'Optional trailing unit label (e.g. "workers", "ms").',
      },
      {
        name: 'defaultValue',
        type: 'number',
        description: 'Shows a reset button whenever value differs from default.',
      },
      {
        name: 'onChange',
        type: '(value: number) => void',
        description: 'Called on step or reset.',
      },
    ],
    playground: () => {
      const [workers, setWorkers] = createSignal(6);
      return (
        <NumberStepper
          ariaLabel="Max parallel workers"
          value={workers()}
          min={1}
          max={16}
          defaultValue={6}
          unit="workers"
          onChange={setWorkers}
        />
      );
    },
  },
  {
    id: 'tag-chip-input',
    name: 'TagChipInput',
    section: 'forms',
    status: 'canonical',
    summary:
      'Multi-tag 9999px pill chip editor inside a recessed 12px control container with Enter/comma commit and Backspace pop.',
    guidelines: {
      doUse: [
        'Use it for short lists of free values, such as labels or hosts.',
        'Tell people that Enter or a comma adds a tag.',
      ],
      avoid: [
        'Using it for picking from a known list; use CheckboxRowList or Select.',
        'Long values that do not fit a chip.',
      ],
    },
    importStatement: "import { TagChipInput } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/TagChipInput.tsx',
    props: [
      { name: 'tags', type: 'readonly string[]', description: 'Controlled tag list.' },
      { name: 'label', type: 'string', description: 'Optional visible field label.' },
      {
        name: 'placeholder',
        type: 'string',
        defaultValue: '"Add tag..."',
        description: 'Placeholder shown when empty.',
      },
      { name: 'maxTags', type: 'number', description: 'Optional maximum tag count.' },
      {
        name: 'disabled / error',
        type: 'boolean / string',
        description: 'Disabled or validation error state.',
      },
      {
        name: 'onChange',
        type: '(nextTags: string[]) => void',
        description: 'Called on add or remove.',
      },
    ],
    playground: () => {
      const [tags, setTags] = createSignal<string[]>(['solid-2.0', 'primitives', 'design-system']);
      return <TagChipInput label="Workspace Tags" tags={tags()} onChange={setTags} />;
    },
  },
  {
    id: 'property-group',
    name: 'PropertyGroup & PropertyRow',
    section: 'forms',
    status: 'canonical',
    summary:
      '14px --ura-radius-floating settings card with hairline-divided label/description/control rows.',
    guidelines: {
      doUse: [
        'Use it on settings pages: one group per topic, one row per setting.',
        'Give each row a description when the label alone is not enough.',
      ],
      avoid: [
        'Nesting groups inside each other.',
        'Putting full forms with submit buttons inside a row.',
      ],
    },
    importStatement: "import { PropertyGroup, PropertyRow } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/form/PropertyRow.tsx',
    props: [
      { name: 'label', type: 'JSX.Element', description: 'Group heading or row label.' },
      {
        name: 'description',
        type: 'JSX.Element',
        description: 'PropertyRow: secondary helper line.',
      },
      {
        name: 'layout',
        type: '"rows" | "grid" / "inline" | "stacked"',
        defaultValue: '"rows" / "inline"',
        description: 'Group or row arrangement.',
      },
      {
        name: 'bare / inset',
        type: 'boolean',
        defaultValue: 'false',
        description: 'PropertyGroup surface framing options.',
      },
      {
        name: 'settingId',
        type: 'string',
        description: 'PropertyRow search anchor (data-setting-id).',
      },
    ],
    playground: () => {
      const [notify, setNotify] = createSignal(true);
      const [compact, setCompact] = createSignal(false);
      return (
        <PropertyGroup label="Workspace Preferences">
          <PropertyRow
            label="Desktop notifications"
            description="Notify when long agent turns finish."
          >
            <Switch ariaLabel="Desktop notifications" checked={notify()} onChange={setNotify} />
          </PropertyRow>
          <PropertyRow
            label="Compact density"
            description="Tighten vertical rhythm in side drawers."
          >
            <Switch ariaLabel="Compact density" checked={compact()} onChange={setCompact} />
          </PropertyRow>
        </PropertyGroup>
      );
    },
  },
  {
    id: 'date-picker',
    name: 'DatePicker',
    section: 'forms',
    status: 'canonical',
    summary:
      '12px rounded-control trigger opening a frosted GlassPopover ISO calendar grid (YYYY-MM-DD).',
    guidelines: {
      doUse: [
        'Use it for picking a single date, stored as YYYY-MM-DD.',
        'Expect the trigger to show the ISO date as stored; it has no display format or locale yet.',
      ],
      avoid: [
        'Using it for times or ranges it does not support.',
        'Typing your own date format into an Input instead.',
      ],
    },
    importStatement: "import { DatePicker } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/DatePicker.tsx',
    props: [
      { name: 'value', type: 'string', description: 'Controlled ISO date string (YYYY-MM-DD).' },
      {
        name: 'onChange',
        type: '(value: string) => void',
        description: 'Called when a date is picked.',
      },
      {
        name: 'placeholder / ariaLabel',
        type: 'string',
        description: 'Empty placeholder and accessible label.',
      },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables the trigger.',
      },
    ],
    playground: () => {
      const [date, setDate] = createSignal('2026-12-12');
      return (
        <div class="ura-kit-narrow flex flex-col gap-2">
          <DatePicker ariaLabel="Release date" value={date()} onChange={setDate} />
          <span class="text-caption font-code text-fg-muted">Selected: {date()}</span>
        </div>
      );
    },
  },
  {
    id: 'color-picker',
    name: 'ColorPicker',
    section: 'forms',
    status: 'canonical',
    summary:
      '12px rounded-control trigger opening a frosted GlassPopover HSV + hex (#RRGGBB) picker with preset swatches.',
    guidelines: {
      doUse: [
        'Use it for theme and accent colours, with preset swatches first.',
        'Store the value as #RRGGBB.',
      ],
      avoid: [
        'Using it where a semantic tone would do; tones keep contrast safe.',
        'Free colour picking for status colours.',
      ],
    },
    importStatement: "import { ColorPicker } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ColorPicker.tsx',
    props: [
      { name: 'value', type: 'string', description: 'Controlled hex colour (#RRGGBB).' },
      {
        name: 'onChange',
        type: '(hex: string) => void',
        description: 'Called on swatch, saturation, hue, or hex input change.',
      },
      {
        name: 'ariaLabel / disabled',
        type: 'string / boolean',
        description: 'Accessible label and disabled state.',
      },
    ],
    playground: () => {
      const [hex, setHex] = createSignal('#e5a31a');
      return (
        <div class="ura-kit-narrow flex flex-col gap-2">
          <ColorPicker ariaLabel="Accent colour" value={hex()} onChange={setHex} />
          <span class="text-caption font-code text-fg-muted">Hex: {hex()}</span>
        </div>
      );
    },
  },
  {
    id: 'attachment-chip',
    name: 'AttachmentChip',
    section: 'forms',
    status: 'canonical',
    summary:
      'The one chip for anything attached to a message: a file, a picture, a browser annotation, a quote, a session, or a pull request or issue. A soft pill with an icon, the name and an optional X. Pressing it opens a short preview above it: what it is, its full name, a picture or a passage when there is one, and a few facts. The composer, sent messages, GenUI quote chips, the GitHub attach window and InlineAttachmentBar all use it.',
    guidelines: {
      doUse: [
        'Give each kind its own icon: the file-type icon for files, a picture for images, a globe for annotations.',
        'Pass a preview, so pressing the chip shows what was attached without leaving the chat.',
        'Mark a file or pull request that could not be read with data-failed, which draws a red outline.',
      ],
      avoid: [
        'Adding a class to restyle it; the chip has one look everywhere.',
        'Putting buttons in the preview; it only shows what was attached.',
      ],
    },
    importStatement: "import { AttachmentChip } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/AttachmentChip.tsx',
    props: [
      {
        name: 'label',
        type: 'string',
        description: 'The name in the chip; it truncates past 220px.',
      },
      { name: 'icon', type: 'JSX.Element', description: 'The kind icon in front of the name.' },
      {
        name: 'preview',
        type: '{ kind, title?, meta?, imageUrl?, imageAlt?, body? }',
        description: 'Makes the chip a button that opens this preview above it.',
      },
      {
        name: 'onRemove / removeLabel',
        type: '() => void / string',
        description: 'Shows the X and names it for screen readers.',
      },
      {
        name: 'open',
        type: 'button attributes',
        description:
          'Gives the label its own button behaviour instead of the preview, such as a menu.',
      },
      {
        name: 'data',
        type: 'Record<data-*, string>',
        description: 'State attributes on the chip, such as data-failed="true".',
      },
      { name: 'as', type: "'span' | 'li'", description: 'Element to render; li inside a list.' },
    ],
    playground: () => {
      const [removable, setRemovable] = createSignal(true);
      const [gone, setGone] = createSignal<readonly string[]>([]);
      const picture =
        'data:image/svg+xml;utf8,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="168"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#f4c9a8"/><stop offset="1" stop-color="#b9c9f2"/></linearGradient></defs><rect width="320" height="168" fill="url(#g)"/><rect x="24" y="24" width="140" height="18" rx="9" fill="#fff" opacity=".8"/><rect x="24" y="56" width="272" height="88" rx="10" fill="#fff" opacity=".55"/></svg>',
        );
      const chips: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
        readonly icon: () => JSX.Element;
        readonly preview: AttachmentChipPreview;
        readonly failed?: boolean;
      }> = [
        {
          id: 'file',
          label: 'design-spec.md',
          icon: () => <FileTypeIcon path="design-spec.md" class="w-3 h-3 shrink-0" />,
          preview: {
            kind: 'File',
            meta: ['docs/design-spec.md', '4.7 KB'],
            excerpt: clipAttachmentExcerpt(SPEC_MD, false, true),
          },
        },
        {
          id: 'code',
          label: 'useComposerQueue.ts',
          icon: () => <FileTypeIcon path="useComposerQueue.ts" class="w-3 h-3 shrink-0" />,
          preview: {
            kind: 'File',
            meta: ['src/lib/useComposerQueue.ts', '1.2 KB'],
            excerpt: clipAttachmentExcerpt(QUEUE_TS, true),
          },
        },
        {
          id: 'image',
          label: 'screenshot.png',
          icon: () => <Image class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />,
          preview: { kind: 'Image', meta: ['1280 × 672', '125.4 KB'], imageUrl: picture },
        },
        {
          id: 'annotation',
          label: 'Button · localhost:5173',
          icon: () => <Globe class="w-3 h-3 shrink-0" aria-hidden="true" />,
          preview: {
            kind: 'Browser annotation',
            title: 'Save button on Settings',
            imageUrl: picture,
            meta: ['localhost:5173/settings'],
            body: 'This sits too close to the footer. Give it the same gap as Cancel.',
          },
        },
        {
          id: 'quote',
          label: 'Revenue by region',
          icon: () => (
            <MessageSquareQuote class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
          ),
          preview: {
            kind: 'Quote',
            meta: ['From the chart above'],
            body: 'Why did APAC drop in March when the other regions grew?',
          },
        },
        {
          id: 'session',
          label: 'Auth refactor plan',
          icon: () => <MessageSquare class="w-3 h-3 shrink-0" aria-hidden="true" />,
          preview: {
            kind: 'Session',
            meta: ['Claude Code', '42 messages', 'Yesterday'],
            body: 'Moved token refresh into the session store and dropped the old middleware.',
          },
        },
        {
          id: 'pr',
          label: '#191 Smooth harness wave',
          icon: () => <GitPullRequest class="w-3 h-3 shrink-0" aria-hidden="true" />,
          preview: {
            kind: 'Pull request',
            title: 'Smooth harness wave, in-composer queue, in-place compaction summary',
            meta: ['Small-Usagi/usagii#191', 'Open', '+741 −333'],
          },
        },
        {
          id: 'issue',
          label: '#188 Long chats load only 1,024 rows',
          icon: () => <IssueDot class="w-3 h-3 shrink-0" aria-hidden="true" />,
          preview: { kind: 'Issue', meta: ['Small-Usagi/usagii#188', 'Open'] },
        },
        {
          id: 'failed',
          label: '#77 Could not read',
          icon: () => <GitPullRequest class="w-3 h-3 shrink-0" aria-hidden="true" />,
          preview: { kind: 'Pull request', meta: ['This pull request could not be read.'] },
          failed: true,
        },
      ];
      return (
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-1.5">
            <For each={chips.filter((chip) => !gone().includes(chip.id))}>
              {(chip) => (
                <AttachmentChip
                  icon={chip.icon()}
                  label={chip.label}
                  title={chip.label}
                  preview={chip.preview}
                  previewLabel={`Preview ${chip.label}`}
                  data={chip.failed ? { 'data-failed': 'true' } : undefined}
                  onRemove={removable() ? () => setGone((g) => [...g, chip.id]) : undefined}
                  removeLabel={`Remove ${chip.label}`}
                />
              )}
            </For>
          </div>
          <div class="flex items-center gap-2">
            <Button size="xs" variant="secondary" onClick={() => setRemovable((v) => !v)}>
              {removable() ? 'Hide the X' : 'Show the X'}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setGone([])}>
              Bring all back
            </Button>
          </div>
        </div>
      );
    },
  },
  {
    id: 'inline-attachment-bar',
    name: 'InlineAttachmentBar',
    section: 'forms',
    status: 'canonical',
    summary:
      'Compact attachment tray with a file picker and a row of AttachmentChip pills, for forms and GenUI response bars. Pressing a chip previews the file: its size, and the picture for an image.',
    guidelines: {
      doUse: [
        'Use it in forms and GenUI response bars where people attach files to an answer.',
        'Show each file as a removable pill.',
      ],
      avoid: [
        'Using it in the composer; the composer shows attachments as chips in line with the text.',
        'Uploading on pick before the form is sent.',
      ],
    },
    importStatement: "import { InlineAttachmentBar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/InlineAttachmentBar.tsx',
    props: [
      {
        name: 'attachments',
        type: 'readonly InlineAttachmentItem[]',
        description: 'Current attached files ({ id, name, mimeType, sizeBytes, dataUrl? }).',
      },
      {
        name: 'onAdd / onRemove',
        type: 'function',
        description: 'Callbacks to append or remove attachments.',
      },
      {
        name: 'maxAttachments',
        type: 'number',
        description: 'Optional upper cap on attached files.',
      },
    ],
    playground: () => {
      let seq = 3;
      const [files, setFiles] = createSignal<
        Array<{ id: string; name: string; mimeType: string; sizeBytes: number; dataUrl?: string }>
      >([
        {
          id: 'f1',
          name: 'design-spec.md',
          mimeType: 'text/markdown',
          sizeBytes: 4820,
          dataUrl: `data:text/markdown;charset=utf-8,${encodeURIComponent(SPEC_MD)}`,
        },
        { id: 'f2', name: 'screenshot.png', mimeType: 'image/png', sizeBytes: 128400 },
      ]);
      return (
        <div class="flex flex-col gap-3">
          <InlineAttachmentBar
            attachments={files()}
            onAdd={(added) => setFiles((prev) => [...prev, ...added])}
            onRemove={(id) => setFiles((prev) => prev.filter((f) => f.id !== id))}
          />
          <div>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                const n = seq++;
                setFiles((prev) => [
                  ...prev,
                  {
                    id: `sample-${n}`,
                    name: n % 2 === 0 ? `trace-${n}.json` : `capture-${n}.png`,
                    mimeType: n % 2 === 0 ? 'application/json' : 'image/png',
                    sizeBytes: 3200 * n,
                  },
                ]);
              }}
            >
              Add sample file
            </Button>
          </div>
        </div>
      );
    },
  },
  {
    id: 'sticky-action-bar',
    name: 'StickyActionBar',
    section: 'forms',
    status: 'canonical',
    summary:
      'Floating sticky pill bar for contextual actions (Discard/Save on dirty forms, Clear/Send on review comments). Rises in on the popover spring and sinks out on the bloom close curve.',
    guidelines: {
      doUse: [
        'Use it for Discard and Save on a form with unsaved changes, or Clear and Send on review comments.',
        'Show it only while there is something to save or send.',
      ],
      avoid: [
        'Keeping it on screen when nothing has changed.',
        'Putting more than two or three actions in it.',
      ],
    },
    importStatement: "import { StickyActionBar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/form/StickyActionBar.tsx',
    props: [
      {
        name: 'visible',
        type: 'boolean',
        description: 'Shows the bar; toggling it runs the enter and exit motion.',
      },
      { name: 'label', type: 'string', description: 'Status message (e.g. "Unsaved changes").' },
      {
        name: 'actions',
        type: 'JSX.Element',
        description: 'Trailing buttons, e.g. a secondary Discard and a primary Save.',
      },
      {
        name: 'showDot / compact',
        type: 'boolean',
        description: 'Leading accent dot (default on) and fit-content width.',
      },
    ],
    playground: () => {
      const [dirty, setDirty] = createSignal(true);
      return (
        <div class="flex flex-col gap-3">
          <Switch label="Unsaved changes" checked={dirty()} onChange={setDirty} />
          <StickyActionBar
            visible={dirty()}
            label="You have unsaved changes"
            actions={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setDirty(false);
                    toast.info('Discarded changes');
                  }}
                >
                  Discard
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setDirty(false);
                    toast.success('Saved changes');
                  }}
                >
                  Save changes
                </Button>
              </>
            }
          />
        </div>
      );
    },
  },
  {
    id: 'title-input',
    name: 'TitleInput',
    section: 'forms',
    status: 'canonical',
    summary:
      'One-line field that reads as the title of what is being edited: plain large text until it is hovered or typed in, with an optional fixed sign such as / or $ before it.',
    guidelines: {
      doUse: ['Use it once on a page that edits one named thing, inside a labelled stacked row.'],
      avoid: ['Using it for ordinary settings fields, or without a visible label near it.'],
    },
    importStatement: "import { TitleInput } from '../primitives/form';",
    sourcePath: 'packages/ui/src/primitives/form/TitleInput.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Accessible name of the field.' },
      { name: 'value / onInput', type: 'string', description: 'The text and each change to it.' },
      {
        name: 'prefix',
        type: 'string',
        description: 'Fixed sign before the text, not in the value.',
      },
      {
        name: 'error',
        type: 'string',
        description: 'Message under the field; turns the border red.',
      },
      { name: 'autofocus', type: 'boolean', description: 'Puts the caret here when it appears.' },
    ],
    playground: () => {
      const [name, setName] = createSignal('fix-tests');
      return (
        <TitleInput
          label="Name"
          prefix="/"
          placeholder="fix-tests"
          value={name()}
          error={name() === '' ? 'Write a name.' : undefined}
          onInput={setName}
        />
      );
    },
  },
  {
    id: 'reorder-list',
    name: 'ReorderList',
    section: 'forms',
    status: 'canonical',
    summary:
      'Domain-free drag-and-drop & keyboard reorderable list with FLIP sibling glides and accessible up/down move buttons.',
    guidelines: {
      doUse: [
        'Use it when the order of items matters and people set it, such as fallback models.',
        'Keep the up and down buttons, so the order can be changed from the keyboard.',
      ],
      avoid: [
        'Using it for lists sorted by a rule; sort them instead.',
        'Adding your own drag handlers on top of it.',
      ],
    },
    importStatement: "import { ReorderList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/reorder/ReorderList.tsx',
    props: [
      { name: 'items', type: 'readonly T[]', description: 'Ordered items array.' },
      { name: 'getId', type: '(item: T) => string', description: 'Stable key extractor.' },
      {
        name: 'onReorder',
        type: '(nextIds, movedId, from, to) => void',
        description: 'Called when order changes via drag, arrow keys, or buttons.',
      },
      {
        name: 'renderItem',
        type: '(item, ctx) => JSX.Element',
        description: 'Row content renderer.',
      },
    ],
    playground: () => {
      const [items, setItems] = createSignal([
        { id: 'claude', label: 'Claude Opus 4.6', detail: 'Primary' },
        { id: 'gemini', label: 'Gemini 4 Neon', detail: 'Fast' },
        { id: 'deepseek', label: 'DeepSeek V4.1 Flash', detail: 'Explore' },
      ]);
      return (
        <ReorderList
          ariaLabel="Model priority"
          dragHandleLabel={(item) => `Drag to reorder ${item.label}`}
          showMoveButtons={false}
          items={items()}
          getId={(item) => item.id}
          onReorder={(nextIds) => {
            setItems((prev) => {
              const byId = new Map(prev.map((i) => [i.id, i]));
              return nextIds
                .map((id) => byId.get(id))
                .filter((i): i is NonNullable<typeof i> => i !== undefined);
            });
          }}
          renderItem={(item) => (
            <div class="flex items-center justify-between gap-2 w-full">
              <span class="text-caption font-label text-fg-primary">{item.label}</span>
              <span class="text-caption font-code text-fg-muted">{item.detail}</span>
            </div>
          )}
        />
      );
    },
  },
];
