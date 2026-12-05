import { createContext, type Dispatch, type SetStateAction } from 'react';

type ComposerDrafts = Record<string, string>;

export const InboxComposerDraftContext = createContext<[
  ComposerDrafts,
  Dispatch<SetStateAction<ComposerDrafts>>,
] | null>(null);
