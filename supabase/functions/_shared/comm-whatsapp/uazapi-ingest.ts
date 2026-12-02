import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import {
  applyCommWhatsAppMessageMutation, extractWhapiReactionEvent, extractWhapiContactCardMeta, extractWhapiLocationMeta, extractWhapiMediaMeta, extractWhapiQuotedMessageMeta,
  formatPhoneLabel, persistCommWhatsAppMessage, resolveCommWhatsAppCanonicalChatRoute, summarizeWhapiMessage,
  type CommWhatsAppChannelRow,
} from '../comm-whatsapp.ts';
import { providerMediaId, record, string } from './contracts.ts';
import { normalizeUazapiMessage } from './uazapi-events.ts';

type LivePersistence = (message: Record<string, unknown>) => Promise<{ id: string } | null>;

export async function ingestUazapiMessage(
  admin: SupabaseClient,
  channel: Pick<CommWhatsAppChannelRow, 'id' | 'phone_number'>,
  instanceId: string,
  input: unknown,
  persistLive?: LivePersistence,
) {
  let event = normalizeUazapiMessage(input, instanceId);
  if (!event) return null;
  if (event.lid) {
    const original = await resolveCommWhatsAppCanonicalChatRoute(admin, { channelId: channel.id, externalChatId: event.lid });
    const provenJid = /^([1-9]\d{7,14})@s\.whatsapp\.net$/.exec(original.externalChatId);
    const provenRoute = original.chatId && !original.deletedAt && provenJid && original.phoneNumber === provenJid[1];
    if (original.identityConflict || (provenRoute && event.kind !== 'identity' && event.chatId !== original.externalChatId)) {
      await recordIdentityReview('identity_conflict', event.lid, original.phoneNumber);
      return null;
    }
    if (event.kind === 'identity') {
      if (!provenRoute) {
        await recordIdentityReview('unverified_identity', event.lid);
        return null;
      }
      event = normalizeUazapiMessage({ ...record(input), chatid: original.externalChatId }, instanceId);
    }
  }
  if (!event || event.kind === 'identity') return null;
  const route = await resolveCommWhatsAppCanonicalChatRoute(admin, { channelId: channel.id, externalChatId: event.chatId });
  const phone = /^([1-9]\d{7,14})@s\.whatsapp\.net$/.exec(event.chatId)?.[1] ?? null;
  if (route.identityConflict || (phone && route.phoneNumber && phone !== route.phoneNumber)) {
    await recordIdentityReview('identity_conflict', null, phone);
    return null;
  }

  if (event.kind === 'edit') {
    await applyCommWhatsAppMessageMutation(admin, {
      channelId: channel.id,
      targetExternalMessageId: event.targetId,
      mutationType: 'edit',
      eventExternalMessageId: event.id,
      occurredAt: event.at,
      payload: { edited_text: event.editedText, action_type: 'edit' },
      dedupeKey: event.id,
    });
    return null;
  }

  const type = string(event.payload.type);
  const mediaId = event.media ? await providerMediaId(event.id) : null;
  if (mediaId) event.payload[type] = { ...record(event.payload[type]), id: mediaId };

  let chatId: string | undefined;
  let inserted = false;
  if (type === 'reaction') {
    const reaction = extractWhapiReactionEvent(event.payload, 'reaction');
    if (!reaction?.targetExternalMessageId) return null;
    await applyCommWhatsAppMessageMutation(admin, {
      channelId: channel.id, targetExternalMessageId: reaction.targetExternalMessageId,
      mutationType: 'reaction', eventExternalMessageId: event.id, occurredAt: event.at,
      payload: { actor_key: reaction.actorKey, emoji: reaction.emoji, from_me: reaction.fromMe,
        from: reaction.from, from_name: reaction.fromName },
      dedupeKey: event.id,
    });
    return null;
  }
  if (persistLive) {
    chatId = (await persistLive(event.payload))?.id;
  } else {
    const summary = summarizeWhapiMessage(event.payload);
    const media = extractWhapiMediaMeta(event.payload);
    const direction = event.fromMe ? 'outbound' : 'inbound';
    const result = await persistCommWhatsAppMessage(admin, {
      channelId: channel.id, externalChatId: event.chatId, phoneNumber: phone,
      displayName: route.displayName || (phone ? formatPhoneLabel(phone) : 'Grupo'), pushName: null,
      lastMessageText: summary, lastMessageDirection: direction, lastMessageAt: event.at,
      incrementUnread: false, externalMessageId: event.id, direction, messageType: type,
      deliveryStatus: string(event.payload.status), textContent: summary, createdBy: null,
      source: null, senderName: string(event.payload.from_name) || null,
      senderPhone: event.fromMe ? channel.phone_number : phone, statusUpdatedAt: event.at, errorMessage: null,
      mediaId, mediaUrl: null, mediaMimeType: media.mediaMimeType, mediaFileName: media.mediaFileName,
      mediaSizeBytes: null, mediaDurationSeconds: null, mediaCaption: media.mediaCaption,
      metadata: {
        from_me: event.fromMe, chat_id: event.chatId, from: event.payload.from,
        history_import: true, is_group: event.chatId.endsWith('@g.us'),
        quote: extractWhapiQuotedMessageMeta(event.payload),
        contact_card: extractWhapiContactCardMeta(event.payload),
        location: extractWhapiLocationMeta(event.payload),
      },
    });
    chatId = result.chatId;
    inserted = result.inserted;
  }

  if (chatId && mediaId) {
    const { error } = await admin.from('comm_whatsapp_enrichment_jobs').upsert({
      kind: 'media_archive', channel_id: channel.id, chat_id: chatId,
      dedupe_key: 'uazapi-media:' + mediaId,
      payload: { provider: 'uazapi', instance_id: instanceId, media_id: mediaId, native_id: event.nativeId, media_type: type },
    }, { onConflict: 'dedupe_key', ignoreDuplicates: true });
    if (error) throw new Error('Não foi possível agendar o arquivamento do anexo.');
  }

  if (event.fromMe && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(event.trackingId)) {
    const { error } = await admin.from('whatsapp_transport_attempts')
      .update({ finished_at: new Date().toISOString(), uncertain: false, result: {
        id: event.id, status: string(event.payload.status), media_id: mediaId,
      } })
      .eq('id', event.trackingId).eq('provider', 'uazapi').eq('instance_id', instanceId)
      .not('operation_key', 'is', null).is('finished_at', null);
    if (error) throw new Error('Não foi possível conciliar a tentativa de envio.');
  }
  return chatId ? { id: chatId, event, inserted } : null;

  async function recordIdentityReview(reason: 'unverified_identity' | 'identity_conflict', lid: string | null, phone?: string | null) {
    if (!event) return;
    const { error } = await admin.from('whatsapp_transport_identity_review').upsert({
      channel_id: channel.id, external_message_id: event.id, occurred_at: event.at,
      lid, phone: phone ?? null, reason,
    }, { onConflict: 'external_message_id', ignoreDuplicates: true });
    if (error) throw new Error('Não foi possível registrar a revisão de identidade.');
  }
}
