const INBOX_PATH = '/painel/inbox';

export function getInboxConversationPath(chatId?: string | null) {
  return chatId ? `${INBOX_PATH}?${new URLSearchParams({ chatId })}` : INBOX_PATH;
}

export function getInboxSchedulesPath(chatId?: string | null, scope: 'all' | 'conversation' = 'all') {
  const path = `${INBOX_PATH}/agendamentos`;
  if (!chatId) return path;

  const param = scope === 'conversation' ? 'chatId' : 'conversa';
  return `${path}?${new URLSearchParams({ [param]: chatId })}`;
}
