import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { archiveCommWhatsAppMedia, getCachedCommWhatsAppMedia } from '../_shared/comm-whatsapp.ts';
import { providerMediaId, record } from '../_shared/comm-whatsapp/contracts.ts';
import { downloadUazapiMedia } from '../_shared/comm-whatsapp/uazapi-media.ts';
import { uazapiExternalId } from '../_shared/comm-whatsapp/uazapi.ts';

export async function loadQueuedUazapiMedia(admin: SupabaseClient, mediaId: string, channelId: string) {
  const lockToken = crypto.randomUUID();
  const now = new Date().toISOString();
  const { data: job, error } = await admin
    .from('comm_whatsapp_enrichment_jobs')
    .update({ status: 'processing', lock_token: lockToken, locked_at: now })
    .eq('dedupe_key', 'uazapi-media:' + mediaId)
    .eq('channel_id', channelId)
    .eq('kind', 'media_archive')
    .eq('status', 'queued')
    .eq('attempts', 0)
    .is('lock_token', null)
    .lte('next_attempt_at', now)
    .select('id, payload')
    .maybeSingle();

  if (error) throw new Error('Não foi possível reservar o preparo do anexo.');
  if (!job) return null;

  let file: Awaited<ReturnType<typeof downloadUazapiMedia>> | null = null;
  let archived = false;
  try {
    const payload = record(job.payload);
    const externalId = typeof payload.instance_id === 'string' && uazapiExternalId(payload.instance_id, payload.native_id);
    if (payload.provider !== 'uazapi' || payload.media_id !== mediaId || !externalId ||
      await providerMediaId(externalId) !== mediaId) {
      throw new Error('Anexo sem vínculo confirmado com a mensagem.');
    }

    // An outgoing attachment can reach Storage independently of the enrichment job.
    const cached = await getCachedCommWhatsAppMedia(admin, mediaId);
    if (cached) {
      file = { blob: cached, mimeType: cached.type || 'application/octet-stream' };
    } else {
      file = await downloadUazapiMedia(payload);
      await archiveCommWhatsAppMedia(admin, { mediaId, ...file });
    }
    archived = true;
  } catch {
    // A direct attempt does not consume the worker's retry budget.
    console.warn('[comm-whatsapp-media] anexo da Uazapi encaminhado para a fila');
  }

  const { error: releaseError } = await admin
    .from('comm_whatsapp_enrichment_jobs')
    .update({
      status: archived ? 'completed' : 'retrying',
      completed_at: archived ? new Date().toISOString() : null,
      last_error: archived ? null : 'O preparo imediato não foi concluído.',
      locked_at: null,
      lock_token: null,
    })
    .eq('id', job.id)
    .eq('status', 'processing')
    .eq('lock_token', lockToken);
  if (releaseError) console.error('[comm-whatsapp-media] falha ao liberar a reserva do anexo');

  return file;
}
