import { HoldToConfirmButton, toast } from '../../../primitives';
import { Trash2 } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

export const holdToConfirmDoc: ComponentDocEntry = {
  id: 'hold-to-confirm',
  name: 'HoldToConfirmButton',
  section: 'buttons',
  status: 'canonical',
  summary:
    'Tactile press-and-hold confirmation button (1150ms default) for destructive or irreversible actions.',
  guidelines: {
    doUse: [
      'Use it for actions that cannot be undone, such as discarding work or deleting data.',
      'Say in the label what will happen, such as Hold to delete.',
    ],
    avoid: [
      'Using it for ordinary or easily undone actions; a plain Button is quicker.',
      'Shortening the hold time so it feels like a click.',
    ],
  },
  importStatement: "import { HoldToConfirmButton } from '../primitives';",
  sourcePath: 'packages/ui/src/primitives/controls/HoldToConfirmButton.tsx',
  props: [
    { name: 'label', type: 'string', description: 'Idle button label.' },
    {
      name: 'holdingLabel',
      type: 'string',
      defaultValue: 'label',
      description: 'Label shown while filling.',
    },
    {
      name: 'iconOnly',
      type: '"circle" | "square"',
      description: 'Shows only the icon, with a loader ring around it while held.',
    },
    {
      name: 'durationMs',
      type: 'number',
      defaultValue: '1150',
      description: 'Hold duration in milliseconds.',
    },
    {
      name: 'variant',
      type: '"destructive" | "secondary"',
      defaultValue: '"destructive"',
      description: 'Tone of the hold fill.',
    },
    {
      name: 'onConfirm',
      type: '() => void | boolean | Promise<...>',
      description: 'Invoked once hold completes.',
    },
  ],
  playground: () => (
    <div class="flex items-center gap-3">
      <HoldToConfirmButton
        label="Hold to Delete Workspace"
        holdingLabel="Keep holding…"
        confirmedLabel="Deleted"
        icon={<Trash2 class="w-3.5 h-3.5" />}
        resetAfterMs={1400}
        onConfirm={() => {
          toast.warning('HoldToConfirmButton confirmed');
        }}
      />
      <HoldToConfirmButton
        iconOnly="circle"
        label="Hold to delete"
        icon={<Trash2 class="w-4 h-4" />}
        resetAfterMs={1400}
        onConfirm={() => undefined}
      />
      <HoldToConfirmButton
        iconOnly="square"
        label="Hold to delete"
        icon={<Trash2 class="w-4 h-4" />}
        resetAfterMs={1400}
        onConfirm={() => undefined}
      />
    </div>
  ),
};
