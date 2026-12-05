import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import WhatsAppScheduledMessagesScreen from './components/WhatsAppScheduledMessagesScreen';
import { whatsappConversationsRepository, type CommWhatsAppChatThread } from './data';
import { getSafeChatDisplayName } from './domain/chatPresentation';
import { useComposerDraft } from './hooks/useComposerDraft';

export default function WhatsAppScheduledMessagesRoute() {
  const [params] = useSearchParams();
  const chatId = params.get('chatId') || undefined;
  const originChatId = chatId ?? params.get('conversa') ?? undefined;
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{ chatId: string; thread: CommWhatsAppChatThread | null }>();

  useEffect(() => {
    if (!originChatId) return;

    let active = true;
    void whatsappConversationsRepository.getThread(originChatId, { limit: 1 }).then(
      (thread) => {
        if (active) setResult({ chatId: originChatId, thread });
      },
      () => {
        if (active) setResult({ chatId: originChatId, thread: null });
      },
    );

    return () => { active = false; };
  }, [originChatId, request]);

  const currentResult = result?.chatId === originChatId ? result : undefined;
  const thread = currentResult?.thread;
  const { messageDraft, resetComposerDraft } = useComposerDraft(thread?.chat.id ?? originChatId ?? null);

  return (
    <WhatsAppScheduledMessagesScreen
      key={JSON.stringify([chatId, originChatId])}
      chatId={chatId}
      originChatId={originChatId}
      conversation={thread ? { chat: thread.chat, name: getSafeChatDisplayName(thread.chat, null, thread.lead?.nome_completo) } : undefined}
      retryConversation={currentResult?.thread === null ? () => {
        setResult(undefined);
        setRequest((value) => value + 1);
      } : undefined}
      initialText={messageDraft}
      onCreated={resetComposerDraft}
    />
  );
}
