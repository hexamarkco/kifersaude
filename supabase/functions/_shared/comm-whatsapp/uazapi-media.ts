import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { archiveCommWhatsAppMedia, getCachedCommWhatsAppMedia } from '../comm-whatsapp.ts';
import { record, safeId, string } from './contracts.ts';
import { createUazapiAdapter, getUazapiCredentials, httpsOrigin } from './uazapi.ts';
import { downloadProviderMedia } from './media.ts';

declare const Deno: { env: { get(key: string): string | undefined } };

export async function downloadUazapiMedia(payload: Record<string, unknown>) {
  const credentials = getUazapiCredentials(Deno.env.get);
  const nativeId = safeId(payload.native_id);
  if (!credentials || credentials.instanceId !== payload.instance_id || !nativeId) {
    throw new Error('A instância de origem do anexo não está configurada.');
  }
  const adapter = createUazapiAdapter(credentials);
  const response = record(await adapter.downloadMedia(nativeId));
  const url = string(response.fileURL);
  const allowed = new Set([credentials.baseUrl, ...(Deno.env.get('UAZAPI_MEDIA_ORIGINS') ?? '').split(',').map((origin) => httpsOrigin(origin.trim()))]);
  let trusted = false;
  try {
    const target = new URL(url);
    trusted = target.protocol === 'https:' && !target.username && !target.password && allowed.has(target.origin);
  } catch {
    // An invalid URL is handled like any unapproved origin.
  }
  if (!trusted) throw new Error('A origem do anexo da Uazapi precisa ser autorizada pelo suporte.');
  return downloadProviderMedia({ url, mimeType: string(response.mimetype), type: string(payload.media_type) });
}

export async function archiveUazapiMedia(admin: SupabaseClient, mediaId: string, payload: Record<string, unknown>) {
  if (await getCachedCommWhatsAppMedia(admin, mediaId)) return;
  const file = await downloadUazapiMedia(payload);
  await archiveCommWhatsAppMedia(admin, { mediaId, ...file });
}
