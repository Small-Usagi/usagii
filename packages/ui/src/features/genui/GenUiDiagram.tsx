import type { JSX } from '@solidjs/web';
import { render as renderPele } from 'pele';
import { createMemo, createSignal, Show } from 'solid-js';
import { Button } from '../../primitives/controls/Button';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { Badge } from '../../primitives/display/Badge';
import { Check, Copy } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface GenUiDiagramProps {
  readonly kind: 'flowchart' | 'sequence' | 'er';
  readonly code: string;
  /** Optional heading, e.g. "GenUI Stream Pipeline". */
  readonly title?: string;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders a `Diagram` macro via Pele (`obsidianmd/pele`, MIT) inside `<EmbeddedSection />` as a
 * synchronous, CSS-variable-themed SVG with a `Visual` / `Source` segmented switch and copyable
 * source. Node labels may use `<br/>` for a muted mono second line, and `class X accent` marks a
 * node as the highlighted step. External images and links are disabled to preserve Usagii's
 * zero-beacon security model.
 */
export function GenUiDiagram(props: GenUiDiagramProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [view, setView] = createSignal<'visual' | 'source'>('visual');
  const showSource = (): boolean => view() === 'source';
  const [copied, setCopied] = createSignal(false);

  const renderedSvg = createMemo<string | null>(() => {
    const src = props.code.trim();
    if (!src) return null;
    try {
      const result = renderPele(src, { images: false, links: false });
      return result.svg;
    } catch {
      return null;
    }
  });

  const canRenderVisual = (): boolean => renderedSvg() !== null;

  const kindLabel = (): string => {
    switch (props.kind) {
      case 'sequence':
        return t('genui.diagram.sequence');
      case 'er':
        return t('genui.diagram.er');
      default:
        return t('genui.diagram.flowchart');
    }
  };

  const handleCopy = (): void => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(props.code).then(
        () => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        },
        () => undefined,
      );
    }
  };

  return (
    <EmbeddedSection
      title={props.title}
      badge={<Badge tone="neutral">{kindLabel()}</Badge>}
      onQuote={props.onQuote}
      actions={
        <>
          <Show when={canRenderVisual()}>
            <SegmentedControl<'visual' | 'source'>
              compact
              ariaLabel={t('genui.diagram.viewMode')}
              value={view()}
              onChange={setView}
              options={[
                { value: 'visual', label: t('genui.diagram.viewVisual') },
                { value: 'source', label: t('genui.diagram.viewSource') },
              ]}
            />
          </Show>
          <Button size="xs" variant="ghost" onClick={handleCopy}>
            {copied() ? (
              <Check class="w-3 h-3 stroke-icon" aria-hidden="true" />
            ) : (
              <Copy class="w-3 h-3 stroke-icon" aria-hidden="true" />
            )}
            <span>{copied() ? t('genui.copied') : t('genui.copy')}</span>
          </Button>
        </>
      }
    >
      <Show
        when={!showSource() && renderedSvg()}
        fallback={
          <div class="ura-genui-diagram-frame">
            <pre class="ura-genui-diagram-source font-code text-caption text-fg-secondary">
              <code>{props.code}</code>
            </pre>
          </div>
        }
      >
        {(svg) => (
          <div class="ura-genui-diagram-frame ura-genui-diagram-viewport">
            <SmartScrollArea viewportClass="overflow-x-auto">
              <div
                class="ura-genui-pele-host"
                role="img"
                aria-label={t('genui.diagram.ariaLabel', { kind: kindLabel() })}
                innerHTML={svg()}
              />
            </SmartScrollArea>
          </div>
        )}
      </Show>
    </EmbeddedSection>
  );
}
