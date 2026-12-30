import { createSignal } from 'solid-js';
import { TitleInput } from '../../../primitives/form';
import type { ComponentDocEntry } from '../types';

export const titleInputDoc: ComponentDocEntry = {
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
    {
      name: 'size',
      type: "'sm'",
      description: 'Body text, as wide as its words, for the heading of a pane.',
    },
    {
      name: 'onBlur / fieldRef',
      type: 'function',
      description: 'Save when the caret leaves, and reach the field from a menu item.',
    },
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
};
