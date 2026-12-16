/**
 * @primitive MockPreviewReceiptPill
 * @invariants
 * - Compact `9999px` `<PillButton />` receipt rendered in the chat timeline for Tier 2 full-page
 *   mocks (`.usagii/mocks/<slug>.html`) so the user can reopen/focus `<RightSplitHost />` Browser
 *   Preview anytime after closing it.
 * - Uses only `--ura-*` tokens and `<PillButton />`; zero raw interactive tags or layout chrome.
 * @consumers `<Timeline />`, `packages/ui/test/mock-canvas.test.tsx`
 */
import type { JSX } from '@solidjs/web';
import { PillButton } from '../../primitives/controls/PillButton';
import { ExternalLink, Globe } from '../../primitives/icon';

export interface MockPreviewReceiptPillProps {
  readonly title: string;
  readonly filePath: string;
  readonly url: string;
  readonly onOpen: (url: string, title: string) => void;
}

export function MockPreviewReceiptPill(props: MockPreviewReceiptPillProps): JSX.Element {
  return (
    <div class="inline-flex items-center" data-mock-preview-receipt="true">
      <PillButton
        size="sm"
        variant="secondary"
        ariaLabel={`Open mock preview ${props.title}`}
        title={`Open ${props.filePath} in Browser Preview`}
        onClick={() => props.onOpen(props.url, props.title)}
      >
        <Globe class="w-3.5 h-3.5 shrink-0 stroke-icon" aria-hidden="true" />
        <span>{props.title}</span>
        <span class="ura-mock-receipt-path">{props.filePath}</span>
        <ExternalLink class="w-3 h-3 shrink-0 stroke-icon" aria-hidden="true" />
      </PillButton>
    </div>
  );
}
