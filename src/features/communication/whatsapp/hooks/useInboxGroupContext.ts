import { useEffect, useState } from 'react';
import { whatsappConversationsRepository } from '../data/conversationsRepository';
import type { CommWhatsAppGroupContext } from '../domain/types';

type GroupContextState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; context: CommWhatsAppGroupContext | null };

export function useInboxGroupContext(chatId: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<GroupContextState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    void whatsappConversationsRepository.getGroupContext(chatId).then(
      context => { if (!cancelled) setState({ status: 'ready', context }); },
      () => { if (!cancelled) setState({ status: 'error' }); },
    );
    return () => { cancelled = true; };
  }, [chatId, revision]);

  return { state, reload: () => setRevision(value => value + 1) };
}
