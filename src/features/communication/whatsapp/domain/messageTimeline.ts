import { getDateKey, SAO_PAULO_TIMEZONE } from '../../../../lib/dateUtils';
import { mergeCommWhatsAppMessages } from '../messageStatus';
import { getMessageClientOrderAt, getMessageDeliveryStatusHistory, type MessageDeliveryStatusEvent } from './messageMetadata';
import { getMessageSearchPreviewText, normalizeInboxSearch } from './messagePresentation';
import type { CommWhatsAppMessage } from './types';

export const parseCommMessageDate = (value?: string | null) => {
  if (!value) return new Date(Number.NaN);

  const direct = new Date(value);
  if (!Number.isNaN(direct.getTime())) return direct;

  const normalized = String(value).trim();
  const withoutTimezone = normalized.match(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/);
  if (withoutTimezone) {
    const fallback = new Date(`${normalized.replace(' ', 'T')}Z`);
    if (!Number.isNaN(fallback.getTime())) return fallback;
  }

  return new Date(Number.NaN);
};

export const getMessageTimestampMs = (value?: string | null) => {
  if (!value) return null;
  const timestamp = parseCommMessageDate(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};

const deliveryStatusOrder: Record<string, number> = {
  pending: 0,
  queued: 1,
  sending: 2,
  sent: 3,
  received: 4,
  delivered: 5,
  read: 6,
  seen: 6,
  viewed: 6,
  played: 7,
  failed: 8,
  error: 8,
  deleted: 9,
};

// Provider timestamps sometimes have second precision while local timestamps have milliseconds.
// For confirmed delivery milestones, the causal progression wins over clock precision.
// Error/deletion events retain their actual chronology.
const deliveryProgressionStatuses = new Set([
  'pending', 'queued', 'sending', 'sent', 'received', 'delivered',
  'read', 'seen', 'viewed', 'played',
]);

/** Sort raw event timestamps for chronological uses; tied times follow delivery progression. */
export const compareMessageDeliveryStatusEvents = (
  left: MessageDeliveryStatusEvent,
  right: MessageDeliveryStatusEvent,
) => {
  const leftAt = getMessageTimestampMs(left.at);
  const rightAt = getMessageTimestampMs(right.at);
  if (leftAt !== null && rightAt !== null && leftAt !== rightAt) return leftAt - rightAt;

  return (deliveryStatusOrder[left.status.trim().toLowerCase()] ?? 10)
    - (deliveryStatusOrder[right.status.trim().toLowerCase()] ?? 10);
};

/** Build the details timeline only from recorded events and the persisted current status. */
export const getMessageDeliveryTimeline = (message: CommWhatsAppMessage): MessageDeliveryStatusEvent[] => {
  const events = [...getMessageDeliveryStatusHistory(message)];
  const currentStatus = message.delivery_status.trim().toLowerCase();

  if (currentStatus && message.status_updated_at && !events.some((event) => event.status === currentStatus)) {
    events.push({
      status: currentStatus,
      at: message.status_updated_at,
      error: message.error_message ?? null,
    });
  }

  // Sort by the original timestamps, then normalize only confirmed delivery
  // milestones. This also keeps failures/deletions in their chronological slots
  // without a non-transitive comparator or invented provider timestamps.
  events.sort(compareMessageDeliveryStatusEvents);
  const progressionIndexes = events.flatMap((event, index) => (
    deliveryProgressionStatuses.has(event.status) ? [index] : []
  ));
  const progressionEvents = progressionIndexes
    .map((index) => events[index])
    .sort((left, right) => (
      (deliveryStatusOrder[left.status] ?? 10) - (deliveryStatusOrder[right.status] ?? 10)
      || compareMessageDeliveryStatusEvents(left, right)
    ));
  progressionIndexes.forEach((index, position) => {
    events[index] = progressionEvents[position];
  });
  return events;
};

export const getComparableMessageTimestampMs = (
  message: Pick<CommWhatsAppMessage, 'message_at' | 'created_at' | 'metadata'>,
) => {
  const clientOrderTimestamp = getMessageTimestampMs(getMessageClientOrderAt(message as CommWhatsAppMessage));
  if (clientOrderTimestamp !== null) return clientOrderTimestamp;

  const messageTimestamp = getMessageTimestampMs(message.message_at);
  return messageTimestamp ?? getMessageTimestampMs(message.created_at);
};

const inboxClockFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: SAO_PAULO_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export const formatMessageClock = (value?: string | null) => {
  const date = parseCommMessageDate(value);
  return Number.isNaN(date.getTime()) ? '' : inboxClockFormat.format(date);
};

export const formatMessageTime = (value?: string | null) => {
  const date = parseCommMessageDate(value);
  if (Number.isNaN(date.getTime())) return '';

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: SAO_PAULO_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
};

export const getMessageDayKey = (value?: string | null) => {
  if (!value) return '';
  const date = parseCommMessageDate(value);
  return Number.isNaN(date.getTime()) ? '' : getDateKey(date, SAO_PAULO_TIMEZONE);
};

export const formatMessageDaySeparatorLabel = (value?: string | null, now = new Date()) => {
  if (!value) return '';

  const date = parseCommMessageDate(value);
  if (Number.isNaN(date.getTime())) return '';

  const todayKey = getDateKey(now, SAO_PAULO_TIMEZONE);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getDateKey(yesterday, SAO_PAULO_TIMEZONE);
  const targetKey = getDateKey(date, SAO_PAULO_TIMEZONE);

  if (targetKey === todayKey) return 'Hoje';
  if (targetKey === yesterdayKey) return 'Ontem';

  const diffDays = Math.round((now.getTime() - date.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays > 1 && diffDays < 7) {
    return new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: SAO_PAULO_TIMEZONE }).format(date);
  }

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: SAO_PAULO_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
};

export const compareMessageChronology = (a: CommWhatsAppMessage, b: CommWhatsAppMessage) => {
  const timeDiff = (getComparableMessageTimestampMs(a) ?? 0) - (getComparableMessageTimestampMs(b) ?? 0);
  if (timeDiff !== 0) return timeDiff;

  const createdDiff = (getMessageTimestampMs(a.created_at) ?? 0) - (getMessageTimestampMs(b.created_at) ?? 0);
  return createdDiff !== 0 ? createdDiff : a.id.localeCompare(b.id);
};

export const mergeMessages = (existing: CommWhatsAppMessage[], incoming: CommWhatsAppMessage[]) => (
  mergeCommWhatsAppMessages(existing, incoming).sort(compareMessageChronology)
);

export const findMessageByIdOrExternalId = (
  messages: CommWhatsAppMessage[],
  messageReference: string,
  chatId?: string,
) => {
  const normalizedReference = messageReference.trim();
  if (!normalizedReference) return null;

  return messages.find((message) => (
    (!chatId || message.chat_id === chatId)
    && (
      message.id === normalizedReference
      || message.external_message_id?.trim() === normalizedReference
    )
  )) ?? null;
};

const getObviousDuplicateMessageKey = (message: CommWhatsAppMessage) => {
  if (message.direction === 'system') return '';

  const messageAtMs = getMessageTimestampMs(message.message_at);
  if (messageAtMs === null) return '';

  const text = normalizeInboxSearch(getMessageSearchPreviewText(message)).replace(/\s+/g, ' ').trim();
  if (text.length < 12) return '';

  const messageAtSecond = Math.floor(messageAtMs / 1000);
  const sender = normalizeInboxSearch(String(message.sender_phone ?? message.sender_name ?? ''));
  return [message.chat_id, message.direction, message.message_type.trim().toLowerCase(), messageAtSecond, sender, text].join(':');
};

const pickMoreCompleteDuplicateMessage = (current: CommWhatsAppMessage, candidate: CommWhatsAppMessage) => {
  const currentExternalId = String(current.external_message_id ?? '').trim();
  const candidateExternalId = String(candidate.external_message_id ?? '').trim();

  if (!currentExternalId && candidateExternalId) return candidate;
  if (!current.media_id && candidate.media_id) return candidate;
  if (!current.transcription_text && candidate.transcription_text) return candidate;
  return current;
};

export const dedupeObviousDuplicateMessages = (items: CommWhatsAppMessage[]) => {
  const bySemanticKey = new Map<string, CommWhatsAppMessage>();
  const passthrough: CommWhatsAppMessage[] = [];

  for (const message of items) {
    const key = getObviousDuplicateMessageKey(message);
    if (!key) {
      passthrough.push(message);
      continue;
    }

    const current = bySemanticKey.get(key);
    bySemanticKey.set(key, current ? pickMoreCompleteDuplicateMessage(current, message) : message);
  }

  return [...passthrough, ...bySemanticKey.values()].sort(compareMessageChronology);
};
