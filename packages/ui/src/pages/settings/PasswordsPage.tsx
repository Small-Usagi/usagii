/**
 * Settings → Passwords: Usagii never stores a password. The page only holds whether agents may ask for one;
 * the password itself is typed by the user in the Windows prompt (the same switch lives on the Browser page).
 */
import type { JSX } from '@solidjs/web';
import { Switch, usePrimitiveTranslate } from '../../components/primitives';
import { useAppSetting } from '../../lib/app-settings';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Lock } from '../../primitives/icon';
import { rowIcon } from './shared/SettingsRows';

/** Settings → Passwords. */
export function PasswordsPage(): JSX.Element {
  const t = usePrimitiveTranslate();
  const setting = useAppSetting('browser');
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-labelledby="ura-set-h-passwords">
        <h3 id="ura-set-h-passwords" class="ura-set-section-title">
          {t('passwordsPage.section.title')}
        </h3>
        <PropertyGroup label={t('passwordsPage.section.title')}>
          <PropertyRow
            label={t('passwordsPage.ask.label')}
            description={t('passwordsPage.ask.info')}
            settingId="passwords.ask"
            leading={rowIcon(Lock)}
          >
            <Switch
              ariaLabel={t('passwordsPage.ask.label')}
              checked={setting.value().agentPasswords}
              disabled={!setting.ready()}
              onChange={(on) => void setting.save({ agentPasswords: on })}
            />
          </PropertyRow>
        </PropertyGroup>
        <p class="ura-set-section-note">{t('passwordsPage.note')}</p>
      </section>
    </div>
  );
}
