import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { archiveProviderMedia } from './media.ts';

declare const Deno: { env: { get(key: string): string | undefined } };

export function isTrustedZapiMediaUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const origins = (Deno.env.get('ZAPI_MEDIA_ORIGINS') ?? '').split(',').map((item) => item.trim());
    return url.protocol === 'https:' && !url.username && !url.password && origins.includes(url.origin);
  } catch {
    return false;
  }
}

export async function archiveZapiMedia(
  admin: SupabaseClient,
  id: string,
  media: { url: string; mimeType: string; type: string },
) {
  if (!isTrustedZapiMediaUrl(media.url)) throw new Error('Origem de arquivo da Z-API ainda não autorizada.');
  return archiveProviderMedia(admin, id, media);
}
