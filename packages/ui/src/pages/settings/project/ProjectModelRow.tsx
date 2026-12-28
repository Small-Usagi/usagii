import type { JSX } from '@solidjs/web';
import type { HarnessModelChoice } from '@usagii/shared';
import { Cpu } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { harnessModelLabel, useHarnessModels } from '../shared/HarnessModelField';
import { HarnessModelRow } from '../shared/HarnessModelRow';

/** The model new sessions in this project start with: the project's own, or the app's until one is picked. */
export function ProjectModelRow(props: {
  /** `null` follows the app. */
  readonly own: HarnessModelChoice | null;
  /** `null` when the app starts with the last used model. */
  readonly app: HarnessModelChoice | null;
  readonly disabled: boolean;
  readonly onChange: (model: HarnessModelChoice) => void;
  readonly onFollow: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const models = useHarnessModels();
  const appLabel = (): string =>
    (props.app && harnessModelLabel(models, props.app)) ?? t('projectPage.model.lastUsed');
  return (
    <HarnessModelRow
      stacked
      icon={<Cpu class="stroke-icon" />}
      label={t('projectPage.model.label')}
      settingId="project.model"
      note={
        props.own
          ? t('settingsShared.followsApp', { value: appLabel() })
          : t('projectPage.model.info')
      }
      value={props.own ?? props.app}
      placeholder={t('projectPage.model.unset')}
      disabled={props.disabled}
      onChange={props.onChange}
      onReset={props.own ? props.onFollow : undefined}
      resetLabel={`${t('settingsShared.followApp')}: ${t('projectPage.model.label')}`}
    />
  );
}
