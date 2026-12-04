import assert from 'node:assert/strict';
import { act, type MutableRefObject } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test, vi } from 'vitest';

import type { CommWhatsAppChat, CommWhatsAppMessage } from '../../domain/types';
import type { InboxMessageTimelineItem } from '../../domain/inboxMessageTimeline';
import { WhatsAppMessageThread, type InboxForwardSelection } from '../WhatsAppMessageThread';
import { render } from '../../../../../testing-library/react';

vi.mock('../WhatsAppMessageContent', () => ({
  WhatsAppMessageBody: () => <div data-testid="message-body" />,
}));

vi.mock('../WhatsAppInboxList', () => ({
  DeliveryStatusIndicator: () => null,
  RetryMediaButton: () => null,
  WhatsAppMediaGroupBody: () => <div data-testid="media-group-body" />,
}));

const createdAt = '2026-10-30T12:00:00.000Z';

const selectedChat: CommWhatsAppChat = {
  id: 'chat-1',
  channel_id: 'channel-1',
  external_chat_id: '5511999999999@s.whatsapp.net',
  is_group: false,
  phone_number: '+55 (11) 99999-9999',
  phone_digits: '5511999999999',
  display_name: 'Contato de demonstração',
  merged_into_chat_id: null,
  lead_link_source: null,
  lead_linked_at: null,
  lead_linked_by: null,
  auto_link_blocked: false,
  identity_conflict: false,
  is_archived: false,
  is_muted: false,
  is_pinned: false,
  manual_unread: false,
  last_message_direction: 'inbound',
  unread_count: 0,
  status: 'open',
  autonomous_attendance_status: 'inactive',
  created_at: createdAt,
  updated_at: createdAt,
};

const createMessage = (id: string, messageType: string): CommWhatsAppMessage => ({
  id,
  chat_id: selectedChat.id,
  channel_id: selectedChat.channel_id,
  direction: 'inbound',
  message_type: messageType,
  delivery_status: 'received',
  text_content: null,
  media_url: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
  message_at: createdAt,
  metadata: {},
  created_at: createdAt,
});

const mutableRef = <T,>(current: T): MutableRefObject<T> => ({ current });
const noop = () => undefined;

const createThread = (messageTimelineItems: InboxMessageTimelineItem[], messages: CommWhatsAppMessage[], forwardSelection?: InboxForwardSelection) => (
  <WhatsAppMessageThread
    messagesContainerRef={mutableRef<HTMLDivElement | null>(null)}
    messageBubbleRefs={mutableRef<Record<string, HTMLDivElement | null>>({})}
    reactionAnchorRefs={mutableRef<Record<string, HTMLDivElement | null>>({})}
    reactionTriggerRefs={mutableRef<Record<string, HTMLButtonElement | null>>({})}
    messageActionTriggerRefs={mutableRef<Record<string, HTMLButtonElement | null>>({})}
    handleMessagesScroll={noop}
    messageLoadErrorNotice={null}
    hasOlderMessages={false}
    loadingOlderMessages={false}
    handleLoadOlderMessages={noop}
    loadingMessages={false}
    messageLoadError={null}
    threadReconcileChatId={null}
    selectedChat={selectedChat}
    messages={messages}
    messageTimelineItems={messageTimelineItems}
    highlightedMessageId={null}
    mediaUploadProgress={null}
    retryingMessageId={null}
    localOutgoingRetryPayloadRef={mutableRef(new Set<string>())}
    setLightboxMessageId={noop}
    handleCancelMediaUpload={noop}
    openMessageActionMenuMessageId={null}
    handleToggleMessageActionMenu={noop}
    starringMessageIds={new Set()}
    handleToggleStarMessage={noop}
    setRetryPendingMessage={noop}
    handleToggleReactionPicker={noop}
    handleOpenMessageActionMenuFromContext={noop}
    handleOpenQuotedMessage={noop}
    handleTranscribeMessage={noop}
    handleSelectInteractiveReply={noop}
    handleOpenSharedContactChat={noop}
    handleSaveSharedContact={noop}
    sharedContactActionKey={null}
    transcribingMessageId={null}
    forwardSelection={forwardSelection}
  />
);

const renderThread = (items: InboxMessageTimelineItem[], messages: CommWhatsAppMessage[]) => renderToStaticMarkup(createThread(items, messages));

const assertMediaStampInsideBubble = (markup: string) => {
  const container = document.createElement('div');
  container.innerHTML = markup;
  assert.equal(container.querySelectorAll('.kds-inbox-bubble .kds-inbox-stamp time').length, 1);
};

test('mantém o horário de mídia inbound recuado e antes das reações', () => {
  const message = {
    ...createMessage('image-1', 'image'),
    metadata: {
      reactions: [{ emoji: '💗', actor_key: 'contact-demo', from_name: 'Contato de demonstração' }],
    },
  };
  const markup = renderThread([{ type: 'message', key: 'message:image-1', message }], [message]);

  assertMediaStampInsideBubble(markup);
  assert.ok(markup.indexOf('kds-inbox-stamp') < markup.indexOf('💗'));
});

test('mantém o horário recuado quando a mídia inbound também tem legenda', () => {
  const message = {
    ...createMessage('image-caption-1', 'image'),
    media_caption: 'Legenda de demonstração',
  };
  const markup = renderThread([{ type: 'message', key: `message:${message.id}`, message }], [message]);

  assertMediaStampInsideBubble(markup);
  assert.ok(markup.includes('whatsapp-inbox-media-caption-bubble'));
});

for (const kind of ['voice', 'audio']) {
  for (const direction of ['inbound', 'outbound'] as const) {
    test(`mantém data, horário e ações dentro da bolha de ${kind} ${direction}`, () => {
      const message = { ...createMessage(`${kind}-${direction}`, kind), direction, external_message_id: `${kind}-${direction}-external` };
      const markup = renderThread([{ type: 'message', key: `message:${message.id}`, message }], [message]);
      const container = document.createElement('div');
      container.innerHTML = markup;
      const bubble = container.querySelector('.kds-inbox-bubble');
      const meta = bubble?.querySelector('.kds-inbox-stamp');

      assert.ok(bubble?.querySelector('[data-testid="message-body"]'));
      assert.ok(meta?.querySelector('time')?.getAttribute('title')?.includes('30/10'));
      assert.ok(meta?.querySelector('[aria-label="Mais acoes da mensagem"]'));
    });
  }
}

test('mantém o horário no contêiner transparente da figurinha', () => {
  const message = createMessage('sticker-1', 'sticker');
  const markup = renderThread([{ type: 'message', key: `message:${message.id}`, message }], [message]);

  assertMediaStampInsideBubble(markup);
});

test('mostra a ligação recebida enquanto toca e mantém seu registro quando o aviso expira', async () => {
  vi.useFakeTimers();
  const callAt = new Date().toISOString();
  const message: CommWhatsAppMessage = {
    ...createMessage('incoming-call', 'call'), direction: 'system', media_url: null,
    external_message_id: 'call:uazapi:instance:incoming-call', text_content: 'Ligação recebida',
    message_at: callAt, metadata: { call: { direction: 'inbound', state: 'ringing', event_at: callAt } },
  };
  const view = render(createThread([{ type: 'message', key: message.id, message }], [message]));
  try {
    assert.match(view.container.textContent ?? '', /Cliente está ligando/);
    assert.equal(view.container.querySelector('time')?.dateTime, callAt);
    assert.equal(view.container.querySelector('[aria-label="Reagir à mensagem"]'), null);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    assert.match(view.container.textContent ?? '', /Ligação recebida/);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

test('mostra o resultado e a duração de uma ligação feita', () => {
  const message: CommWhatsAppMessage = {
    ...createMessage('outgoing-call', 'call'), direction: 'system', media_url: null,
    text_content: 'Ligação realizada',
    metadata: { call: { direction: 'outbound', state: 'answered', duration_seconds: 75 } },
  };
  assert.match(renderThread([{ type: 'message', key: message.id, message }], [message]), /Ligação realizada.*Atendida.*1 min 15 s/);
});

test('mantém o horário do último item de grupo inbound afastado da borda', () => {
  const firstMessage = createMessage('image-1', 'image');
  const lastMessage = createMessage('image-2', 'image');
  const markup = renderThread([
    { type: 'media-group', key: 'media-group:image-1:image-2', messages: [firstMessage, lastMessage] },
  ], [firstMessage, lastMessage]);

  assertMediaStampInsideBubble(markup);
});

test('disponibiliza o menu para iniciar o encaminhamento a partir de mídias agrupadas', () => {
  const first = { ...createMessage('image-1', 'image'), external_message_id: 'external-1' };
  const last = { ...createMessage('image-2', 'image'), external_message_id: 'external-2' };
  const markup = renderThread([
    { type: 'media-group', key: 'media-group:images', messages: [first, last] },
  ], [first, last]);
  assert.ok(markup.includes('aria-label="Mais acoes da mensagem"'));
});

test('seleciona mídias agrupadas individualmente, por clique na mensagem ou checkbox', () => {
  const first = { ...createMessage('image-1', 'image'), external_message_id: 'external-1' };
  const second = { ...createMessage('image-2', 'image'), external_message_id: 'external-2' };
  const deleted = { ...createMessage('deleted', 'text'), external_message_id: 'external-deleted', delivery_status: 'deleted' };
  const toggled: string[] = [];
  const view = render(createThread([
    { type: 'media-group', key: 'media-group:images', messages: [first, second] },
    { type: 'message', key: 'message:deleted', message: deleted },
  ], [first, second, deleted], {
    selectedMessageIds: new Set([first.id]),
    onToggle: (message) => toggled.push(message.id),
    onCancel: noop,
    onContinue: noop,
  }));
  try {
    assert.equal(view.container.querySelector('[data-testid="media-group-body"]'), null);
    const checkboxes = view.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    assert.equal(checkboxes.length, 3);
    assert.equal(checkboxes[0].checked, true);
    assert.equal(checkboxes[1].checked, false);
    assert.equal(checkboxes[2].disabled, true);
    const bodies = view.container.querySelectorAll('[data-testid="message-body"]');
    act(() => bodies[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    act(() => checkboxes[1].click());
    act(() => bodies[2].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    assert.deepEqual(toggled, ['image-1', 'image-2']);
    assert.equal(view.container.querySelector('[aria-label="Mais acoes da mensagem"]'), null);
    assert.equal(view.container.querySelector('[aria-label="Reagir à mensagem"]'), null);
  } finally {
    view.unmount();
  }
});
