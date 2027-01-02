import type { I18nInstance } from '../../i18n/catalog';

/** Search index entries for Settings → Appearance. */
export function appearanceSettingsEntries(i18n: I18nInstance, hasDesktopSettings = false) {
  return [
    { id: 'appearance.mode', label: i18n.t('appearance.mode.label') },
    // Slot pickers and theme files live on the Browse themes sub-page; search lands on the row that opens it.
    {
      id: 'appearance.theme',
      label: i18n.t('appearance.theme.label'),
      keywords: [
        'theme',
        i18n.t('appearance.lightSlot.label'),
        i18n.t('appearance.darkSlot.label'),
        i18n.t('appearance.themeFiles'),
        i18n.t('appearance.importFile'),
        i18n.t('appearance.rescan'),
        'VS Code',
      ],
    },
    {
      id: 'appearance.interfaceFont',
      label: i18n.t('appearance.interfaceFont.label'),
      keywords: ['Allo', i18n.t('appearance.allo.roundness.label')],
    },
    {
      id: 'appearance.increasedContrast',
      label: i18n.t('appearance.increasedContrast.label'),
    },
    { id: 'appearance.codeTheme', label: i18n.t('appearance.codeTheme.label') },
    { id: 'appearance.codeFont', label: i18n.t('appearance.codeFont.label') },
    {
      id: 'appearance.interfaceFontSize',
      label: i18n.t('appearance.interfaceFontSize.label'),
    },
    {
      id: 'appearance.interfaceFontWeight',
      label: i18n.t('appearance.interfaceFontWeight.label'),
    },
    { id: 'appearance.terminalFontSize', label: i18n.t('appearance.terminalFontSize.label') },
    { id: 'appearance.spacingDensity', label: i18n.t('appearance.spacingDensity.label') },
    { id: 'appearance.reduceMotion', label: i18n.t('appearance.reduceMotion.label') },
    { id: 'appearance.buttonRipple', label: i18n.t('appearance.buttonRipple.label') },
    { id: 'appearance.highContrast', label: i18n.t('appearance.highContrast.label') },
    {
      id: 'appearance.reduceTransparency',
      label: i18n.t('appearance.reduceTransparency.label'),
    },
    ...(hasDesktopSettings
      ? [
          {
            id: 'appearance.translucentWindow',
            label: i18n.t('appearance.translucentWindow.label'),
          },
        ]
      : []),
  ];
}
