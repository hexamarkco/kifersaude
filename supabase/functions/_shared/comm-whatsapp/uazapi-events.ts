import type { WhapiGroupSnapshot } from '../whapi-group-webhook-parser.ts';
import { record, string } from './contracts.ts';
import { uazapiExternalId, uazapiStatus } from './uazapi.ts';

const directJid = /^[1-9]\d{7,14}@s\.whatsapp\.net$/;
const groupJid = /^\d+(?:-\d+)?@g\.us$/;
const lidJid = /^\d+@lid$/;
const types: Record<string, string> = {
  conversation: 'text', extendedtext: 'text', text: 'text',
  image: 'image', video: 'video', document: 'document', audio: 'audio', sticker: 'sticker',
  ptt: 'voice', location: 'location', contact: 'contact', contactsarray: 'contact',
  reaction: 'reaction',
};
const mediaTypes = new Set(['image', 'video', 'document', 'audio', 'voice', 'sticker']);

export function normalizeUazapiMessage(input: unknown, instanceId: string) {
  const message = record(input);
  const nativeId = string(message.messageid);
  const id = uazapiExternalId(instanceId, nativeId);
  const originalChat = string(message.chatid);
  const timestamp = message.messageTimestamp;
  const fromMe = message.fromMe;
  if (!id || typeof fromMe !== 'boolean' || typeof timestamp !== 'number' ||
      !Number.isSafeInteger(timestamp) || timestamp < 1_000_000_000_000 || timestamp > 8_640_000_000_000_000) return null;
  const at = new Date(timestamp).toISOString();
  let chatId = originalChat;
  if (lidJid.test(chatId) && !fromMe && message.isGroup === false && message.sender_lid === chatId &&
      directJid.test(string(message.sender_pn))) {
    chatId = string(message.sender_pn);
  }
  if (!directJid.test(chatId) && !groupJid.test(chatId)) {
    return lidJid.test(chatId) ? { kind: 'identity' as const, id, at, lid: chatId } : null;
  }
  const lid = lidJid.test(originalChat) ? originalChat : null;
  const text = typeof message.text === 'string' ? message.text : '';
  const edited = string(message.edited);
  if (edited) {
    // The edit event has its own messageid. Its target may be owner-qualified.
    const providerId = string(message.id);
    const nativeSuffix = ':' + nativeId;
    const owner = providerId.endsWith(nativeSuffix) ? providerId.slice(0, -nativeSuffix.length) : '';
    const nativeTarget = owner && edited.startsWith(owner + ':') ? edited.slice(owner.length + 1) : edited;
    const targetId = uazapiExternalId(instanceId, nativeTarget);
    const editedText = text || string(message.content);
    return targetId && editedText.trim()
      ? { kind: 'edit' as const, id, chatId, lid, at, targetId, editedText }
      : null;
  }
  const content = record(message.content);
  const typeKey = string(message.messageType).toLowerCase().replace(/message$/, '');
  const type = typeKey === 'audio' && (content.PTT === true || content.ptt === true) ? 'voice' : types[typeKey] || 'unknown';
  const quote = uazapiExternalId(instanceId, message.quoted);
  const sender = string(message.sender_pn) || string(message.sender);
  return {
    kind: 'message' as const,
    id, chatId, at, fromMe, lid, media: mediaTypes.has(type), trackingId: message.wasSentByApi === true && message.track_source === 'kifer-crm' ? string(message.track_id) : '',
    nativeId,
    payload: {
      id, chat_id: chatId, from_me: fromMe, timestamp, type,
      status: fromMe ? uazapiStatus(message.status) || 'sent' : 'received',
      from: directJid.test(sender) || lidJid.test(sender) ? sender : '',
      from_name: fromMe && !groupJid.test(chatId) ? '' : string(message.senderName),
      text: { body: text },
      ...(quote ? { context: { quoted_id: quote } } : {}),
      ...(mediaTypes.has(type) ? { [type]: {
        caption: text, mime_type: string(content.mimetype ?? content.Mimetype),
        file_name: string(content.fileName ?? content.FileName),
      } } : {}),
      ...(type === 'location' ? { location: {
        latitude: content.degreesLatitude ?? content.DegreesLatitude,
        longitude: content.degreesLongitude ?? content.DegreesLongitude,
        name: string(content.name ?? content.Name),
        address: string(content.address ?? content.Address),
      } } : {}),
      ...(type === 'contact' ? { contact: { name: string(content.displayName ?? content.DisplayName), vcard: string(content.vcard ?? content.Vcard) } } : {}),
      ...(type === 'reaction' ? { action: {
        type: 'reaction', target: uazapiExternalId(instanceId, message.reaction), emoji: string(content.text ?? content.Text ?? text),
      } } : {}),
    } as Record<string, unknown>,
  };
}

export function normalizeUazapiReceipts(input: unknown, instanceId: string) {
  const payload = record(input);
  const event = record(payload.event);
  const group = payload.type === 'GroupReceipts' && event.IsGroup === true;
  if ((!group && event.IsFromMe !== true) || !Array.isArray(event.MessageIDs)) return [];
  const ids = event.MessageIDs.map((id) => uazapiExternalId(instanceId, id)).filter(Boolean);
  const receipts = payload.type === 'GroupReceipts' && Array.isArray(event.Receipts) ? event.Receipts : [
    { status: payload.state, timestamp: event.Timestamp },
  ];
  return receipts.flatMap((receipt) => {
    const row = record(receipt);
    const status = uazapiStatus(row.state ?? row.status);
    const timestamp = Number(row.timestamp);
    if (!status || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > 8_640_000_000_000) return [];
    return ids.map((id) => ({ id, status, at: new Date(timestamp * 1000).toISOString() }));
  });
}

export function normalizeUazapiGroup(input: unknown, id: string): WhapiGroupSnapshot | null {
  const group = record(input);
  if (!groupJid.test(id) || group.JID !== id) return null;
  const members = Array.isArray(group.Participants) ? group.Participants.map(record) : [];
  const participants = members.map((participant) => {
    const phone = string(participant.PhoneNumber);
    const jid = directJid.test(phone) ? phone : string(participant.JID);
    if (!directJid.test(jid) && !lidJid.test(jid)) return null;
    return {
      id: jid, name: string(participant.DisplayName),
      rank: participant.IsSuperAdmin === true ? 'creator' as const : participant.IsAdmin === true ? 'admin' as const : 'member' as const,
      membershipStatus: 'member' as const, raw: { provider: 'uazapi' },
    };
  });
  return {
    id, name: string(group.Name), description: string(group.Topic),
    chatPic: '', chatPicFull: '', createdAt: string(group.GroupCreated), nameAt: string(group.NameSetAt),
    createdBy: string(group.OwnerPN ?? group.OwnerJID), adminAddMemberMode: null,
    participants: participants.every((participant) => participant !== null) ? participants : [],
    raw: { provider: 'uazapi' },
  };
}
