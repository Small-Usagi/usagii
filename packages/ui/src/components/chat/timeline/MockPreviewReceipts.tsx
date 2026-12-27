import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { MockPreviewReceiptPill } from '../../../features/genui';
import {
  type MockPreviewReceipt,
  resolveMockPreviewUrl,
} from '../../../lib/mock-preview-controller';

/** The full-page mocks a turn made, each one a pill that opens it again. */
export function MockPreviewReceipts(props: {
  readonly receipts: readonly MockPreviewReceipt[];
  readonly baseUrl: string | null;
  readonly onOpen?: (url: string, title: string) => void;
}): JSX.Element {
  return (
    <Show when={props.receipts.length > 0}>
      <div class="mt-2.5 flex flex-wrap gap-2">
        <For each={props.receipts} keyed={(receipt) => receipt.filePath}>
          {(receipt) => (
            <MockPreviewReceiptPill
              title={receipt().title}
              filePath={receipt().filePath}
              url={receipt().url}
              onOpen={(url, title) =>
                props.onOpen?.(resolveMockPreviewUrl(url, props.baseUrl), title)
              }
            />
          )}
        </For>
      </div>
    </Show>
  );
}
