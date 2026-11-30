import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { archiveCommWhatsAppMedia, readCommWhatsAppMediaBlob } from '../comm-whatsapp.ts';
import { isPlausibleMediaSignature, type MediaFileKind } from '../file-signature.ts';

/** The calling adapter must validate the media origin before handing off the download. */
export async function downloadProviderMedia(media: { url: string; mimeType: string; type: string }) {
  const response = await fetch(media.url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    .catch(() => { throw new Error('O arquivo do provedor está indisponível.'); });
  if (!response.ok) throw new Error('O arquivo do provedor está indisponível.');
  const blob = await readCommWhatsAppMediaBlob(response);
  const declaredMime = media.mimeType.split(';')[0].trim().toLowerCase() || blob.type.split(';')[0].trim().toLowerCase();
  const kind = (media.type === 'sticker' ? 'image' : media.type === 'gif' ?
    (declaredMime.startsWith('video/') ? 'video' : 'image') : media.type) as MediaFileKind;
  const allowedMime = /^(image\/(jpeg|png|gif|webp|bmp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|application\/(pdf|zip|vnd\.[a-z0-9.+-]+)|text\/(plain|csv))$/;
  const mimeType = allowedMime.test(declaredMime) ? declaredMime : 'application/octet-stream';
  const header = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  if (!blob.size || !isPlausibleMediaSignature(kind, header)) {
    throw new Error('O conteúdo do arquivo não corresponde ao formato esperado.');
  }
  return { blob, mimeType };
}

export async function archiveProviderMedia(
  admin: SupabaseClient, id: string, media: Parameters<typeof downloadProviderMedia>[0],
) {
  const file = await downloadProviderMedia(media);
  await archiveCommWhatsAppMedia(admin, { mediaId: id, ...file });
  return file.mimeType;
}

export async function fetchAllowedOutboundAttachment(
  value: string, allowedOrigins: ReadonlySet<string>, request: typeof fetch = fetch,
): Promise<Blob> {
  const invalid = () => new Error('A origem HTTPS do anexo precisa ser autorizada pelo suporte.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !allowedOrigins.has(url.origin)) {
    throw invalid();
  }
  try {
    const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error();
    const file = await readCommWhatsAppMediaBlob(response);
    if (!file.size || /^(text\/html|image\/svg\+xml)(?:;|$)/i.test(file.type)) throw new Error();
    return file;
  } catch {
    throw new Error('O anexo não está disponível no formato ou tamanho aceito.');
  }
}
