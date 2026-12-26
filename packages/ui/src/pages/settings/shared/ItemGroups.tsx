/** The user's own groups on the Commands and Skills pages: sorting items under them, and the row that picks one. */
import type { JSX } from '@solidjs/web';
import { ITEM_GROUP_MAX, isAppGroup, itemGroupSchema } from '@usagii/shared';
import { Select } from '../../../primitives/controls/Select';
import { PropertyRow } from '../../../primitives/form';
import { Layers, Minus } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { rowIcon } from './SettingsRows';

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

/** Groups as the dropdown shows them: the name, and how many things are in it. */
export const groupChoices = <T,>(groups: readonly ItemGroup<T>[]): readonly GroupChoice[] =>
  groups.map((group) => ({ name: group.name, count: group.items.length }));

export interface GroupChoice {
  readonly name: string;
  readonly count: number;
}

// Not possible as a group name, so it never clashes with one.
const NONE = '"none"';

const groupIcon = (glyph: typeof Layers) => () => {
  const Glyph = glyph;
  return <Glyph class="stroke-icon w-4 h-4" aria-hidden="true" />;
};

/** Picks one of the user's groups or none; a name that is typed and doesn't exist yet becomes a new group. */
export function GroupRow(props: {
  readonly settingId: string;
  readonly value: string | undefined;
  readonly groups: readonly GroupChoice[];
  readonly description: string;
  readonly onSave: (group: string | undefined) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const choices = () =>
    props.value === undefined || props.groups.some((group) => group.name === props.value)
      ? props.groups
      : [...props.groups, { name: props.value, count: 1 }].sort((a, b) =>
          a.name.localeCompare(b.name),
        );
  const problem = (name: string): string | undefined => {
    if (isAppGroup(name)) return t('settingsShared.group.error.reserved');
    if (name.length > ITEM_GROUP_MAX) return t('settingsShared.group.error.long');
    return itemGroupSchema.safeParse(name).success
      ? undefined
      : t('settingsShared.group.error.invalid');
  };
  return (
    <PropertyRow
      label={t('settingsShared.group.label')}
      description={props.description}
      settingId={props.settingId}
      leading={rowIcon(Layers)}
    >
      <div class="ura-set-group-pick">
        <Select
          label={t('settingsShared.group.label')}
          hideLabel
          align="end"
          menuMinWidth={320}
          value={props.value ?? NONE}
          options={[
            { value: NONE, label: t('settingsShared.group.none'), icon: groupIcon(Minus) },
            ...choices().map((group) => ({
              value: group.name,
              label: group.name,
              icon: groupIcon(Layers),
              ...(group.name === props.value ? {} : { detail: String(group.count) }),
            })),
          ]}
          search={{
            placeholder: t('settingsShared.group.search'),
            create: {
              label: (name) => t('settingsShared.group.create', { name }),
              problem,
              onCreate: props.onSave,
            },
          }}
          onChange={(next) => props.onSave(next === NONE ? undefined : next)}
        />
      </div>
    </PropertyRow>
  );
}
