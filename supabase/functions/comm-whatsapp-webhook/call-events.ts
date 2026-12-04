import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import {
  formatPhoneLabel, normalizeWhapiChatId, resolveCommWhatsAppCanonicalChatRoute, unixTimestampToIso,
} from '../_shared/comm-whatsapp.ts';
import { record, safeId, string } from '../_shared/comm-whatsapp/contracts.ts';

const phoneJid = /^([1-9]\d{7,14})@s\.whatsapp\.net$/;
const lidJid = /^\d+@lid$/;
type CallDirection = 'inbound' | 'outbound';
type CallState = 'started' | 'ringing' | 'ended' | 'answered' | 'missed' | 'rejected' | 'canceled' | 'failed';

const liveCallStates: Readonly<Record<string, { state: CallState; priority: number } | undefined>> = {
  initiated: { state: 'started', priority: 1 },
  offered: { state: 'ringing', priority: 2 },
  ringing: { state: 'ringing', priority: 2 },
  terminated: { state: 'ended', priority: 3 },
  accepted: { state: 'answered', priority: 4 },
  answered: { state: 'answered', priority: 4 },
  missed: { state: 'missed', priority: 4 },
  rejected: { state: 'rejected', priority: 4 },
  canceled: { state: 'canceled', priority: 4 },
};
const tags: Readonly<Record<string, string | undefined>> = { offer: 'offered', accept: 'accepted', terminate: 'terminated', reject: 'rejected' };
const logResults: Readonly<Record<number, CallState | undefined>> = {
  0: 'answered', 1: 'rejected', 2: 'canceled', 3: 'answered', 4: 'missed',
  5: 'failed', 6: 'failed', 8: 'failed', 9: 'canceled',
};
const lookup = <T>(entries: Readonly<Record<string, T | undefined>>, key: string) =>
  Object.hasOwn(entries, key) ? entries[key] : undefined;

type CallEvent = {
  id: string;
  chatJid: string;
  alternateLid: string;
  direction: CallDirection | null;
  state: CallState;
  priority: number;
  at: string;
  startedAt: string | null;
  video: boolean | null;
  duration: number | null;
};

function individualJid(value: unknown) {
  const raw = string(value);
  // WhatsApp signal participants may carry a device suffix before the domain.
  if (!/^(?:[1-9]\d{7,14}(?:(?::\d+)?@(?:s\.whatsapp\.net|c\.us))?|\d+(?::\d+)?@lid)$/i.test(raw)) return '';
  return normalizeWhapiChatId(raw.replace(/:\d+(?=@)/, ''));
}

const readBoolean = (value: unknown) => typeof value === 'boolean' ? value : null;
const callDirection = (fromMe: boolean | null): CallDirection | null =>
  fromMe === null ? null : fromMe ? 'outbound' : 'inbound';

export function normalizeUazapiCall(payload: Record<string, unknown>, instanceId: string): CallEvent | null {
  const event = record(payload.event);
  const final = payload.type === 'CallLog';
  if ((!final && payload.type !== 'Call') || payload.isGroup === true ||
      string(event.groupJID ?? event.GroupJID) || string(event.Type).toLowerCase() === 'group' ||
      string(payload.chatid).endsWith('@g.us')) return null;

  const instance = safeId(instanceId);
  const nativeId = safeId(final ? event.callID : event.CallID);
  if (!instance || !nativeId) return null;

  const incoming = readBoolean(event.isIncoming);
  const direction = callDirection(final && incoming !== null ? !incoming : readBoolean(payload.fromMe));
  const owner = individualJid(payload.owner);
  const explicitChat = individualJid(payload.chatid);
  const participant = direction === 'inbound'
    ? [payload.sender_pn, event.callCreatorJID, event.CallCreator, event.CallCreatorAlt, payload.sender_lid, event.From]
    : [event.From, payload.sender_pn];
  const chatJid = [explicitChat, ...participant, payload.chatlid].map(individualJid)
    .find((jid) => jid && jid !== owner) || '';
  const alternateLid = [payload.chatlid, direction === 'inbound' ? payload.sender_lid : null]
    .map(individualJid).find((jid) => lidJid.test(jid)) || '';
  const media = string(event.Media).toLowerCase();
  const video = readBoolean(event.isVideo) ?? (media === 'video' ? true : media === 'audio' ? false : null);
  const id = `call:uazapi:${instance}:${nativeId}`;

  if (final) {
    const startedAt = unixTimestampToIso(event.startTime);
    if (!startedAt) return null;
    const state = typeof event.callResult === 'number' ? logResults[event.callResult] ?? 'ended' : 'ended';
    const duration = typeof event.duration === 'number' && Number.isInteger(event.duration)
      && event.duration > 0 && event.duration <= 2_147_483_647 ? event.duration : null;
    return { id, direction, chatJid, alternateLid, state, priority: 5, at: startedAt, startedAt, video, duration };
  }

  const phase = string(payload.callState).toLowerCase() || lookup(tags, string(record(event.Data).Tag).toLowerCase());
  const reason = string(event.Reason).toLowerCase();
  const status = lookup(liveCallStates, phase === 'terminated' && reason === 'accepted_elsewhere' ? 'accepted' : phase ?? '');
  const timestamp = string(event.Timestamp);
  const epoch = timestamp ? Date.parse(timestamp) : Number.NaN;
  if (!status || !Number.isFinite(epoch)) return null;
  return { id, direction, chatJid, alternateLid, ...status, at: new Date(epoch).toISOString(), startedAt: null, video, duration: null };
}

export function normalizeWhapiCall(input: unknown, instanceId: string, ownPhone: string | null): CallEvent | null {
  const event = record(input);
  const instance = safeId(instanceId);
  const nativeId = safeId(event.id);
  const status = lookup(liveCallStates, string(event.status));
  const at = unixTimestampToIso(event.timestamp);
  if (!instance || !nativeId || !status || !at || event.group_call === true || string(event.chat_id).endsWith('@g.us')) return null;

  const owner = individualJid(ownPhone);
  const from = individualJid(event.from);
  const chat = individualJid(event.chat_id);
  const chatJid = chat && chat !== owner ? chat : from !== owner ? from : '';
  const fromMe = readBoolean(event.from_me) ??
    (from && from === owner ? true : from && from === chatJid ? false : null);
  const ignoredLiveStatus = event.offline_call === true && status.priority <= 2;
  return {
    id: `call:whapi:${instance}:${nativeId}`, chatJid, alternateLid: '', direction: callDirection(fromMe),
    state: ignoredLiveStatus ? 'ended' : status.state,
    priority: ignoredLiveStatus ? 3 : status.priority,
    at, startedAt: null, video: readBoolean(event.video_call), duration: null,
  };
}

export async function recordWhatsAppCall(
  admin: SupabaseClient,
  channelId: string,
  call: CallEvent | null,
) {
  if (!call) return;
  let chatJid = call.chatJid;
  let phone = phoneJid.exec(chatJid)?.[1] ?? null;
  const lid = lidJid.test(chatJid) ? chatJid : call.alternateLid;
  if (lid) {
    const route = await resolveCommWhatsAppCanonicalChatRoute(admin, { channelId, externalChatId: lid });
    const verifiedPhone = phoneJid.exec(route.externalChatId)?.[1];
    if (route.identityConflict || (verifiedPhone && phone && verifiedPhone !== phone)) return;
    if (lid === chatJid) {
      if (route.chatId && !route.deletedAt && verifiedPhone && route.phoneNumber === verifiedPhone) {
        chatJid = route.externalChatId;
        phone = verifiedPhone;
      } else {
        // An unlinked LID cannot open a chat. A call ID can still complete an existing row.
        chatJid = '';
      }
    }
  }
  const route = chatJid ? await resolveCommWhatsAppCanonicalChatRoute(admin, { channelId, externalChatId: chatJid }) : null;
  if (route?.identityConflict || route?.deletedAt || (phone && route?.phoneNumber && route.phoneNumber !== phone)) return;

  const { error } = await admin.rpc('comm_whatsapp_record_call', {
    p_channel_id: channelId,
    p_external_id: call.id,
    p_chat_jid: route?.externalChatId || null,
    p_phone: phone,
    p_display_name: route?.displayName || (phone ? formatPhoneLabel(phone) : null),
    p_call_direction: call.direction,
    p_state: call.state,
    p_priority: call.priority,
    p_occurred_at: call.at,
    p_started_at: call.startedAt,
    p_video: call.video,
    p_duration_seconds: call.duration,
  });
  if (error) throw new Error('Não foi possível registrar a ligação do WhatsApp.');
}
