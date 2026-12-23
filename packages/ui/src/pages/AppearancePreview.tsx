import type { JSX } from '@solidjs/web';
import type { AppearanceSettings } from '@usagii/shared';
import { usePrimitiveTranslate } from '../components/primitives';

/**
 * Settings › Appearance side column: a small copy of the workspace, and the current choices in words. The copy paints
 * with the document's own tokens, so it needs no settings of its own beyond the chat width.
 */
export function AppearancePreview(props: {
  readonly settings: AppearanceSettings;
  readonly themeName: string;
  readonly codeThemeName: string;
  readonly highContrast: boolean;
  readonly interfaceFont: string;
  readonly codeFont: string;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const reply = (): readonly string[] => t('appearance.preview.reply').split('{command}');
  return (
    <>
      <p class="ura-appearance-aside-label">{t('appearance.preview.label')}</p>
      <div class="ura-preview" aria-hidden="true">
        <div class="ura-preview-bar">
          <span class="ura-preview-dot" />
          <span class="ura-preview-dot" />
          <span class="ura-preview-dot" />
          <span class="ura-preview-title">Usagii</span>
        </div>
        <div class="ura-preview-body">
          <div class="ura-preview-nav">
            <span data-active="true">{t('shell.view.chat')}</span>
            <span>{t('shell.view.git')}</span>
            <span>{t('shell.view.browser')}</span>
          </div>
          <div class="ura-preview-chat" data-width={props.settings.chatWidth}>
            <div class="ura-preview-user">{t('appearance.preview.message')}</div>
            <div>
              {reply()[0]}
              <span class="ura-preview-inline-code">bun test</span>
              {reply()[1]}
            </div>
            <pre class="ura-preview-code ura-code-scope">
              <span class="ura-preview-accent">it</span>
              {'("empty", () => {\n  parse("")\n}) '}
              <span class="ura-preview-muted">{'// ok'}</span>
            </pre>
            <pre class="ura-preview-code ura-code-scope" data-terminal="true">
              {'$ bun test\n'}
              <span class="ura-preview-accent">✓</span>
              {' parser › empty\n'}
              <span class="ura-preview-accent">✓</span>
              {' 41 passed'}
            </pre>
          </div>
        </div>
      </div>
      <dl class="ura-appearance-summary">
        <dt>{t('appearance.themeHeading')}</dt>
        <dd>{props.themeName}</dd>
        <dt>{t('appearance.codeTheme.label')}</dt>
        <dd>{props.codeThemeName}</dd>
        <dt>{t('appearance.mode.label')}</dt>
        <dd>
          {props.highContrast
            ? t('appearance.locked')
            : t(`appearance.mode.${props.settings.mode}`)}
        </dd>
        <dt>{t('appearance.preview.contrast')}</dt>
        <dd>
          {t(
            props.highContrast
              ? 'appearance.preview.contrast.high'
              : props.settings.increasedContrast
                ? 'appearance.preview.contrast.more'
                : 'appearance.preview.contrast.standard',
          )}
        </dd>
        <dt>{t('appearance.preview.fonts')}</dt>
        <dd>{`${props.interfaceFont} · ${props.codeFont}`}</dd>
        <dt>{t('appearance.preview.sizes')}</dt>
        <dd>
          {`${props.settings.interfaceFontSize}% / ${props.settings.chatFontSize}% / ${props.settings.terminalFontSize} px`}
        </dd>
        <dt>{t('appearance.interfaceFontWeight.label')}</dt>
        <dd>{t(`appearance.interfaceFontWeight.${props.settings.interfaceFontWeight}`)}</dd>
        <dt>{t('appearance.chatWidth.label')}</dt>
        <dd>{t(`appearance.chatWidth.${props.settings.chatWidth}`)}</dd>
      </dl>
    </>
  );
}
