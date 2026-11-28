import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import type { CommWhatsAppChannelRow } from '../comm-whatsapp.ts';
import { createUazapiAdapter, getUazapiCredentials } from './uazapi.ts';
import { ingestUazapiMessage } from './uazapi-ingest.ts';
import { record, string } from './contracts.ts';
import { beginWhatsAppOperation, finishWhatsAppOperation, WhatsAppTransportError, type WhatsAppTransportState } from './transport.ts';

declare const Deno: { env: { get(key: string): string | undefined } };

type HistoryChannel = Pick<CommWhatsAppChannelRow, 'id' | 'phone_number'>;

function createActiveAdapter(state: WhatsAppTransportState) {
  const credentials = getUazapiCredentials(Deno.env.get);
  if (state.provider !== 'uazapi' || credentials?.instanceId !== state.instanceId || !credentials) {
    throw new WhatsAppTransportError('Confira a configuração da instância ativa da Uazapi.', false, 503);
  }
  return { adapter: createUazapiAdapter(credentials), instanceId: credentials.instanceId };
}

export async function importUazapiPage(
  admin: SupabaseClient, state: WhatsAppTransportState, channel: HistoryChannel,
  options: { offset: number; limit: number; from?: number; to?: number; chatId?: string },
) {
  const { adapter, instanceId } = createActiveAdapter(state);
  const attempt = await beginWhatsAppOperation(admin, state);
  try {
    const connection = await adapter.getConnection();
    if (!connection.connected || !channel.phone_number || connection.phone !== channel.phone_number) {
      throw new WhatsAppTransportError('Confirme que a Uazapi está conectada com o número do canal principal.', false, 503);
    }
    return await importPage(admin, channel, instanceId, adapter, options);
  } finally {
    await finishWhatsAppOperation(admin, attempt.id);
  }
}

async function importPage(
  admin: SupabaseClient, channel: HistoryChannel, instanceId: string, adapter: ReturnType<typeof createUazapiAdapter>,
  options: { offset: number; limit: number; from?: number; to?: number; chatId?: string },
) {
  const page = await adapter.findMessages(options.offset, options.limit, options.chatId);
  let imported = 0;
  let updated = 0;
  let beforeWindow = page.messages.length > 0 && options.from !== undefined;
  for (const message of page.messages) {
    const at = record(message).messageTimestamp;
    if (typeof at !== 'number' || !Number.isSafeInteger(at)) {
      beforeWindow = false;
      continue;
    }
    if (options.from !== undefined && at < options.from) continue;
    beforeWindow = false;
    if (options.to !== undefined && at > options.to) continue;
    const result = await ingestUazapiMessage(admin, channel, instanceId, message);
    if (result?.inserted) imported++;
    else if (result) updated++;
  }
  return { fetched: page.messages.length, imported, inserted: imported, updated, nextOffset: beforeWindow ? null : page.nextOffset };
}

export async function discoverUazapiChats(state: WhatsAppTransportState, channelPhone: string | null, offset: number, limit: number) {
  const { adapter } = createActiveAdapter(state);
  const connection = await adapter.getConnection();
  if (!connection.connected || !channelPhone || connection.phone !== channelPhone) {
    throw new WhatsAppTransportError('Confirme a conexão com o número do canal principal antes de sincronizar.', false, 503);
  }
  const page = record(await adapter.findChats(offset, limit));
  const pagination = record(page.pagination);
  const next = pagination.nextOffset;
  if (!Array.isArray(page.chats) || typeof pagination.hasMore !== 'boolean' ||
      (pagination.hasMore && (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= offset))) {
    throw new WhatsAppTransportError('A Uazapi não confirmou a lista de conversas.', false, 502);
  }
  const chats = page.chats.map(record).flatMap((chat) => {
    const externalChatId = string(chat.wa_chatid);
    if (!/^(?:[1-9]\d{7,14}@s\.whatsapp\.net|\d+(?:-\d+)?@g\.us)$/.test(externalChatId)) return [];
    const timestamp = Number(chat.wa_lastMsgTimestamp);
    const lastMessageAt = Number.isFinite(timestamp) && timestamp > 0
      ? Math.floor(timestamp > 1e12 ? timestamp / 1000 : timestamp) : null;
    return [{ externalChatId, lastMessageAt }];
  });
  return { chats, nextChatOffset: pagination.hasMore ? Number(next) : null, hasMoreChats: pagination.hasMore };
}

export async function runUazapiRecovery(admin: SupabaseClient, state: WhatsAppTransportState, channel: HistoryChannel) {
  const { adapter, instanceId } = createActiveAdapter(state);
  const now = new Date().toISOString();
  const leaseId = crypto.randomUUID();
  const { data: job, error } = await admin.from('whatsapp_transport_diagnostics').update({
    recovery_lease_id: leaseId, recovery_lease_until: new Date(Date.now() + 110_000).toISOString(),
  }).eq('provider', 'uazapi').eq('instance_id', instanceId).eq('recovery_revision', state.revision)
    .or('recovery_lease_until.is.null,recovery_lease_until.lt.' + now)
    .or('recovery_retry_at.is.null,recovery_retry_at.lte.' + now)
    .select('recovery_status,recovery_offset,recovery_failures,outage_started_at,recovered_connection_at').maybeSingle();
  if (error) throw new Error('Não foi possível reservar a verificação da Uazapi.');
  if (!job) return;

  const update = async (fields: Record<string, unknown>) => {
    const { error } = await admin.from('whatsapp_transport_diagnostics').update(fields)
      .eq('provider', 'uazapi').eq('instance_id', instanceId).eq('recovery_revision', state.revision)
      .eq('recovery_lease_id', leaseId);
    if (error) throw new Error('Não foi possível registrar o progresso da importação.');
  };

  const outageStartedAt = job.recovery_status === 'offline' || job.recovery_status === 'recovering'
    ? job.outage_started_at ?? now : now;
  let connectionVerified = false;
  let reservation = '';
  try {
    reservation = (await beginWhatsAppOperation(admin, state)).id;
    const connection = await adapter.getConnection();
    if (!connection.connected || !channel.phone_number || connection.phone !== channel.phone_number) {
      await update({
        connected: false, phone: connection.phone, checked_at: now,
        recovery_status: 'offline', outage_started_at: outageStartedAt,
        recovered_connection_at: null, recovery_offset: 0,
        error: 'Envios pausados até confirmar a conexão com o número do canal.',
      });
      return;
    }
    connectionVerified = true;
    if (job.recovery_status !== 'offline' && job.recovery_status !== 'recovering') {
      await update({ connected: true, phone: connection.phone, checked_at: now, recovery_failures: 0, recovery_retry_at: null, error: null });
      return;
    }
    const reconnectedAt = job.recovered_connection_at ?? now;
    await update({
      connected: true, phone: connection.phone, checked_at: now, recovery_status: 'recovering',
      recovered_connection_at: reconnectedAt, error: null,
    });
    const page = await importPage(admin, channel, instanceId, adapter, {
      offset: job.recovery_offset, limit: 30,
      from: Date.parse(job.outage_started_at ?? now) - 5 * 60_000, to: Date.parse(reconnectedAt),
    });
    await update({
      // Overlap pages because incoming messages can shift the offset while recovering.
      recovery_offset: page.nextOffset === null ? 0 : Math.max(job.recovery_offset + 1, page.nextOffset - 5),
      recovery_failures: 0, recovery_retry_at: null,
      ...(page.nextOffset === null ? { recovery_status: 'available_history_imported', last_recovery_at: new Date().toISOString() } : {}),
    });
  } catch {
    const failures = Math.min(job.recovery_failures + 1, 10);
    await update({
      recovery_failures: failures, recovery_retry_at: new Date(Date.now() + Math.min(15, 2 ** failures) * 60_000).toISOString(),
      ...(!connectionVerified ? {
        connected: false, recovery_status: 'offline', outage_started_at: outageStartedAt,
        recovered_connection_at: null, recovery_offset: 0,
      } : {}),
      error: connectionVerified ? 'A importação foi interrompida. O CRM vai retomar da última página confirmada.'
        : 'O CRM perdeu a confirmação da conexão e pausou novos envios.',
    });
  } finally {
    if (reservation) await finishWhatsAppOperation(admin, reservation);
    await update({ recovery_lease_id: null, recovery_lease_until: null });
  }
}
