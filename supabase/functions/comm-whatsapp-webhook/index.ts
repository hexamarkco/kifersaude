import { beginWhatsAppOperation, finishWhatsAppOperation, readWhatsAppTransport } from '../_shared/comm-whatsapp/transport.ts';
import { messageProvider, type WhatsAppProvider } from '../_shared/comm-whatsapp/contracts.ts';
import { handleUazapiCallback } from './uazapi-callback.ts';
import { handleZapiCallback } from './zapi-callback.ts';
import { normalizeWhapiCall, recordWhatsAppCall } from './call-events.ts';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { dispatchPendingAutonomousReply } from '../_shared/ai-autonomous-dispatch.ts';
import { getMessageContent } from '../_shared/comm-whatsapp-transcript.ts';
import {
  applyCommWhatsAppMessageMutation,
  cacheCommWhatsAppMedia,
  COMM_WHATSAPP_CHANNEL_SLUG,
  COMM_WHATSAPP_WEBHOOK_SECRET_HEADER,
  COMM_WHATSAPP_WEBHOOK_SECRET_QUERY_PARAM,
  corsHeaders,
  extractWhapiDeletedMessageEvent,
  ensurePrimaryChannel,
  ensureCommWhatsAppSettings,
  ensureWhapiGroupChatMetadata,
  extractWhapiContactCardMeta,
  extractWhapiLocationMeta,
  extractWhapiEditedMessageEvent,
  extractWhapiForwardedMeta,
  extractWhapiInviteMeta,
  extractWhapiInteractiveMeta,
  extractWhapiLinkPreviewMeta,
  extractWhapiQuotedMessageMeta,
  extractWhapiReactionEvent,
  extractWhapiStarEvent,
  extractPhoneFromChatId,
  extractWhapiParticipantDigits,
  extractWhapiMediaMeta,
  formatPhoneLabel,
  getCommWhatsAppWebhookSecret,
  getDirectChatDisplayNameCandidate,
  getHealthStatusText,
  getNowIso,
  isCommWhatsAppWebhookRequestAuthorized,
  isInboxWhapiChatId,
  isWhapiGroupChatId,
  persistWhapiGroupEvent,
  persistWhapiPresence,
  restoreWhapiGroupSenderPhone,
  isPhoneLabelLikeDisplayName,
  isWhapiTechnicalPlaceholderMessage,
  isRecord,
  normalizeCommWhatsAppPhone,
  normalizeWhapiChatId,
  normalizeWhapiParticipantId,
  persistCommWhatsAppMessage,
  resolveCommWhatsAppCanonicalChatRoute,
  stringTimestampToIso,
  summarizeWhapiMessage,
  toTrimmedString,
  unixTimestampToIso,
  updateCommWhatsAppMessageStatus,
} from '../_shared/comm-whatsapp.ts';
import { queueWhatsAppMediaArchive } from './mediaArchive.ts';
import {
  buildWhapiWebhookMessageReceiptKey,
  extractWhapiWebhookMessageItems,
  hasWhapiPatchTextChange,
  type WhapiWebhookMessagePatch,
} from '../_shared/whapi-webhook-parser.ts';
import {
  buildWhapiGroupEventReceiptKey,
  extractWhapiGroupEvents,
} from '../_shared/whapi-group-webhook-parser.ts';
import {
  extractWhapiPresenceItems,
  isWhapiTransientPresenceStatus,
} from '../_shared/whapi-presence-parser.ts';
import {
  findCommWhatsAppEventReceipt as findEventReceipt,
  recordCommWhatsAppEventReceipt as recordEventReceipt,
} from '../_shared/webhook-event-receipts.ts';

type ChannelRow = {
  id: string;
  slug: string;
  enabled: boolean;
  whapi_channel_id: string | null;
  phone_number: string | null;
  connected_user_name: string | null;
};

const isOwnChannelName = (value: string | null | undefined, connectedUserName: string | null | undefined) => {
  const normalizedValue = toTrimmedString(value).toLowerCase();
  const normalizedChannelUser = toTrimmedString(connectedUserName).toLowerCase();
  return Boolean(normalizedValue && normalizedChannelUser && normalizedValue === normalizedChannelUser);
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' };
const WEBHOOK_HANDLER_VERSION = '20260830-duplicate-diagnostics-v2';
const MAX_DUPLICATE_DIAGNOSTICS = 10;

const describeMessageIdentity = (item: {
  message: Record<string, unknown>;
  receipt: Record<string, unknown>;
}) => ({
  message_id: toTrimmedString(item.message.id) || toTrimmedString(item.message.message_id) || null,
  receipt_id: toTrimmedString(item.receipt.id) || toTrimmedString(item.receipt.message_id) || null,
  message_timestamp: toTrimmedString(item.message.timestamp) || null,
  receipt_timestamp: toTrimmedString(item.receipt.timestamp) || null,
});

type DuplicateMessageDiagnostic = ReturnType<typeof describeMessageIdentity> & {
  event_key: string;
  event_action: string | null;
  chat_id: string;
  current_archive_path: string | null;
  matched_receipt_id: string;
  matched_channel_id: string;
  matched_resource_id: string | null;
  matched_received_at: string;
  matched_archive_path: string | null;
};

// Espera essa quantidade de segundos em silencio apos a ultima mensagem
// inbound antes da IA responder num chat com atendimento autonomo ativo.
// Nova mensagem nesse intervalo reagenda o mesmo job no banco.
const AI_AUTONOMOUS_REPLY_DEBOUNCE_SECONDS = 16;
declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void } | undefined;

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

const createServiceClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciais do Supabase nao configuradas.');
  }

  return createClient(supabaseUrl, serviceRoleKey, { global: { headers: { 'X-Kifer-Production-Source': 'external' } } });
};

const buildStatusEventKey = (eventAction: string, status: Record<string, unknown>) => {
  const messageId = toTrimmedString(status.id);
  const statusText = toTrimmedString(status.status);
  const timestamp = toTrimmedString(status.timestamp);
  return `status:${eventAction}:${messageId || 'no-id'}:${statusText || 'no-status'}:${timestamp || 'no-ts'}`;
};

const buildChannelEventKey = (eventAction: string, payload: Record<string, unknown>) => {
  const health = isRecord(payload.health) ? payload.health : null;
  const status = isRecord(health?.status) ? health.status : null;
  const statusText = toTrimmedString(status?.text);
  const uptime = toTrimmedString(health?.uptime);
  return `channel:${eventAction}:${statusText || 'unknown'}:${uptime || 'no-uptime'}`;
};

const buildUserEventKey = (eventAction: string, payload: Record<string, unknown>) => {
  const user = isRecord(payload.user) ? payload.user : null;
  return `user:${eventAction}:${toTrimmedString(user?.id) || 'unknown'}`;
};

async function archiveRawPayload(
  supabaseAdmin: SupabaseClient,
  correlationId: string,
  rawText: string,
  eventType: string,
  eventAction: string,
): Promise<string | null> {
  try {
    const dateStr = getNowIso().slice(0, 10);
    const path = `${dateStr}/${correlationId}_${eventType}_${eventAction}.json`;

    const { error } = await supabaseAdmin.storage
      .from('whapi-webhook-archive')
      .upload(path, rawText, {
        contentType: 'application/json',
        upsert: false,
      });

    if (error) {
      console.error(`[${correlationId}] erro ao arquivar payload bruto: ${error.message}`);
      return null;
    }

    return path;
  } catch (e) {
    console.error(`[${correlationId}] erro ao arquivar payload bruto: ${e instanceof Error ? e.message : 'desconhecido'}`);
    return null;
  }
}

const resolveMessageChatId = (message: Record<string, unknown>): string => {
  const directChatId = normalizeWhapiChatId(message.chat_id);
  if (directChatId) return directChatId;

  const nestedChat = isRecord(message.chat) ? message.chat : null;
  const nestedChatId = normalizeWhapiChatId(nestedChat?.id ?? nestedChat?.chat_id);
  if (nestedChatId) return nestedChatId;

  const candidate = message.from_me === true
    ? message.to ?? message.recipient_id ?? message.from
    : message.from ?? message.sender ?? message.author ?? message.to;

  return normalizeWhapiChatId(candidate);
};

const withResolvedMessageChatId = (message: Record<string, unknown>): Record<string, unknown> => {
  const chatId = resolveMessageChatId(message);
  return chatId ? { ...message, chat_id: chatId } : message;
};

async function persistMessageFromWebhook(
  supabaseAdmin: SupabaseClient,
  channel: ChannelRow,
  message: Record<string, unknown>,
  eventAction: string,
  patch: WhapiWebhookMessagePatch | null,
  provider: WhatsAppProvider = 'whapi',
) {
  const externalChatId = resolveMessageChatId(message);
  if (!externalChatId || !isInboxWhapiChatId(externalChatId)) {
    return null;
  }

  const mutationSource = patch?.trigger ?? message;
  const summaryText = summarizeWhapiMessage(message);
  const reactionEvent = extractWhapiReactionEvent(mutationSource, eventAction);
  if (reactionEvent?.targetExternalMessageId) {
    const mutation = await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId: channel.id,
      targetExternalMessageId: reactionEvent.targetExternalMessageId,
      mutationType: 'reaction',
      eventExternalMessageId: reactionEvent.eventExternalMessageId,
      occurredAt: reactionEvent.reactedAt,
      payload: {
        actor_key: reactionEvent.actorKey,
        emoji: reactionEvent.emoji,
        from_me: reactionEvent.fromMe,
        from: reactionEvent.from,
        from_name: reactionEvent.fromName,
      },
      dedupeKey: reactionEvent.eventExternalMessageId
        || `reaction:${reactionEvent.targetExternalMessageId}:${reactionEvent.actorKey}:${reactionEvent.reactedAt}`,
    });

    // A reaction action is never a standalone Inbox message. A durable pending
    // mutation preserves it until the base message arrives.
    return { id: mutation.chatId || '' };
  }

  const starEvent = extractWhapiStarEvent(mutationSource, eventAction);
  if (starEvent?.targetExternalMessageId) {
    const mutation = await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId: channel.id,
      targetExternalMessageId: starEvent.targetExternalMessageId,
      mutationType: 'star',
      eventExternalMessageId: starEvent.eventExternalMessageId,
      occurredAt: starEvent.starredAt,
      payload: {
        starred: starEvent.starred,
      },
      dedupeKey: starEvent.eventExternalMessageId
        || `star:${starEvent.targetExternalMessageId}:${starEvent.starredAt}`,
    });

    return { id: mutation.chatId || '' };
  }

  const deletedEvent = extractWhapiDeletedMessageEvent(mutationSource, eventAction);
  if (deletedEvent?.targetExternalMessageId) {
    const mutation = await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId: channel.id,
      targetExternalMessageId: deletedEvent.targetExternalMessageId,
      mutationType: 'delete',
      eventExternalMessageId: deletedEvent.eventExternalMessageId,
      occurredAt: deletedEvent.deletedAt,
      payload: {
        original_text: deletedEvent.originalText,
        action_type: deletedEvent.actionType,
        deleted_by: deletedEvent.deletedBy,
      },
      dedupeKey: deletedEvent.eventExternalMessageId
        || `delete:${deletedEvent.targetExternalMessageId}:${deletedEvent.deletedAt}`,
    });

    return { id: mutation.chatId || '' };
  }

  const explicitEditedEvent = extractWhapiEditedMessageEvent(mutationSource, eventAction);
  const patchEditedEvent = !explicitEditedEvent?.editedText
    && hasWhapiPatchTextChange(patch)
    && toTrimmedString(message.id)
    && summaryText !== '[Mensagem]'
    ? {
        eventExternalMessageId: null,
        targetExternalMessageId: toTrimmedString(message.id),
        editedText: summaryText,
        originalText: null,
        editedAt: unixTimestampToIso(patch?.trigger?.timestamp) || getNowIso(),
        actionType: 'patch',
      }
    : null;
  const editedEvent = explicitEditedEvent?.editedText ? explicitEditedEvent : patchEditedEvent;
  if (editedEvent?.targetExternalMessageId && editedEvent.editedText) {
    const mutation = await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId: channel.id,
      targetExternalMessageId: editedEvent.targetExternalMessageId,
      mutationType: 'edit',
      eventExternalMessageId: editedEvent.eventExternalMessageId,
      occurredAt: editedEvent.editedAt || getNowIso(),
      payload: {
        edited_text: editedEvent.editedText,
        original_text: editedEvent.originalText,
        action_type: editedEvent.actionType,
      },
      dedupeKey: editedEvent.eventExternalMessageId
        || `edit:${editedEvent.targetExternalMessageId}:${editedEvent.editedAt || message.id || getNowIso()}`,
    });

    if (explicitEditedEvent || mutation.applied) {
      return { id: mutation.chatId || '' };
    }
  }

  const existingChat = await resolveCommWhatsAppCanonicalChatRoute(supabaseAdmin, {
    channelId: channel.id,
    externalChatId,
  });
  const direction = message.from_me === true ? 'outbound' : 'inbound';
  const isGroup = isWhapiGroupChatId(externalChatId);
  const phoneDigits = isGroup ? '' : extractPhoneFromChatId(externalChatId);
  const messageName = getDirectChatDisplayNameCandidate(message, direction);
  const incomingGroupName = toTrimmedString(message.chat_name)
    || (isRecord(message.chat) ? toTrimmedString(message.chat.name ?? message.chat.subject) : '');
  const groupName = incomingGroupName || existingChat.displayName || 'Grupo';
  const senderId = normalizeWhapiParticipantId(message.from ?? message.sender ?? message.author);
  const groupSenderName = toTrimmedString(message.from_name)
    || toTrimmedString(message.sender_name)
    || (isRecord(message.sender) ? toTrimmedString(message.sender.name) : '')
    || null;
  let resolvedName = messageName;

  if (
    resolvedName &&
    channel.connected_user_name &&
    resolvedName.trim().toLowerCase() === channel.connected_user_name.trim().toLowerCase()
  ) {
    resolvedName = '';
  }

  if (resolvedName && isPhoneLabelLikeDisplayName(resolvedName)) {
    resolvedName = '';
  }

  if (!resolvedName && existingChat.pushName && !isOwnChannelName(existingChat.pushName, channel.connected_user_name)) {
    resolvedName = existingChat.pushName;
  }

  const fallbackDisplayName = isGroup ? groupName : formatPhoneLabel(phoneDigits);
  const existingLooksLikeOwnName = Boolean(
    existingChat.displayName &&
      channel.connected_user_name &&
      existingChat.displayName.trim().toLowerCase() === channel.connected_user_name.trim().toLowerCase(),
  );
  const displayName = isGroup
    ? groupName
    : resolvedName || (!existingLooksLikeOwnName && existingChat.displayName ? existingChat.displayName : fallbackDisplayName);
  const messageAt = unixTimestampToIso(message.timestamp) || getNowIso();
  const externalMessageId = toTrimmedString(message.id);
  const deliveryStatus = toTrimmedString(message.status) || (direction === 'inbound' ? 'received' : 'sent');
  const isTechnicalPlaceholder = isWhapiTechnicalPlaceholderMessage(message, summaryText);
  const mediaMeta = extractWhapiMediaMeta(message);
  const linkPreviewMeta = extractWhapiLinkPreviewMeta(message);
  const quoteMeta = extractWhapiQuotedMessageMeta(message);
  const contactCardMeta = extractWhapiContactCardMeta(message);
  const locationMeta = extractWhapiLocationMeta(message);
  const inviteMeta = extractWhapiInviteMeta(message);
  const interactiveMeta = extractWhapiInteractiveMeta(message);
  const patchStatusUpdatedAt = patch
    ? unixTimestampToIso(patch.trigger?.timestamp) || messageAt
    : messageAt;
  const result = await persistCommWhatsAppMessage(supabaseAdmin, {
    channelId: channel.id,
    externalChatId,
    phoneNumber: phoneDigits || null,
    displayName,
    pushName: isGroup ? null : resolvedName || (!isOwnChannelName(existingChat.pushName, channel.connected_user_name) ? existingChat.pushName : null),
    lastMessageText: summaryText,
    lastMessageDirection: direction,
    lastMessageAt: messageAt,
    // Registros system/unknown sem conteudo sao eventos auxiliares da Whapi,
    // nao uma mensagem do contato. Mantemos o registro para auditoria, mas
    // ele nao deve aparecer como nao lido nem acordar a IA.
    incrementUnread: !patch && direction === 'inbound' && !isTechnicalPlaceholder,
    externalMessageId: externalMessageId || null,
    direction,
    messageType: toTrimmedString(message.type) || 'text',
    deliveryStatus,
    textContent: summaryText,
    createdBy: null,
    source: toTrimmedString(message.source) || null,
    senderName: isGroup ? groupSenderName : getDirectChatDisplayNameCandidate(message, direction) || null,
    senderPhone: direction === 'outbound' ? channel.phone_number || null : (isGroup ? extractWhapiParticipantDigits(senderId) || null : phoneDigits || null),
    statusUpdatedAt: patchStatusUpdatedAt,
    errorMessage: null,
    mediaId: mediaMeta.mediaId,
    mediaUrl: mediaMeta.mediaUrl,
    mediaMimeType: mediaMeta.mediaMimeType,
    mediaFileName: mediaMeta.mediaFileName,
    mediaSizeBytes: mediaMeta.mediaSizeBytes,
    mediaDurationSeconds: mediaMeta.mediaDurationSeconds,
    mediaCaption: mediaMeta.mediaCaption,
    metadata: {
      from_me: message.from_me === true,
      chat_id: externalChatId,
      from: toTrimmedString(message.from) || null,
      from_name: toTrimmedString(message.from_name) || null,
      chat_name: toTrimmedString(message.chat_name) || (isGroup ? groupName : null),
      ...(isGroup ? {
        is_group: true,
        group_id: externalChatId,
        sender_id: senderId || null,
        sender_name: groupSenderName,
      } : {}),
      link_preview: linkPreviewMeta,
      ...extractWhapiForwardedMeta(message),
      ...(inviteMeta ? { invite: inviteMeta } : {}),
      ...(quoteMeta ? { quote: quoteMeta } : {}),
      ...(contactCardMeta ? { contact_card: contactCardMeta } : {}),
      ...(locationMeta ? { location: locationMeta } : {}),
      ...(interactiveMeta ? { interactive: interactiveMeta } : {}),
      ...(patch ? {
        whapi_patch: {
          changes: patch.changes,
          trigger_id: toTrimmedString(patch.trigger?.id) || null,
          ...(isRecord(message.poll) ? { poll: message.poll } : {}),
          ...(Array.isArray(message.reactions) ? { reactions: message.reactions } : {}),
        },
      } : {}),
      edited: editedEvent ? true : false,
      edited_at: editedEvent?.editedAt ?? null,
      original_text_content: editedEvent?.originalText ?? null,
      edit_action_type: editedEvent?.actionType ?? null,
    },
  });

  if (isGroup && direction === 'inbound' && result.messageId && senderId) {
    await restoreWhapiGroupSenderPhone(supabaseAdmin, {
      channelId: channel.id,
      messageId: result.messageId,
      senderPhone: extractWhapiParticipantDigits(senderId) || null,
    });
  }

  if (isGroup && provider === 'whapi') {
    await ensureWhapiGroupChatMetadata(supabaseAdmin, {
      channelId: channel.id,
      groupId: externalChatId,
      name: incomingGroupName || null,
    });
  }

  if (direction === 'inbound' && !patch && !isTechnicalPlaceholder && !isGroup &&
      (provider === 'whapi' || result.inserted)) {
    try {
      await supabaseAdmin.rpc('resolve_comm_whatsapp_campaign_stop_on_reply', {
        p_chat_id: result.chatId,
        p_message_at: messageAt,
      });
    } catch {
      // Non-critical: stop_on_reply is best-effort. Failure does not
      // affect message persistence.
    }

    try {
      // No-op para qualquer chat que nao esteja com atendimento autonomo
      // ativado (a funcao verifica isso internamente) — so agenda/reagenda
      // a resposta da IA quando esse chat especifico foi ativado por um
      // fluxo de Abordagem.
      const usefulInbound = getMessageContent({ id: '', direction: 'inbound', delivery_status: 'received',
        message_type: toTrimmedString(message.type), text_content: summaryText, message_at: messageAt,
        media_caption: null, transcription_text: null });
      if (!usefulInbound) return { id: result.chatId };
      const scheduled = await supabaseAdmin.rpc('schedule_ai_autonomous_reply_job', {
        p_chat_id: result.chatId,
        p_delay_seconds: AI_AUTONOMOUS_REPLY_DEBOUNCE_SECONDS,
      });
      if (scheduled.error) throw new Error('Falha ao agendar resposta autonoma.');
      if (typeof EdgeRuntime !== 'undefined') {
        EdgeRuntime.waitUntil(dispatchPendingAutonomousReply(supabaseAdmin, result.chatId));
      }
      console.log('[comm-whatsapp-webhook] agendamento de resposta autonoma avaliado', {
        chatId: result.chatId,
        messageAt,
        debounceSeconds: AI_AUTONOMOUS_REPLY_DEBOUNCE_SECONDS,
      });
    } catch (error) {
      console.error('[comm-whatsapp-webhook] falha ao agendar resposta autonoma', {
        chatId: result.chatId,
        messageAt,
        error: error instanceof Error ? error.message : String(error),
      });
      // Best-effort: falha aqui nao pode impedir a persistencia da mensagem.
    }
  }

  return { id: result.chatId };
}

async function applyMessageStatus(
  supabaseAdmin: SupabaseClient,
  channelId: string,
  statusItem: Record<string, unknown>,
) {
  const externalMessageId = toTrimmedString(statusItem.id);
  if (!externalMessageId) return;

  const deliveryStatus = toTrimmedString(statusItem.status);
  if (!deliveryStatus) return;
  const statusUpdatedAt = stringTimestampToIso(statusItem.timestamp) || getNowIso();

  if (deliveryStatus === 'deleted') {
    await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId,
      targetExternalMessageId: externalMessageId,
      mutationType: 'delete',
      occurredAt: statusUpdatedAt,
      payload: { action_type: 'deleted', deleted_by: null },
      dedupeKey: `status-delete:${externalMessageId}:${statusUpdatedAt}`,
    });
    return;
  }

  await updateCommWhatsAppMessageStatus(supabaseAdmin, {
    channelId,
    externalMessageId,
    deliveryStatus,
    statusUpdatedAt,
    errorMessage: toTrimmedString(statusItem.error) || toTrimmedString(statusItem.details) || null,
  });
}

async function syncChannelHealth(
  supabaseAdmin: SupabaseClient,
  channel: ChannelRow,
  payload: Record<string, unknown>,
) {
  const health = isRecord(payload.health) ? payload.health : {};
  const statusText = getHealthStatusText(payload);
  const { error } = await supabaseAdmin
    .from('comm_whatsapp_channels')
    .update({
      whapi_channel_id: toTrimmedString(payload.channel_id) || channel.whapi_channel_id,
      connection_status: statusText || 'unknown',
      health_status: statusText || 'unknown',
      last_webhook_received_at: getNowIso(),
      health_snapshot: health,
      last_error: null,
    })
    .eq('id', channel.id);

  if (error) {
    throw new Error(`Erro ao sincronizar status do canal: ${error.message}`);
  }
}

async function syncChannelUser(
  supabaseAdmin: SupabaseClient,
  channel: ChannelRow,
  payload: Record<string, unknown>,
) {
  const user = isRecord(payload.user) ? payload.user : {};
  const event = isRecord(payload.event) ? payload.event : {};
  const eventAction = toTrimmedString(event.event);

  const { error } = await supabaseAdmin
    .from('comm_whatsapp_channels')
    .update({
      whapi_channel_id: toTrimmedString(payload.channel_id) || channel.whapi_channel_id,
      phone_number: normalizeCommWhatsAppPhone(user.id) || channel.phone_number,
      connected_user_name: toTrimmedString(user.name) || channel.connected_user_name,
      connection_status: eventAction === 'delete' ? 'DISCONNECTED' : 'AUTH',
      health_status: eventAction === 'delete' ? 'DISCONNECTED' : 'AUTH',
      last_webhook_received_at: getNowIso(),
      last_error: null,
    })
    .eq('id', channel.id);

  if (error) {
    throw new Error(`Erro ao sincronizar usuario do canal: ${error.message}`);
  }
}

Deno.serve(async (req: Request) => {
  const correlationId = crypto.randomUUID();

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return new Response(JSON.stringify({ error: 'Metodo nao permitido' }), {
      status: 405,
      headers: jsonHeaders,
    });
  }

  let startedAt = 0;
  let lease: { admin: SupabaseClient; id: string } | null = null;

  try {
    const supabaseAdmin = createServiceClient();
    const channel = (await ensurePrimaryChannel(supabaseAdmin)) as ChannelRow;
    const requestUrl = new URL(req.url);
    if (requestUrl.searchParams.get('provider') === 'zapi') {
      return await handleZapiCallback(req, supabaseAdmin, channel, (message) =>
        persistMessageFromWebhook(supabaseAdmin, channel, message, 'post', null, 'zapi'));
    }
    if (requestUrl.searchParams.get('provider') === 'uazapi') {
      return await handleUazapiCallback(req, supabaseAdmin, channel, (message) =>
        persistMessageFromWebhook(supabaseAdmin, channel, message, 'post', null, 'uazapi'));
    }
    const channelSlug = requestUrl.searchParams.get('channel')?.trim() || COMM_WHATSAPP_CHANNEL_SLUG;
    const webhookSecret = getCommWhatsAppWebhookSecret();

    if (!webhookSecret) {
      console.error(`[${correlationId}] segredo do webhook nao configurado via env COMM_WHATSAPP_WEBHOOK_SECRET`);
      return new Response(JSON.stringify({ error: 'Webhook nao configurado' }), {
        status: 500,
        headers: jsonHeaders,
      });
    }

    if (channelSlug !== channel.slug) {
      return new Response(JSON.stringify({ error: 'Canal invalido' }), {
        status: 404,
        headers: jsonHeaders,
      });
    }

    const headerSecret = req.headers.get(COMM_WHATSAPP_WEBHOOK_SECRET_HEADER);
    const querySecret = requestUrl.searchParams.get(COMM_WHATSAPP_WEBHOOK_SECRET_QUERY_PARAM);
    // Autoriza se o header OU o query param baterem — a Whapi guarda o header
    // custom via API (nao aparece na tela deles pra editar), entao ele pode
    // ficar desatualizado numa rotacao de segredo enquanto a URL, que a gente
    // reescreve automaticamente no painel, ja esta correta. Ver comentario em
    // isCommWhatsAppWebhookRequestAuthorized.
    if (!isCommWhatsAppWebhookRequestAuthorized(headerSecret, querySecret, webhookSecret)) {
      console.warn(`[${correlationId}] webhook não autorizado`);
      return new Response(JSON.stringify({ error: 'Webhook nao autorizado' }), {
        status: 401,
        headers: jsonHeaders,
      });
    }

    const rawPayloadText = await req.text().catch(() => null);
    if (!rawPayloadText) {
      return new Response(JSON.stringify({ error: 'Payload vazio' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const parsedPayload: unknown = JSON.parse(rawPayloadText);
    // O body customizado da Whapi pode ser apenas o array de mensagens. O
    // restante do handler trabalha com envelope, então normalizamos o array
    // sem perder o suporte já existente no parser compartilhado.
    const payload = Array.isArray(parsedPayload)
      ? { messages: parsedPayload }
      : parsedPayload;
    if (!isRecord(payload)) {
      return new Response(JSON.stringify({ error: 'Payload invalido' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const event = isRecord(payload.event) ? payload.event : {};
    const eventType = toTrimmedString(event.type).toLowerCase();
    const eventAction = toTrimmedString(event.event).toLowerCase();
    const incomingChannelId = toTrimmedString(payload.channel_id);
    if (incomingChannelId && channel.whapi_channel_id && incomingChannelId !== channel.whapi_channel_id) {
      return Response.json({ error: 'Instância não autorizada para o canal.' }, { status: 400 });
    }
    const transport = await readWhatsAppTransport(supabaseAdmin);
    if (transport.provider !== 'whapi') {
      if (eventType === 'statuses' && Array.isArray(payload.statuses)) {
        for (const status of payload.statuses) {
          if (isRecord(status) && messageProvider(toTrimmedString(status.id)) === 'whapi') {
            await applyMessageStatus(supabaseAdmin, channel.id, status);
          }
        }
      }
      return Response.json({ success: true, skipped: 'inactive_provider' });
    }
    lease = { admin: supabaseAdmin, id: (await beginWhatsAppOperation(supabaseAdmin, transport)).id };
    const nowIso = getNowIso();

    console.log(
      `[${correlationId}] entry handler_version=${WEBHOOK_HANDLER_VERSION} `
      + `event_type=${eventType} event_action=${eventAction} method=${req.method}`,
    );

    startedAt = Date.now();

    const archivePath = await archiveRawPayload(supabaseAdmin, correlationId, rawPayloadText, eventType, eventAction);
    if (!archivePath) {
      console.warn(`[${correlationId}] payload bruto nao arquivado (nao critico)`);
    }

    await supabaseAdmin
      .from('comm_whatsapp_channels')
      .update({
        whapi_channel_id: toTrimmedString(payload.channel_id) || channel.whapi_channel_id,
        last_webhook_received_at: nowIso,
        last_error: null,
      })
      .eq('id', channel.id);

    if (eventType === 'calls' && eventAction === 'post' && Array.isArray(payload.calls)) {
      const instanceId = incomingChannelId || channel.whapi_channel_id || '';
      for (const item of payload.calls) {
        await recordWhatsAppCall(supabaseAdmin, channel.id, normalizeWhapiCall(item, instanceId, channel.phone_number));
      }
    }

    // Não condicionar ao `event.type`: no body customizado da Whapi esse
    // envelope pode não existir, embora `messages`, `message` ou `data`
    // contenham uma mensagem válida. O parser é conservador e retorna vazio
    // para status/canal, portanto é seguro inspecionar todo payload.
    const messageItems = extractWhapiWebhookMessageItems(payload);
    let persistedMessages = 0;
    let duplicateMessages = 0;
    let skippedMessages = 0;
    const duplicateDiagnostics: DuplicateMessageDiagnostic[] = [];
    let mediaSettingsPromise: ReturnType<typeof ensureCommWhatsAppSettings> | null = null;
    const loadMediaSettings = () => {
      mediaSettingsPromise ??= ensureCommWhatsAppSettings(supabaseAdmin);
      return mediaSettingsPromise;
    };

    if (messageItems.length > 0) {
      for (const rawItem of messageItems) {
        const item = {
          ...rawItem,
          message: withResolvedMessageChatId(rawItem.message),
        };

        const chatId = resolveMessageChatId(item.message);
        const messageAt = unixTimestampToIso(item.message.timestamp);
        if (!chatId || !isInboxWhapiChatId(chatId) || messageProvider(toTrimmedString(item.message.id)) !== 'whapi' ||
            (transport.revision > 0 && (!messageAt || Date.parse(messageAt) < Date.parse(transport.changedAt)))) {
          skippedMessages += 1;
          continue;
        }

        const eventKey = buildWhapiWebhookMessageReceiptKey(eventAction, item);
        const matchingReceipt = await findEventReceipt(supabaseAdmin, eventKey);
        if (matchingReceipt) {
          duplicateMessages += 1;
          const diagnostic: DuplicateMessageDiagnostic = {
            event_key: eventKey,
            event_action: eventAction || null,
            chat_id: chatId,
            ...describeMessageIdentity(item),
            current_archive_path: archivePath,
            matched_receipt_id: matchingReceipt.id,
            matched_channel_id: matchingReceipt.channel_id,
            matched_resource_id: matchingReceipt.resource_id,
            matched_received_at: matchingReceipt.received_at,
            matched_archive_path: matchingReceipt.payload_archive_path,
          };
          if (duplicateDiagnostics.length < MAX_DUPLICATE_DIAGNOSTICS) {
            duplicateDiagnostics.push(diagnostic);
          }
          console.warn(`[${correlationId}] duplicate message`, diagnostic);
          continue;
        }

        const chat = await persistMessageFromWebhook(
          supabaseAdmin,
          channel,
          item.message,
          eventAction,
          item.patch,
        );
        if (!chat) {
          skippedMessages += 1;
          continue;
        }

        const mediaMeta = extractWhapiMediaMeta(item.message);
        queueWhatsAppMediaArchive(item.message.from_me === true ? 'outbound' : 'inbound', mediaMeta.mediaId ? {
          mediaId: mediaMeta.mediaId,
          mediaUrl: mediaMeta.mediaUrl,
          mimeType: mediaMeta.mediaMimeType,
          fileName: mediaMeta.mediaFileName,
        } : null, {
          loadSettings: loadMediaSettings,
          archive: ({ token, mediaId, mediaUrl, mimeType, fileName }) => cacheCommWhatsAppMedia(supabaseAdmin, {
            token,
            mediaId,
            mediaUrl,
            fallbackMimeType: mimeType,
            fallbackFileName: fileName,
          }),
          waitUntil: (task) => {
            if (typeof EdgeRuntime !== 'undefined') {
              EdgeRuntime.waitUntil(task);
              return;
            }

            void task;
          },
          onError: () => console.error(`[${correlationId}] falha ao arquivar anexo recebido`),
        });

        await recordEventReceipt(
          supabaseAdmin,
          channel.id,
          eventKey,
          'message',
          toTrimmedString(item.receipt.id) || toTrimmedString(item.message.id) || null,
          {
            event_action: eventAction,
            chat_id: chatId,
            from_me: item.message.from_me === true,
          },
          archivePath,
        );
        persistedMessages += 1;
      }
    }

    if ((eventType === 'messages' || eventType === 'message') && messageItems.length === 0) {
      console.warn(`[${correlationId}] evento de mensagem sem itens reconhecidos`);
    }

    const groupEvents = extractWhapiGroupEvents(payload);
    let persistedGroupEvents = 0;
    let duplicateGroupEvents = 0;
    for (const groupEvent of groupEvents) {
      const eventKey = buildWhapiGroupEventReceiptKey(groupEvent);
      if (await findEventReceipt(supabaseAdmin, eventKey)) {
        duplicateGroupEvents += 1;
        continue;
      }

      const result = await persistWhapiGroupEvent(supabaseAdmin, {
        channelId: channel.id,
        event: groupEvent,
        providerEventKey: eventKey,
      });

      const accepted = await recordEventReceipt(
        supabaseAdmin,
        channel.id,
        eventKey,
        'group',
        groupEvent.groupId,
        {
          event_action: eventAction,
          group_id: groupEvent.groupId,
          event_type: groupEvent.eventType,
          action: groupEvent.action,
          participant_ids: groupEvent.participantIds,
          chat_id: result.chatId,
        },
        archivePath,
      );
      if (accepted) persistedGroupEvents += 1;
    }

    const presenceItems = extractWhapiPresenceItems(payload)
      .filter((presence) => isWhapiTransientPresenceStatus(presence.status));
    let persistedPresences = 0;
    for (const presence of presenceItems) {
      const persisted = await persistWhapiPresence(supabaseAdmin, {
        channelId: channel.id,
        item: presence,
      });
      if (!persisted) continue;

      persistedPresences += 1;
    }

    if (eventType === 'statuses' && Array.isArray(payload.statuses)) {
      for (const item of payload.statuses) {
        if (!isRecord(item) || messageProvider(toTrimmedString(item.id)) !== 'whapi') continue;

        const eventKey = buildStatusEventKey(eventAction, item);
        if (await findEventReceipt(supabaseAdmin, eventKey)) continue;

        await applyMessageStatus(supabaseAdmin, channel.id, item);

        await recordEventReceipt(
          supabaseAdmin,
          channel.id,
          eventKey,
          'status',
          toTrimmedString(item.id) || null,
          {
            event_action: eventAction,
            status: toTrimmedString(item.status),
            recipient_id: normalizeWhapiChatId(item.recipient_id),
          },
          archivePath,
        );
      }
    }

    if ((eventType === 'channel' || eventType === 'channels') && isRecord(payload.health)) {
      const eventKey = buildChannelEventKey(eventAction, payload);
      const accepted = await recordEventReceipt(
        supabaseAdmin,
        channel.id,
        eventKey,
        'channel',
        toTrimmedString(payload.channel_id) || null,
        {
          event_action: eventAction,
          status: getHealthStatusText(payload),
        },
        archivePath,
      );

      if (accepted) {
        await syncChannelHealth(supabaseAdmin, channel, payload);
      }
    }

    if (eventType === 'users' && isRecord(payload.user)) {
      const eventKey = buildUserEventKey(eventAction, payload);
      const accepted = await recordEventReceipt(
        supabaseAdmin,
        channel.id,
        eventKey,
        'user',
        toTrimmedString(payload.channel_id) || null,
        {
          event_action: eventAction,
          user_id: normalizeCommWhatsAppPhone((payload.user as Record<string, unknown>).id),
        },
        archivePath,
      );

      if (accepted) {
        await syncChannelUser(supabaseAdmin, channel, payload);
      }
    }

    const elapsed = Date.now() - startedAt;
    const duplicateDiagnosticJson = JSON.stringify(duplicateDiagnostics);
    console.log(
      `[${correlationId}] complete handler_version=${WEBHOOK_HANDLER_VERSION} elapsed=${elapsed}ms success=true `
      + `message_items=${messageItems.length} persisted=${persistedMessages} `
      + `duplicates=${duplicateMessages} skipped=${skippedMessages} `
      + `duplicate_diagnostics=${duplicateDiagnosticJson}`,
    );

    return new Response(JSON.stringify({
      success: true,
      correlation_id: correlationId,
      handler_version: WEBHOOK_HANDLER_VERSION,
      messages: {
        received: messageItems.length,
        persisted: persistedMessages,
        duplicates: duplicateMessages,
        skipped: skippedMessages,
        duplicate_diagnostics: duplicateDiagnostics,
        duplicate_diagnostics_truncated: duplicateMessages > duplicateDiagnostics.length,
      },
      groups: {
        received: groupEvents.length,
        persisted: persistedGroupEvents,
        duplicates: duplicateGroupEvents,
      },
      presences: {
        received: presenceItems.length,
        persisted: persistedPresences,
        duplicates: 0,
      },
    }), {
      status: 200,
      headers: jsonHeaders,
    });
  } catch (error) {
    const elapsed = Date.now() - (startedAt || 0);
    console.error(`[${correlationId}] error elapsed=${elapsed}ms`, error);

    try {
      const supabaseAdmin = createServiceClient();
      const channel = await ensurePrimaryChannel(supabaseAdmin);
      await supabaseAdmin
        .from('comm_whatsapp_channels')
        .update({
          last_error: error instanceof Error ? error.message : 'Erro inesperado no webhook.',
          last_webhook_received_at: getNowIso(),
        })
        .eq('id', channel.id);
    } catch (secondaryError) {
      console.error(`[${correlationId}] falha ao persistir erro`, secondaryError);
    }

    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno no webhook.' }),
      {
        status: 500,
        headers: jsonHeaders,
      },
    );
  } finally {
    if (lease) await finishWhatsAppOperation(lease.admin, lease.id);
  }
});
