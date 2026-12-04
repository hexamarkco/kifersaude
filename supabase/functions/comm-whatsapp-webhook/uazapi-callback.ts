import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import {
  isCommWhatsAppWebhookRequestAuthorized, persistWhapiPresence, updateCommWhatsAppMessageStatus,
} from '../_shared/comm-whatsapp.ts';
import { phoneDigits, record, string } from '../_shared/comm-whatsapp/contracts.ts';
import { beginWhatsAppOperation, finishWhatsAppOperation, readWhatsAppTransport } from '../_shared/comm-whatsapp/transport.ts';
import { createUazapiAdapter, getUazapiCredentials, httpsOrigin } from '../_shared/comm-whatsapp/uazapi.ts';
import { normalizeUazapiReceipts } from '../_shared/comm-whatsapp/uazapi-events.ts';
import { ingestUazapiMessage } from '../_shared/comm-whatsapp/uazapi-ingest.ts';
import { normalizeUazapiCall, recordWhatsAppCall } from './call-events.ts';

declare const Deno: { env: { get(key: string): string | undefined } };

export async function handleUazapiCallback(
  req: Request,
  admin: SupabaseClient,
  channel: { id: string; phone_number: string | null; slug: string },
  persistLive: (message: Record<string, unknown>) => Promise<{ id: string } | null>,
): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ error: 'Método inválido.' }, { status: 405 });
  const url = new URL(req.url);
  const credentials = getUazapiCredentials(Deno.env.get);
  const secret = string(Deno.env.get('UAZAPI_WEBHOOK_SECRET'));
  if (!credentials || secret.length < 32 || url.searchParams.get('channel') !== channel.slug ||
      !isCommWhatsAppWebhookRequestAuthorized(null, url.searchParams.get('secret'), secret)) {
    return Response.json({ error: 'Webhook não autorizado.' }, { status: 401 });
  }
  const payload = record(await req.json().catch(() => null));
  const type = string(payload.EventType);
  if (!type || !isCommWhatsAppWebhookRequestAuthorized(null, string(payload.token), credentials.token) ||
      httpsOrigin(string(payload.BaseUrl)) !== credentials.baseUrl ||
      !channel.phone_number || phoneDigits(payload.owner) !== channel.phone_number) {
    return Response.json({ error: 'Evento inválido para esta instância.' }, { status: 400 });
  }

  const now = new Date().toISOString();
  const diagnostic = async (extra: Record<string, unknown> = {}) => {
    const { error } = await admin.from('whatsapp_transport_diagnostics').upsert({
      provider: 'uazapi', instance_id: credentials.instanceId, last_webhook_at: now, ...extra,
    }, { onConflict: 'provider' });
    if (error) throw new Error('Falha ao registrar atividade do webhook.');
  };

  let reservation = '';
  try {
    const state = await readWhatsAppTransport(admin);
    const active = state.provider === 'uazapi' && state.instanceId === credentials.instanceId;
    await diagnostic();

    if (type === 'connection') {
      const instance = record(payload.instance);
      if (active && instance.status === 'disconnected') {
        // Read current status before acting on an event that can arrive out of order.
        const connection = await createUazapiAdapter(credentials).getConnection();
        if (!connection.connected) {
          const { error } = await admin.rpc('whatsapp_transport_note_uazapi_outage', {
            p_revision: state.revision, p_observed_at: now,
          });
          if (error) throw new Error('Falha ao registrar indisponibilidade.');
        }
      }
      return Response.json({ success: true });
    }

    if (type === 'messages_update') {
      for (const receipt of normalizeUazapiReceipts(payload, credentials.instanceId)) {
        await updateCommWhatsAppMessageStatus(admin, {
          channelId: channel.id, externalMessageId: receipt.id, deliveryStatus: receipt.status, statusUpdatedAt: receipt.at,
        });
      }
      return Response.json({ success: true });
    }

    if (!active) {
      const message = record(payload.message);
      const trackingId = string(message.track_id);
      if (type === 'messages' && message.fromMe === true && message.track_source === 'kifer-crm' &&
          /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(trackingId)) {
        const { data, error } = await admin.from('whatsapp_transport_attempts').select('id')
          .eq('id', trackingId).eq('provider', 'uazapi').eq('instance_id', credentials.instanceId)
          .not('operation_key', 'is', null).maybeSingle();
        if (error) throw new Error('Falha ao localizar tentativa anterior.');
        if (data) await ingestUazapiMessage(admin, channel, credentials.instanceId, message);
      }
      return Response.json({ success: true, skipped: 'inactive_provider' });
    }
    if (!['messages', 'history', 'presence', 'call'].includes(type)) return Response.json({ success: true, skipped: 'unsupported_event' });

    reservation = (await beginWhatsAppOperation(admin, state)).id;
    if (type === 'call') {
      await recordWhatsAppCall(admin, channel.id, normalizeUazapiCall(payload, credentials.instanceId));
    } else if (type === 'history') {
      if (payload.event === 'messages' && Array.isArray(payload.messages)) {
        for (const message of payload.messages) await ingestUazapiMessage(admin, channel, credentials.instanceId, message);
      } else if (payload.event === 'calls' && Array.isArray(payload.calls)) {
        for (const event of payload.calls) {
          await recordWhatsAppCall(admin, channel.id, normalizeUazapiCall({ type: 'CallLog', owner: payload.owner, event }, credentials.instanceId));
        }
      }
    } else if (type === 'messages') {
      const message = record(payload.message);
      if (!Object.keys(message).length) return Response.json({ error: 'Mensagem ausente.' }, { status: 400 });
      const timestamp = Number(message.messageTimestamp);
      const { data: recovery, error } = await admin.from('whatsapp_transport_diagnostics')
        .select('recovery_status,outage_started_at,recovered_connection_at')
        .eq('provider', 'uazapi').eq('instance_id', credentials.instanceId).eq('recovery_revision', state.revision)
        .maybeSingle();
      if (error) throw new Error('Falha ao verificar a janela de indisponibilidade.');
      const inOutage = recovery?.outage_started_at &&
        timestamp >= Date.parse(recovery.outage_started_at) &&
        (!recovery.recovered_connection_at || timestamp <= Date.parse(recovery.recovered_connection_at));
      const live = payload.resent !== true && !inOutage && recovery?.recovery_status !== 'offline' &&
        timestamp >= Date.parse(state.changedAt) && timestamp >= Date.parse(now) - 5 * 60_000;
      const result = await ingestUazapiMessage(admin, channel, credentials.instanceId, message, live ? persistLive : undefined);
      if (result && live && !result.event.fromMe) await diagnostic({ last_inbound_at: now });
    } else {
      const event = record(payload.event);
      const chatId = string(event.chatid ?? event.Chat);
      const presence = string(event.State).toLowerCase();
      const status = presence === 'composing' ? (event.Media === 'audio' ? 'recording' : 'typing')
        : presence === 'paused' ? 'unknown' : '';
      if (event.IsFromMe !== true && status && /^(?:[1-9]\d{7,14}@s\.whatsapp\.net|\d+(?:-\d+)?@g\.us)$/.test(chatId)) {
        await persistWhapiPresence(admin, { channelId: channel.id, item: { entryId: chatId, status, lastSeenAt: null, raw: { provider: 'uazapi' } } });
      }
    }
    return Response.json({ success: true });
  } catch {
    console.error('[uazapi-webhook] falha no processamento', { kind: ['messages', 'messages_update', 'connection', 'history', 'presence', 'call'].includes(type) ? type : 'other' });
    return Response.json({ error: 'Não foi possível processar o evento.' }, { status: 503 });
  } finally {
    if (reservation) await finishWhatsAppOperation(admin, reservation);
  }
}
