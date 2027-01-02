# Tokens, Borders, Icons, Radii, and Typography

## Color & Borderless Grammar

- Use Palette A (Usagi Alabaster & Honey) `--ura-*` tokens across Light (`--ura-bg-surface: #F3F1EC`, `--ura-bg-canvas: #FCFBF9`), Dark (`#0D0C0E` / `#131214`), High Contrast, and Windows Forced Colors.
- **Never hardcode themes or colors.** Every color must come from theme `--ura-*` tokens so the app stays consistent across theme changes.
- When a different shade is needed, derive it from existing theme colors using `color-mix()` or blending—never introduce standalone hex/RGB literals.
- Keep containers borderless by default using fill steps (`--ura-bg-card`, `--ura-element-fill-rest`, `--ura-element-fill-hover`, `--ura-element-fill-selected`). Keep `--ura-edge-container` transparent except in High Contrast and Forced Colors.
- Reserve visible edges (`--ura-border-subtle`, `--ura-border-strong`) for inputs, composer shells, popovers, menus, dialogs, and floating glass pills.

## Icons

- UI icons: Hugeicons (`stroke-rounded`, `2px` default stroke via `--ura-icon-stroke`) through `<Icon />`.
- File and folder icons: vendored MIT Material Icon Theme icons recolored to Catppuccin via `<FileTypeIcon />` and `<FolderTypeIcon />`.

## Radius Scale & Concentric Corners

- `8px` (`--ura-radius-row`): list rows, menu items, dropdown options, tooltips.
- `12px` (`--ura-radius-control`): inputs, selects, inline alerts, choice/action cards.
- `14px` (`--ura-radius-floating`): popovers, menus, listboxes, property groups.
- `16px` (`--ura-radius-panel`): workspace panes, modals, composer shell.
- `9999px` (`--ura-radius-pill`): pills, buttons, badges, switches, icon buttons.
- `5px`: checkboxes (`.ura-check-input`).
- Nested corners follow `inner = max(0px, outer - inset - border)` via `concentric-panel`, `concentric-floating`, `concentric-control`, `concentric-p-*`, and `rounded-concentric`.

## Typography & Grid

- **Never hardcode fonts.** Use only the two font tokens in the app:
  - **App font** (`--ura-font-ui`): `Allo` (default) / `Inter` / CJK bindings for all regular UI text.
  - **Code font** (`--ura-font-code`): `JetBrains Mono` strictly for code, terminal, files, code blocks, shell, and similar code contexts.
- **Do not use the code font for numbers in regular app components** unless there is specifically a good reason.
- Align spacing to the `4px` base grid (`--ura-space-*`).

## Exception

- The only exception to the no-hardcoded-colors and two-font rules is GenUI mocks and generated elements created specifically for the user.
