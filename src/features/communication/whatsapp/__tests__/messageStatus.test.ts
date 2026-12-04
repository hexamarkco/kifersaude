import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { CommWhatsAppMessage } from '../domain/types';
import {
  getMessageDisplayMetadataSignature,
  mergeCommWhatsAppMessages,
  messagesReferToSameDelivery,
  resolveDeliveryStatus,
} from '../messageStatus';

const baseMessage = (overrides: Partial<CommWhatsAppMessage>): CommWhatsAppMessage => ({
  id: overrides.id ?? 'message-1',
  chat_id: overrides.chat_id ?? 'chat-1',
  channel_id: overrides.channel_id ?? 'channel-1',
  external_message_id: overrides.external_message_id ?? 'external-1',
  direction: overrides.direction ?? 'outbound',
  message_type: overrides.message_type ?? 'text',
  delivery_status: overrides.delivery_status ?? 'pending',
  text_content: overrides.text_content ?? 'Oi',
  message_at: overrides.message_at ?? '2026-05-27T10:00:00.000Z',
  created_by: overrides.created_by ?? null,
  source: overrides.source ?? null,
  sender_name: overrides.sender_name ?? null,
  sender_phone: overrides.sender_phone ?? null,
  status_updated_at: overrides.status_updated_at ?? '2026-05-27T10:00:00.000Z',
  error_message: overrides.error_message ?? null,
  media_id: overrides.media_id ?? null,
  media_url: overrides.media_url ?? null,
  media_mime_type: overrides.media_mime_type ?? null,
  media_file_name: overrides.media_file_name ?? null,
  media_size_bytes: overrides.media_size_bytes ?? null,
  media_duration_seconds: overrides.media_duration_seconds ?? null,
  media_caption: overrides.media_caption ?? null,
  transcription_text: overrides.transcription_text ?? null,
  transcription_status: overrides.transcription_status ?? null,
  transcription_provider: overrides.transcription_provider ?? null,
  transcription_model: overrides.transcription_model ?? null,
  transcription_error: overrides.transcription_error ?? null,
  transcription_updated_at: overrides.transcription_updated_at ?? null,
  metadata: overrides.metadata ?? {},
  created_at: overrides.created_at ?? '2026-05-27T10:00:00.000Z',
});

test('advances statuses monotonically', () => {
  assert.equal(resolveDeliveryStatus('pending', 'sent'), 'sent');
  assert.equal(resolveDeliveryStatus('sent', 'delivered'), 'delivered');
  assert.equal(resolveDeliveryStatus('delivered', 'read'), 'read');
});

test('preserva o resultado da ligação se uma consulta atrasada ainda a trouxer tocando', () => {
  const ringing = baseMessage({
    direction: 'system', message_type: 'call',
    metadata: { call: { priority: 2, state: 'ringing' } },
  });
  const finished = {
    ...ringing,
    message_at: '2026-05-27T09:59:59.000Z',
    metadata: { call: { priority: 5, state: 'answered', duration_seconds: 15 } },
  };
  const [merged] = mergeCommWhatsAppMessages([finished], [ringing]);
  assert.deepEqual(merged.metadata.call, finished.metadata.call);
  assert.equal(merged.message_at, finished.message_at);
  assert.notEqual(getMessageDisplayMetadataSignature(ringing), getMessageDisplayMetadataSignature(finished));
});

test('does not regress statuses', () => {
  assert.equal(resolveDeliveryStatus('read', 'delivered'), 'read');
  assert.equal(resolveDeliveryStatus('sent', 'pending'), 'sent');
});

test('only applies failed to non-terminal sends', () => {
  assert.equal(resolveDeliveryStatus('pending', 'failed'), 'failed');
  assert.equal(resolveDeliveryStatus('queued', 'failed'), 'failed');
  assert.equal(resolveDeliveryStatus('delivered', 'failed'), 'delivered');
});

test('does not let a stale non-failed status override a failed message', () => {
  // Espelha public.comm_whatsapp_should_apply_status: uma vez 'failed', só um
  // status igual ou mais avançado (delivered/read/...) pode substituir — um
  // 'sent' atrasado (webhook fora de ordem, retry do cliente) não deve
  // "reviver" a mensagem como enviada.
  assert.equal(resolveDeliveryStatus('failed', 'sent'), 'failed');
  assert.equal(resolveDeliveryStatus('failed', 'pending'), 'failed');
  assert.equal(resolveDeliveryStatus('failed', 'delivered'), 'delivered');
});

test('merges local and server messages by client request id', () => {
  const local = baseMessage({
    id: 'local-1',
    external_message_id: null,
    delivery_status: 'pending',
    source: 'local',
    metadata: { local_outgoing: true, client_request_id: 'request-1', client_order_at: '2026-05-27T10:00:00.000Z' },
  });
  const server = baseMessage({
    id: 'server-1',
    external_message_id: 'external-1',
    delivery_status: 'sent',
    metadata: { client_request_id: 'request-1' },
  });

  const merged = mergeCommWhatsAppMessages([server], [local]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'server-1');
  assert.equal(merged[0].delivery_status, 'sent');
  assert.deepEqual(merged[0].metadata, {
    local_outgoing: true,
    client_request_id: 'request-1',
    client_order_at: '2026-05-27T10:00:00.000Z',
  });
});

test('keeps the most advanced status when merging duplicates', () => {
  const delivered = baseMessage({ id: 'server-1', external_message_id: 'external-1', delivery_status: 'delivered' });
  const stale = baseMessage({ id: 'server-1', external_message_id: 'external-1', delivery_status: 'sent' });

  const merged = mergeCommWhatsAppMessages([delivered], [stale]);

  assert.equal(merged[0].delivery_status, 'delivered');
});

test('merges by id when identity keys diverge (webhook-first race)', () => {
  const webhookFirst = baseMessage({
    id: 'server-1',
    external_message_id: 'external-1',
    delivery_status: 'sent',
    metadata: { from_me: true, provider: 'whapi' },
  });
  const sendUpdate = baseMessage({
    id: 'server-1',
    external_message_id: 'external-1',
    delivery_status: 'sent',
    metadata: { from_me: true, provider: 'whapi', client_request_id: 'req-1' },
  });

  const merged = mergeCommWhatsAppMessages([webhookFirst], [sendUpdate]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'server-1');
  assert.ok(merged[0].metadata.client_request_id, 'client_request_id should survive');
  assert.equal(merged[0].metadata.client_request_id, 'req-1');
});

test('includes displayed metadata in the update signature', () => {
  const base = baseMessage({
    metadata: {
      link_preview: { url: 'https://example.com', title: 'Original' },
      invite: { title: 'Convite original' },
      reactions: [],
    },
  });
  const updated = baseMessage({
    metadata: {
      link_preview: { url: 'https://example.com', title: 'Atualizado' },
      invite: { title: 'Convite atualizado' },
      reactions: [{ actor_key: '5511999999999', emoji: '👍' }],
    },
  });

  assert.notEqual(
    getMessageDisplayMetadataSignature(base),
    getMessageDisplayMetadataSignature(updated),
  );
});

test('refreshes the displayed signature when forwarding information arrives', () => {
  const original = baseMessage({ metadata: {} });
  const forwarded = baseMessage({ metadata: { forwarded: true } });
  assert.notEqual(getMessageDisplayMetadataSignature(original), getMessageDisplayMetadataSignature(forwarded));
});

test('reconciles the link preview by WhatsApp id even without a client request id', () => {
  const local = baseMessage({
    id: 'local-link', source: 'local', external_message_id: 'external-link',
    text_content: 'Entre neste link: https://example.com',
    metadata: { local_outgoing: true, client_request_id: 'request-link' },
  });
  const preview = baseMessage({
    id: 'server-link', external_message_id: 'external-link',
    message_type: 'link_preview', delivery_status: 'delivered',
    message_at: '2026-05-27T10:01:00.000Z',
    text_content: local.text_content,
    metadata: { link_preview: { url: 'https://example.com', title: 'Example' } },
  });

  assert.equal(messagesReferToSameDelivery(local, preview), true);
  for (const [existing, incoming] of [[[local], [preview]], [[preview], [local]], [[local, preview], []]]) {
    const merged = mergeCommWhatsAppMessages(existing, incoming);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, preview.id);
    assert.equal(merged[0].message_type, 'link_preview');
    assert.equal(merged[0].delivery_status, 'delivered');
    assert.deepEqual(merged[0].metadata.link_preview, preview.metadata.link_preview);
    assert.equal(merged[0].metadata.client_request_id, 'request-link');
  }
});

test('a confirmation joins both the optimistic request and the earlier webhook', () => {
  const local = baseMessage({ id: 'local-link', source: 'local', metadata: { client_request_id: 'request-link' } });
  local.external_message_id = null;
  const webhook = baseMessage({ id: 'server-link', message_type: 'link_preview', delivery_status: 'delivered', metadata: { link_preview: { title: 'Example' } } });
  const confirmation = baseMessage({ id: 'server-link', metadata: { client_request_id: 'request-link' } });
  const merged = mergeCommWhatsAppMessages([local, webhook], [confirmation]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'server-link');
  assert.equal(merged[0].delivery_status, 'delivered');
  assert.deepEqual(merged[0].metadata.link_preview, webhook.metadata.link_preview);
});

test('keeps independent sends and identities from other conversations separate', () => {
  const first = baseMessage({ id: 'first', external_message_id: 'external-first', text_content: 'https://example.com' });
  const second = baseMessage({ id: 'second', external_message_id: 'external-second', text_content: first.text_content });
  const otherChat = baseMessage({ ...first, id: 'other-chat', chat_id: 'chat-2' });
  const otherChannel = baseMessage({ ...first, id: 'other-channel', channel_id: 'channel-2' });
  assert.equal(mergeCommWhatsAppMessages([first], [second, otherChat, otherChannel]).length, 4);
});
