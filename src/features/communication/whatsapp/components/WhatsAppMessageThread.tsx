import { LoadingMonogram, LoadingState, MessageHistorySkeleton, Text } from '../../../../design-system';
import { ActionSurface } from '../../../../design-system';
import type { MutableRefObject, ReactNode, UIEventHandler } from 'react';
import { useEffect, useState } from 'react';
import { ChevronUp, Forward, Info, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Pin, Smile, Star, Users } from 'lucide-react';

import { Button, Checkbox } from '../../../../design-system';
import { cx } from '../../../../lib/cx';
import type { CommWhatsAppChat, CommWhatsAppMessage } from '../domain/types';
import type { MediaUploadProgress } from '../domain/mediaUploadState';
import type { InboxMessageTimelineItem } from '../domain/inboxMessageTimeline';
import {
  getMessageBubbleClasses,
  getMessageRowClasses,
  isGroupChatMessage,
  isMediaSendingMessage,
} from '../domain/inboxPresentation';
import {
  canDeleteOutboundMessage,
  canEditOutboundMessage,
  canReplyOrForwardMessage,
  getMessageSearchPreviewText,
  isMessageStarred,
  isGalleryMediaMessage,
} from '../domain/messagePresentation';
import { getDeletedMessageInfo, getEditedMessageInfo, getMessageLinkPreview, getMessageReactions, getReactionTooltipText, hasMessageQuote, isMessageForwarded } from '../domain/messageMetadata';
import { formatMessageClock, formatMessageTime } from '../domain/messageTimeline';
import { DeliveryStatusIndicator, RetryMediaButton, WhatsAppMediaGroupBody } from './WhatsAppInboxList';
import { WhatsAppMessageBody } from './WhatsAppMessageContent';

type MessageElementRefs = MutableRefObject<Record<string, HTMLDivElement | null>>;
type ButtonElementRefs = MutableRefObject<Record<string, HTMLButtonElement | null>>;

const callStatusLabels = new Map([
  ['answered', 'Atendida'],
  ['missed', 'Não atendida'],
  ['rejected', 'Recusada'],
  ['canceled', 'Cancelada'],
  ['failed', 'Falhou'],
]);

function WhatsAppCallEvent({ message }: { message: CommWhatsAppMessage }) {
  const details = message.metadata.call;
  const call = details && typeof details === 'object' ? details as Record<string, unknown> : {};
  const state = typeof call.state === 'string' ? call.state : '';
  const outbound = call.direction === 'outbound';
  const inbound = call.direction === 'inbound';
  const eventAt = typeof call.event_at === 'string' ? Date.parse(call.event_at) : 0;
  const expiresAt = state === 'ringing' && Number.isFinite(eventAt) ? eventAt + 60_000 : 0;
  const [expiredAt, setExpiredAt] = useState(0);

  useEffect(() => {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return;
    const timeout = window.setTimeout(() => setExpiredAt(expiresAt), remaining);
    return () => window.clearTimeout(timeout);
  }, [expiresAt]);

  const ringing = expiresAt > Date.now() && expiresAt !== expiredAt && (inbound || outbound);
  const title = ringing ? (outbound ? 'Ligando para o cliente…' : 'Cliente está ligando…')
    : inbound && state === 'missed' ? 'Ligação perdida'
    : message.text_content?.trim() || 'Ligação';
  const description = inbound && state === 'missed' ? null : callStatusLabels.get(state);
  const duration = typeof call.duration_seconds === 'number' && call.duration_seconds > 0
    ? [
      call.duration_seconds >= 60 ? `${Math.floor(call.duration_seconds / 60)} min` : '',
      call.duration_seconds % 60 ? `${call.duration_seconds % 60} s` : '',
    ].filter(Boolean).join(' ') : null;
  const CallIcon = state === 'missed' ? PhoneMissed : outbound ? PhoneOutgoing : inbound ? PhoneIncoming : Phone;

  return (
    <>
      <CallIcon size={14} aria-hidden="true" />
      <span>
        {title}
        {call.video === true ? ' · Vídeo' : ''}
        {description ? ` · ${description}` : ''}
        {duration ? ` · ${duration}` : ''}
      </span>
      <time dateTime={message.message_at} title={formatMessageTime(message.message_at)}>{formatMessageClock(message.message_at)}</time>
    </>
  );
}

export type InboxForwardSelection = {
  selectedMessageIds: ReadonlySet<string>;
  onToggle: (message: CommWhatsAppMessage) => void;
  onCancel: () => void;
  onContinue: () => void;
};

export function WhatsAppMessageThread({
  messagesContainerRef,
  messageBubbleRefs,
  reactionAnchorRefs,
  reactionTriggerRefs,
  messageActionTriggerRefs,
  handleMessagesScroll,
  messageLoadErrorNotice,
  hasOlderMessages,
  loadingOlderMessages,
  handleLoadOlderMessages,
  loadingMessages,
  messageLoadError,
  threadReconcileChatId,
  selectedChat,
  messages,
  messageTimelineItems,
  highlightedMessageId,
  mediaUploadProgress,
  retryingMessageId,
  localOutgoingRetryPayloadRef,
  setLightboxMessageId,
  handleCancelMediaUpload,
  openMessageActionMenuMessageId,
  handleToggleMessageActionMenu,
  starringMessageIds,
  handleToggleStarMessage,
  setRetryPendingMessage,
  handleToggleReactionPicker,
  handleOpenMessageActionMenuFromContext,
  handleOpenQuotedMessage,
  handleTranscribeMessage,
  handleSelectInteractiveReply,
  handleOpenSharedContactChat,
  handleSaveSharedContact,
  sharedContactActionKey,
  transcribingMessageId,
  forwardSelection = null,
}: {
  messagesContainerRef: MutableRefObject<HTMLDivElement | null>;
  messageBubbleRefs: MessageElementRefs;
  reactionAnchorRefs: MessageElementRefs;
  reactionTriggerRefs: ButtonElementRefs;
  messageActionTriggerRefs: ButtonElementRefs;
  handleMessagesScroll: UIEventHandler<HTMLDivElement>;
  messageLoadErrorNotice: ReactNode;
  hasOlderMessages: boolean;
  loadingOlderMessages: boolean;
  handleLoadOlderMessages: () => void | Promise<void>;
  loadingMessages: boolean;
  messageLoadError: string | null;
  threadReconcileChatId: string | null;
  selectedChat: CommWhatsAppChat;
  messages: CommWhatsAppMessage[];
  messageTimelineItems: InboxMessageTimelineItem[];
  highlightedMessageId: string | null;
  mediaUploadProgress: MediaUploadProgress | null;
  retryingMessageId: string | null;
  localOutgoingRetryPayloadRef: { current: { has: (messageId: string) => boolean } };
  setLightboxMessageId: (messageId: string | null) => void;
  handleCancelMediaUpload: () => void;
  openMessageActionMenuMessageId: string | null;
  handleToggleMessageActionMenu: (messageId: string) => void;
  starringMessageIds: Set<string>;
  handleToggleStarMessage: (message: CommWhatsAppMessage) => void;
  setRetryPendingMessage: (message: CommWhatsAppMessage) => void;
  handleToggleReactionPicker: (messageId: string) => void;
  handleOpenMessageActionMenuFromContext: (messageId: string, anchor: { x: number; y: number }) => void;
  handleOpenQuotedMessage: (externalMessageId: string) => void;
  handleTranscribeMessage: (message: CommWhatsAppMessage) => void | Promise<void>;
  handleSelectInteractiveReply: (message: CommWhatsAppMessage, option: { id: string | null; title: string | null }) => void;
  handleOpenSharedContactChat: (contact: { name: string | null; phoneNumber: string | null }) => void | Promise<void>;
  handleSaveSharedContact: (contact: { name: string | null; phoneNumber: string | null }) => void | Promise<void>;
  sharedContactActionKey: string | null;
  transcribingMessageId: string | null;
  forwardSelection?: InboxForwardSelection | null;
}) {
  const loadingInitialMessages = loadingMessages && messages.length === 0;
  const reconcilingEmptyThread = !messageLoadError && threadReconcileChatId === selectedChat.id && messages.length === 0;
  const showThreadLoading = loadingInitialMessages || reconcilingEmptyThread;
  const timeline = messageTimelineItems.flatMap((item) => forwardSelection && item.type === 'media-group'
    ? item.messages.map((message) => ({ type: 'message' as const, key: `message:${message.id}`, message }))
    : [item]);

  const renderStamp = (message: CommWhatsAppMessage, mediaSending: boolean, canOpenMenu: boolean) => {
    const timestamp = (
      <>
        <time dateTime={message.message_at} title={formatMessageTime(message.message_at)}>{formatMessageClock(message.message_at)}</time>
        {message.direction === 'outbound' && !mediaSending && <DeliveryStatusIndicator message={message} />}
      </>
    );

    if (!canOpenMenu) return <span className="kds-inbox-stamp-time">{timestamp}</span>;

    return (
      <ActionSurface variant="plain" padding="none" type="button" className="kds-inbox-stamp-time kds-inbox-time-action"
        ref={(node) => {
          if (node) messageActionTriggerRefs.current[message.id] = node;
          else delete messageActionTriggerRefs.current[message.id];
        }}
        onClick={() => handleToggleMessageActionMenu(message.id)}
        aria-label="Mais acoes da mensagem" aria-expanded={openMessageActionMenuMessageId === message.id}
        title={formatMessageTime(message.message_at) + ' · Mais ações'}>
        {timestamp}
      </ActionSurface>
    );
  };

  return (
              <div
                ref={messagesContainerRef}
                onScroll={handleMessagesScroll}
                className="whatsapp-inbox-messages kds-inbox-message-skin min-h-0 flex-1 overflow-y-auto"
              >
                {messageLoadErrorNotice}
                {(hasOlderMessages || loadingOlderMessages) && (
                  <div className="sticky top-0 z-[1] flex justify-center pb-3">
                    <Button
                      type="button"
                      loading={loadingOlderMessages}
                      onClick={() => void handleLoadOlderMessages()}
                      disabled={loadingOlderMessages}
                      variant="secondary"
                      size="sm"
                      className="whatsapp-inbox-load-older"
                    >
                      <ChevronUp className="kds-control-icon" />
                      {loadingOlderMessages ? 'Carregando...' : 'Carregar mais'}
                    </Button>
                  </div>
                )}

                {showThreadLoading ? (
                  <LoadingState
                    placeholder={<MessageHistorySkeleton />}
                    label={reconcilingEmptyThread && !loadingInitialMessages ? 'Atualizando histórico desta conversa...' : 'Carregando mensagens...'}
                  />
                ) : !messageLoadError && messages.length === 0 ? (
                  <div className="flex min-h-[220px] items-center justify-center text-sm text-[var(--text-secondary)]">
                    Nenhuma mensagem carregada para esta conversa.
                  </div>
                ) : (
                  timeline.map((item, index) => {
                    const previousItem = timeline[index - 1];
                    const previousMessage = previousItem?.type === 'message' ? previousItem.message
                      : previousItem?.type === 'media-group' ? previousItem.messages[previousItem.messages.length - 1] : undefined;
                    const continues = (message: CommWhatsAppMessage) => (
                      previousMessage?.direction === message.direction
                      && previousMessage?.sender_name === message.sender_name
                      && message.direction !== 'system'
                    );

                    if (item.type === 'day') {
                      return (
                        <div key={item.key} className="kds-inbox-date-row">
                          <div className="kds-inbox-date">
                            {item.label}
                          </div>
                        </div>
                      );
                    }

                    if (item.type === 'media-group') {
                      const groupMessages = item.messages.filter(Boolean);
                      if (groupMessages.length === 0) {
                        return null;
                      }

                      const lastMessage = groupMessages[groupMessages.length - 1];
                      const canForwardGroupMessage = canReplyOrForwardMessage(lastMessage);

                      const groupHighlighted = groupMessages.some((message) => message.id === highlightedMessageId);
                      const groupMediaSendingMessage = groupMessages.find((message) => (
                        message.id === mediaUploadProgress?.attachmentId || message.id === retryingMessageId
                      )) ?? groupMessages.find((message) => isMediaSendingMessage(
                        message,
                        mediaUploadProgress,
                        retryingMessageId === message.id,
                      ));
                      const groupMediaSendingProgress = groupMediaSendingMessage && mediaUploadProgress?.attachmentId === groupMediaSendingMessage.id
                        ? mediaUploadProgress.progress
                        : null;
                      const canCancelGroupMediaUpload = Boolean(
                        groupMediaSendingMessage && mediaUploadProgress?.attachmentId === groupMediaSendingMessage.id,
                      );
                      const mediaGroupMeta = (
                        <div className="kds-inbox-stamp">
                          {renderStamp(lastMessage, Boolean(groupMediaSendingMessage), canForwardGroupMessage)}
                        </div>
                      );

                      return (
                        <div
                          key={item.key}
                          ref={(node) => {
                            for (const groupMessage of groupMessages) {
                              if (node) {
                                messageBubbleRefs.current[groupMessage.id] = node;
                              } else {
                                delete messageBubbleRefs.current[groupMessage.id];
                              }
                            }
                          }}
                          className={`message-bubble-row group/message flex w-full ${getMessageRowClasses(lastMessage.direction)}`}
                          onContextMenu={(event) => {
                            if (!canForwardGroupMessage) return;
                            event.preventDefault();
                            handleOpenMessageActionMenuFromContext(lastMessage.id, { x: event.clientX, y: event.clientY });
                          }}
                        >
                          <div className="relative whatsapp-inbox-message-bubble-wrap">
                            <div className={cx(
                              getMessageBubbleClasses(lastMessage.direction), 'kds-inbox-bubble kds-inbox-bubble-wide kds-inbox-bubble-photo',
                              continues(lastMessage) && 'kds-inbox-bubble-continuation',
                              groupHighlighted && 'message-bubble-search-highlight',
                            )}>
                              {isGroupChatMessage(selectedChat, lastMessage) && lastMessage.direction === 'inbound' && lastMessage.sender_name ? (
                                <Text className="kds-inbox-message-flag">{lastMessage.sender_name}</Text>
                              ) : null}
                              <WhatsAppMediaGroupBody
                                messages={groupMessages}
                                onOpenImage={setLightboxMessageId}
                                mediaSendingMessageId={groupMediaSendingMessage?.id}
                                mediaSendingProgress={groupMediaSendingProgress}
                                onCancelMediaUpload={canCancelGroupMediaUpload ? handleCancelMediaUpload : undefined}
                              />
                              {mediaGroupMeta}
                            </div>
                          </div>
                        </div>
                      );
                    }

                    const { message } = item;
                    if (!message) {
                      return null;
                    }

                    const reactions = getMessageReactions(message);
                    const reactionTooltipText = getReactionTooltipText(message);
                    const showEditAction = canEditOutboundMessage(message);
                    const showDeleteAction = canDeleteOutboundMessage(message);
                    const showReplyForwardActions = canReplyOrForwardMessage(message);
                    const mediaSending = isMediaSendingMessage(message, mediaUploadProgress, retryingMessageId === message.id);
                    const mediaSendingProgress = mediaUploadProgress?.attachmentId === message.id ? mediaUploadProgress.progress : null;
                    const isGroupMessage = isGroupChatMessage(selectedChat, message);
                    const kind = message.message_type.trim().toLowerCase();
                    const isPhoto = isGalleryMediaMessage(message);
                    const hasLink = Boolean(getMessageLinkPreview(message));
                    const deleted = getDeletedMessageInfo(message).deleted;
                    const failed = ['failed', 'error'].includes(message.delivery_status.toLowerCase());
                    const canRetry = failed && retryingMessageId !== message.id
                      && (localOutgoingRetryPayloadRef.current.has(message.id) || Boolean(message.media_id));
                    const compact = kind === 'text' && !deleted && !failed && !isGroupMessage
                      && !isMessageForwarded(message) && !hasMessageQuote(message)
                      && !getEditedMessageInfo(message).edited && !hasLink
                      && !message.text_content?.includes('\n') && (message.text_content?.length ?? 0) <= 42;
                    const isEvent = !deleted && (message.direction === 'system' || ['system', 'call', 'pin', 'action'].includes(kind));
                    const isCall = isEvent && kind === 'call' && message.direction === 'system' && Boolean(message.metadata.call);
                    const EventIcon = kind === 'call' ? Phone : kind === 'pin' ? Pin : kind === 'action' ? Users : Info;
                    const messageBubbleClass = isEvent ? 'kds-inbox-event' : cx(
                      getMessageBubbleClasses(message.direction), 'kds-inbox-bubble',
                      ((kind !== 'text' && kind !== 'sticker') || hasLink) && 'kds-inbox-bubble-wide',
                      isPhoto && 'kds-inbox-bubble-photo whatsapp-inbox-media-caption-bubble',
                      kind === 'sticker' && 'kds-inbox-bubble-sticker',
                      continues(message) && 'kds-inbox-bubble-continuation',
                      compact && 'kds-inbox-bubble-compact',
                      failed && 'kds-inbox-bubble-failed',
                      deleted && 'kds-inbox-bubble-deleted',
                    );
                    const messageMeta = (
                      <div className="kds-inbox-stamp">
                        {renderStamp(message, mediaSending, !forwardSelection && (
                          message.direction === 'outbound' || showEditAction || showDeleteAction || showReplyForwardActions
                        ))}
                        {!forwardSelection && showReplyForwardActions ? (
                          <ActionSurface variant="plain" padding="none"
                            type="button"
                            onClick={() => void handleToggleStarMessage(message)}
                            disabled={starringMessageIds.has(message.id)}
                            aria-busy={starringMessageIds.has(message.id)}
                            className={cx(
                              'kds-inbox-bubble-action',
                              isMessageStarred(message)
                                ? 'text-[var(--accent-gold)]'
                                : 'kds-inbox-star-trigger kds-inbox-action-on-demand',
                            )}
                            aria-label={isMessageStarred(message) ? 'Remover estrela da mensagem' : 'Estrelar mensagem'}
                            title={isMessageStarred(message) ? 'Remover estrela' : 'Estrelar mensagem'}
                          >
                            {<LoadingMonogram active={starringMessageIds.has(message.id)} fallback={<Star className={cx('h-3.5 w-3.5', isMessageStarred(message) ? 'fill-current' : '')} />} />}
                        </ActionSurface>
                        ) : null}
                        <LoadingState compact active={message.direction === 'outbound' && retryingMessageId === message.id && !mediaSending} className="order-4 whatsapp-inbox-status-meta whatsapp-inbox-status-meta-pending inline-flex items-center gap-1" label="Reenviando" />
                      </div>
                    );

                    return (
                      <div
                        key={item.key}
                        data-message-id={message.id}
                        className={cx(
                          `message-bubble-row group/message flex w-full ${getMessageRowClasses(isEvent ? 'system' : message.direction)}`,
                          forwardSelection ? 'items-center gap-3 rounded-lg px-2 py-1' : null,
                          forwardSelection?.selectedMessageIds.has(message.id) ? 'kds-inbox-message-selected' : null,
                          forwardSelection && showReplyForwardActions ? 'cursor-pointer' : null,
                        )}
                        onClickCapture={forwardSelection ? (event) => {
                          if (event.target instanceof HTMLInputElement && event.target.type === 'checkbox') return;
                          event.preventDefault();
                          event.stopPropagation();
                          if (showReplyForwardActions) forwardSelection.onToggle(message);
                        } : undefined}
                      >
                        {forwardSelection ? (
                          <Checkbox
                            touchTarget
                            checked={forwardSelection.selectedMessageIds.has(message.id)}
                            disabled={!showReplyForwardActions}
                            onChange={() => forwardSelection.onToggle(message)}
                            aria-label={`Selecionar mensagem: ${getMessageSearchPreviewText(message)} (${formatMessageTime(message.message_at)})`}
                          />
                        ) : null}
                        <div
                          ref={(node) => {
                            if (node) {
                              reactionAnchorRefs.current[message.id] = node;
                              messageBubbleRefs.current[message.id] = node;
                            } else {
                              delete reactionAnchorRefs.current[message.id];
                              delete messageBubbleRefs.current[message.id];
                            }
                          }}
                          className="relative whatsapp-inbox-message-bubble-wrap"
                        >
                          <div className="relative">
                            {!forwardSelection && message.direction !== 'system' && message.external_message_id ? (
                              <>
                                <ActionSurface variant="plain" padding="none"
                                  ref={(node) => {
                                    if (node) {
                                      reactionTriggerRefs.current[message.id] = node;
                                    } else {
                                      delete reactionTriggerRefs.current[message.id];
                                    }
                                  }}
                                  type="button"
                                  onClick={() => handleToggleReactionPicker(message.id)}
                                  className="kds-inbox-bubble-action kds-inbox-reaction-trigger kds-inbox-action-on-demand"
                                  aria-label="Reagir à mensagem"
                                  title="Reagir"
                                >
                                  <Smile className="h-4 w-4" />
                                </ActionSurface>

                              </>
                            ) : null}

                            <div
                              className={cx(
                                messageBubbleClass,
                                highlightedMessageId === message.id ? 'message-bubble-search-highlight' : null,
                              )}
                              onContextMenu={(event) => {
                                if (forwardSelection) {
                                  event.preventDefault();
                                  return;
                                }
                                if (message.direction !== 'outbound' && !showEditAction && !showDeleteAction && !showReplyForwardActions) {
                                  return;
                                }

                                event.preventDefault();
                                handleOpenMessageActionMenuFromContext(message.id, { x: event.clientX, y: event.clientY });
                              }}
                            >
                              {isEvent && !isCall ? <EventIcon size={14} aria-hidden="true" /> : null}
                            {isGroupMessage && message.sender_name ? (
                              <Text className="kds-inbox-message-flag">{message.sender_name}</Text>
                            ) : null}
                            {isMessageForwarded(message) ? (
                              <Text className="kds-inbox-message-flag">
                                <Forward className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                Encaminhada
                              </Text>
                            ) : null}
                              {isCall ? <WhatsAppCallEvent message={message} /> : <WhatsAppMessageBody
                                message={message}
                                onOpenImage={setLightboxMessageId}
                                onOpenQuotedMessage={handleOpenQuotedMessage}
                                onTranscribe={(target) => void handleTranscribeMessage(target)}
                                onSelectInteractiveReply={handleSelectInteractiveReply}
                                onOpenSharedContactChat={(contact) => void handleOpenSharedContactChat(contact)}
                                onSaveSharedContact={(contact) => void handleSaveSharedContact(contact)}
                                sharedContactActionKey={sharedContactActionKey}
                                transcribing={transcribingMessageId === message.id}
                                mediaSending={mediaSending}
                                mediaSendingProgress={mediaSendingProgress}
                                onCancelMediaUpload={mediaUploadProgress?.attachmentId === message.id ? handleCancelMediaUpload : undefined}
                              />}
                              {failed && message.direction === 'outbound' ? (
                                <div className="kds-inbox-failure">
                                  <Text>Não foi possível enviar.</Text>
                                  {canRetry && <RetryMediaButton loading={false} onRetry={() => setRetryPendingMessage(message)} />}
                                </div>
                              ) : null}
                              {!isEvent ? messageMeta : null}
                            </div>

                          </div>

                          {reactions.length > 0 ? (
                            <div className="mt-1 flex flex-col gap-1">
                              <div className={cx(
                                'flex max-w-full flex-wrap gap-1',
                                message.direction === 'outbound' ? 'justify-end' : 'justify-start',
                              )}>
                                {reactions.map((reaction) => (
                                  <span
                                    key={`${message.id}:${reaction.emoji}`}
                                    title={reactionTooltipText ? `${reaction.emoji} ${reaction.actors.join(', ')}` : undefined}
                                    className={cx('kds-inbox-reaction', reaction.fromMe && 'is-mine')}
                                  >
                                    <span className="text-sm leading-none">{reaction.emoji}</span>
                                    <span>{reaction.count}</span>
                                  </span>
                                ))}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

  );
}
