import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { SegmentedControl } from '../../../primitives';
import { ComputerControlPill } from '../../../primitives/webview-surface';
import type { ComponentDocEntry } from '../types';

type ControlState = 'control' | 'paused';

function ComputerControlDemo(): JSX.Element {
  const [state, setState] = createSignal<ControlState>('control');
  return (
    <div class="flex flex-col items-center gap-5 w-full">
      <SegmentedControl<ControlState>
        ariaLabel="State"
        value={state()}
        options={[
          { value: 'control', label: 'In control' },
          { value: 'paused', label: 'You stepped in' },
        ]}
        onChange={setState}
      />
      <ComputerControlPill
        paused={state() === 'paused'}
        labels={{
          group: 'Computer use',
          status: state() === 'paused' ? 'Paused in Notepad' : 'Controlling Notepad',
          goOn: 'Go on',
          stop: 'Stop everything',
        }}
        keys={['Ctrl', 'Alt', 'Esc']}
        onGoOn={() => setState('control')}
        onStop={() => setState('paused')}
      />
    </div>
  );
}

export const computerControlDocs: readonly ComponentDocEntry[] = [
  {
    id: 'computer-control-pill',
    name: 'Computer control pill',
    section: 'workspace',
    status: 'canonical',
    summary:
      'A small window over other apps while an agent controls one: which app, and how to stop it.',
    importStatement: "import { ComputerControlPill } from '../primitives/webview-surface';",
    sourcePath: 'packages/ui/src/primitives/webview-surface/ComputerControlPill.tsx',
    playground: () => <ComputerControlDemo />,
    guidelines: {
      doUse: ['Only while an agent has control or waits for your yes to go on.'],
      avoid: ['Inside the app: a browser tab has the browser control pill.'],
    },
    props: [
      {
        name: 'paused',
        type: 'boolean',
        description: 'The user stepped in. Shows Go on in place of the stop shortcut.',
      },
      {
        name: 'labels',
        type: 'ComputerControlPillLabels',
        description: 'Texts, already in the right language.',
      },
      {
        name: 'keys',
        type: 'readonly string[]',
        description: 'Key caps of the stop shortcut in effect.',
      },
      { name: 'onGoOn', type: '() => void', description: 'Go on was pressed.' },
      { name: 'onStop', type: '() => void', description: 'Stop everything was pressed.' },
    ],
    keywords: ['computer use', 'stop', 'tray', 'abort'],
  },
];
