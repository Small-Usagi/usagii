/** Icon and color of a project, first on its settings page. */
import type { JSX } from '@solidjs/web';
import { PROJECT_ICONS, SUBAGENT_COLOR_IDS } from '@usagii/shared';
import { PROJECT_GLYPHS, ProjectMark } from '../../../components/chat/ProjectMark';
import type { CatalogKey } from '../../../i18n/types';
import { useAppSetting } from '../../../lib/app-settings';
import { usePrimitiveTranslate } from '../../../primitives';
import { PropertyGroup } from '../../../primitives/form';
import { LookPickerRow } from '../shared/LookPickerRow';

export function ProjectLook(props: { readonly root: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  const setting = useAppSetting('project');
  return (
    <PropertyGroup label={t('profiles.look')}>
      <LookPickerRow
        description={t('projectPage.looks.info')}
        settingId="project.looks"
        icons={PROJECT_ICONS}
        colors={SUBAGENT_COLOR_IDS}
        glyphs={PROJECT_GLYPHS}
        icon={setting.value(props.root).icon ?? 'folder'}
        // Without a color the icon is drawn gray.
        color={setting.value(props.root).color ?? 'slate'}
        preview={<ProjectMark root={props.root} class="w-4 h-4" />}
        colorLabel={(color) => t(`profiles.color.${color}`)}
        iconLabel={(icon) => t(`projectPage.glyph.${icon}` as CatalogKey)}
        disabled={!setting.ready()}
        onChange={(change) => void setting.save(change, props.root)}
      />
    </PropertyGroup>
  );
}
