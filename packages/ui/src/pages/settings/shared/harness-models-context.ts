import { createContext, useContext } from 'solid-js';
import type { ComposerModelSource } from '../../../components/chat/Composer';
import type { ChatSession } from '../../../lib/chat-session';

/** The same reactive data the composer picks from. */
export interface HarnessModels {
  readonly session: Pick<
    ChatSession,
    'harnesses' | 'harnessPicker' | 'isLocalFavorite' | 'setLocalFavorite'
  >;
  readonly models: ComposerModelSource;
}

/**
 * Lives apart from the fields that read it: a hot reload of a field would otherwise make a second context, and a page
 * loaded after that would find no provider above it.
 */
export const HarnessModelsContext = createContext<HarnessModels | null>(null);

/** The harnesses and models of the running app. Call it in a component body. */
export function useHarnessModels(): HarnessModels {
  const source = useContext(HarnessModelsContext);
  if (!source) throw new Error('useHarnessModels: no HarnessModelsContext above this component');
  return source;
}
