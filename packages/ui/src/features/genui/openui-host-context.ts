import type { UiActionRejectionCode } from '@usagii/shared';
import { createContext } from 'solid-js';
import type { GenUiBlockStatus } from '../../lib/genui-store';

/** Optional host context supplied by `<GenUiBlock />` for interactive block settlement, local patches, and quoting. */
export interface GenUiOpenUiHostContextValue {
  readonly status: () => GenUiBlockStatus;
  readonly submittedValue: () => unknown;
  readonly rejectionCode: () => UiActionRejectionCode | undefined;
  readonly childStatus?: (scopeKey: string | null) => GenUiBlockStatus;
  readonly childSubmittedValue?: (scopeKey: string | null) => unknown;
  readonly childRejectionCode?: (scopeKey: string | null) => UiActionRejectionCode | undefined;
  readonly turnActive: () => boolean;
  readonly blockState: () => Readonly<Record<string, unknown>>;
  /** Loopback mock preview server base URL (`http://127.0.0.1:<port>`) for Tier 1 `/__usagii/tw.js`. */
  readonly mockPreviewBaseUrl?: () => string | null;
  readonly makeQuoteHandler?: (
    kind: string,
    title: string,
  ) => ((anchorEl: HTMLButtonElement) => void) | undefined;
  readonly makeFixMockErrorHandler?: (
    title: string,
  ) => ((errorMessage: string, anchorEl: HTMLButtonElement) => void) | undefined;
}

const DEFAULT_HOST_CONTEXT: GenUiOpenUiHostContextValue = {
  status: () => 'ready',
  submittedValue: () => undefined,
  rejectionCode: () => undefined,
  turnActive: () => true,
  blockState: () => ({}),
};

export const GenUiOpenUiHostContext =
  createContext<GenUiOpenUiHostContextValue>(DEFAULT_HOST_CONTEXT);
