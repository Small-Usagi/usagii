/** Live preview + summary column for the Appearance mock. Paints with the live document tokens; code uses the code theme. */
import type { JSX } from '@solidjs/web';
import { createMemo } from 'solid-js';
import {
  CODE_FONT_STACK,
  fontById,
  HIGH_CONTRAST_PALETTE,
  type MockSettings,
  themeById,
} from './mock-state';

export type ResolvedMode = 'light' | 'dark' | 'hc';

const CODE_FONT_LABEL: Record<MockSettings['codeFont'], string> = {
  'jetbrains-mono': 'JetBrains Mono',
  'cascadia-code': 'Cascadia Code',
  consolas: 'Consolas',
};
const WEIGHT_LABEL: Record<MockSettings['interfaceFontWeight'], string> = {
  regular: 'Regular',
  balanced: 'Balanced',
  strong: 'Strong',
};
const CHAT_WIDTH: Record<MockSettings['chatWidth'], string> = {
  default: '86%',
  wider: '94%',
  full: '100%',
};

export function LivePreview(props: { readonly state: MockSettings; readonly mode: ResolvedMode }) {
  const appTheme = createMemo(() =>
    props.mode === 'hc'
      ? 'High Contrast'
      : themeById(props.mode === 'dark' ? props.state.darkSlot : props.state.lightSlot).label,
  );
  const codeTheme = createMemo(() =>
    props.mode === 'hc'
      ? { label: 'High Contrast', palette: HIGH_CONTRAST_PALETTE }
      : themeById(props.mode === 'dark' ? props.state.codeDarkSlot : props.state.codeLightSlot),
  );

  const style = (): JSX.CSSProperties => {
    const code = codeTheme().palette;
    return {
      '--pv-scale': String(props.state.interfaceFontSize / 100),
      '--pv-chat-scale': String(props.state.chatFontSize / props.state.interfaceFontSize),
      '--pv-term-size': `${Math.round(props.state.terminalFontSize * 0.8)}px`,
      '--sm-ui-font': fontById(props.state.interfaceFont).stack,
      '--sm-code-font': CODE_FONT_STACK[props.state.codeFont],
      '--sm-chat-width': CHAT_WIDTH[props.state.chatWidth],
      '--pv-code-bg': code.shell,
      '--pv-code-fg': code.fg,
      '--pv-code-muted': code.fgMuted,
      '--pv-code-accent': code.accent,
      '--pv-code-border': code.border,
    };
  };

  const contrast = () =>
    props.mode === 'hc' ? 'High' : props.state.increasedContrast ? 'Increased' : 'Standard';
  const modeLabel = () =>
    props.state.highContrastOn
      ? 'Locked'
      : props.state.mode[0]?.toUpperCase() + props.state.mode.slice(1);

  return (
    <aside class="ura-set-aside" aria-label="Live preview">
      <p class="ura-set-aside-label">Live preview</p>
      <div class="ura-set-preview" style={style()} aria-hidden="true">
        <div class="ura-set-preview-bar">
          <span class="ura-set-preview-dot" />
          <span class="ura-set-preview-dot" />
          <span class="ura-set-preview-dot" />
          <span class="ura-set-preview-title">Usagii</span>
        </div>
        <div class="ura-set-preview-body">
          <div class="ura-set-preview-nav">
            <span data-active="true">Chat</span>
            <span>Git</span>
            <span>Parallel</span>
            <span>Providers</span>
          </div>
          <div class="ura-set-preview-chat">
            <div class="ura-set-preview-user">Can you add a test for the parser?</div>
            <div>
              Sure. I'll cover empty input, then run{' '}
              <span class="ura-set-preview-inline-code">bun test</span>.
            </div>
            <pre class="ura-set-preview-code">
              <span class="k">it</span>("empty", () =&gt; {'{'}
              {'\n  '}parse("")
              {'\n'}
              {'}'}) <span class="c">{'// ok'}</span>
            </pre>
            <div class="ura-set-preview-chips">
              <span
                class="ura-set-preview-chip"
                data-active={props.state.activeTurnSendMode === 'steer' ? 'true' : undefined}
              >
                Steer
              </span>
              <span
                class="ura-set-preview-chip"
                data-active={props.state.activeTurnSendMode === 'queue' ? 'true' : undefined}
              >
                Queue
              </span>
            </div>
            <pre class="ura-set-preview-term">
              $ bun test
              {'\n'}
              <span class="ok">✓</span> parser › empty 2 ms
              {'\n'}
              <span class="ok">✓</span> 41 passed
            </pre>
          </div>
        </div>
      </div>

      <dl class="ura-set-summary">
        <dt>Theme</dt>
        <dd>{appTheme()}</dd>
        <dt>Color mode</dt>
        <dd>{modeLabel()}</dd>
        <dt>Contrast</dt>
        <dd>{contrast()}</dd>
        <dt>Fonts</dt>
        <dd>
          {fontById(props.state.interfaceFont).label.replace('Custom (Allo)', 'Allo')} ·{' '}
          {CODE_FONT_LABEL[props.state.codeFont]}
        </dd>
        <dt>Code theme</dt>
        <dd>{codeTheme().label}</dd>
        <dt>Sizes</dt>
        <dd>
          {props.state.interfaceFontSize}% / {props.state.chatFontSize}% /{' '}
          {props.state.terminalFontSize} px
        </dd>
        <dt>Weight</dt>
        <dd>{WEIGHT_LABEL[props.state.interfaceFontWeight]}</dd>
        <dt>Chat width</dt>
        <dd>{props.state.chatWidth[0]?.toUpperCase() + props.state.chatWidth.slice(1)}</dd>
      </dl>
    </aside>
  );
}
