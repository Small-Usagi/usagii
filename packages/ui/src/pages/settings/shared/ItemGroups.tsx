/** The user's own groups on the Commands and Skills pages: sorting items under them, and the row that picks one. */
import type { JSX } from '@solidjs/web';
import { ITEM_GROUP_MAX, isAppGroup, itemGroupSchema } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { Select, usePrimitiveTranslate } from '../../../components/primitives';
import { PropertyRow } from '../../../primitives/form';
import { Layers, Pencil } from '../../../primitives/icon';
import { FieldRow, rowIcon } from './SettingsRows';

export interface ItemGroup<T> {
  readonly name: string;
  readonly items: readonly T[];
}

/** Items by group, sorted by name, and those without one. A group exists while something is in it. */
export function groupItems<T>(
  items: readonly T[],
  groupOf: (item: T) => string | undefined,
): { readonly groups: readonly ItemGroup<T>[]; readonly rest: readonly T[] } {
  const names = new Set(items.map(groupOf).filter((name) => name !== undefined));
  return {
    groups: [...names]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, items: items.filter((item) => groupOf(item) === name) })),
    rest: items.filter((item) => groupOf(item) === undefined),
  };
}

// Not possible as a group name, so they never clash with one.
const NONE = '"none"';
const NEW = '"new"';

/** Picks one of the user's groups, none, or a new one that is named in a row below. */
export function GroupRow(props: {
  readonly settingId: string;
  readonly value: string | undefined;
  readonly groups: readonly string[];
  readonly description: string;
  readonly onSave: (group: string | undefined) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [naming, setNaming] = createSignal(false);
  const names = () =>
    [...new Set([...props.groups, ...(props.value ? [props.value] : [])])].sort((a, b) =>
      a.localeCompare(b),
    );
  const problem = (name: string): string | undefined => {
    if (isAppGroup(name)) return t('settingsShared.group.error.reserved');
    if (name.length > ITEM_GROUP_MAX) return t('settingsShared.group.error.long');
    return itemGroupSchema.safeParse(name).success
      ? undefined
      : t('settingsShared.group.error.invalid');
  };
  return (
    <>
      <PropertyRow
        label={t('settingsShared.group.label')}
        description={props.description}
        settingId={props.settingId}
        leading={rowIcon(Layers)}
      >
        <Select
          label={t('settingsShared.group.label')}
          hideLabel
          value={naming() ? NEW : (props.value ?? NONE)}
          options={[
            { value: NONE, label: t('settingsShared.group.none') },
            ...names().map((name) => ({ value: name, label: name })),
            { value: NEW, label: t('settingsShared.group.new') },
          ]}
          onChange={(next) => {
            setNaming(next === NEW);
            if (next !== NEW) props.onSave(next === NONE ? undefined : next);
          }}
        />
      </PropertyRow>
      <Show when={naming()}>
        <FieldRow
          label={t('settingsShared.group.name.label')}
          description={t('settingsShared.group.name.info')}
          settingId={`${props.settingId}.name`}
          glyph={Pencil}
          value=""
          placeholder={t('settingsShared.group.name.placeholder')}
          validate={problem}
          onSave={(name) => {
            // Typing a group that exists, whatever the case, joins it.
            const known = names().find((other) => other.toLowerCase() === name.toLowerCase());
            setNaming(false);
            props.onSave(known ?? name);
          }}
        />
      </Show>
    </>
  );
}
