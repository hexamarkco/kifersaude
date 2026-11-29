// Keep the existing item contract for the Inbox while migrating the retired Tenor provider.
export type TenorMediaMode = 'gif' | 'sticker';

export type TenorMediaItem = {
  id: string;
  title: string;
  previewUrl: string;
  sendUrl: string;
  mimeType: string;
  sendKind: 'image' | 'video';
  provider?: 'giphy';
};

type Rendition = { url?: unknown; mp4?: unknown; webp?: unknown };
type GiphyResult = { id?: unknown; title?: unknown; images?: Record<string, Rendition> };
const mediaUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^(?:media\d*|i)\.giphy\.com$/.test(url.hostname) ? value : null;
  } catch { return null; }
};
const firstUrl = (...values: unknown[]) => values.map(mediaUrl).find((value): value is string => value !== null) ?? null;

export function mapGiphyItem(raw: GiphyResult, mode: TenorMediaMode): TenorMediaItem | null {
  const images = raw?.images;
  if (!images || typeof raw.id !== 'string') return null;
  const previewUrl = firstUrl(images.fixed_width?.url, images.fixed_height?.url, images.original?.url);
  const webp = firstUrl(images.fixed_height?.webp, images.original?.webp);
  const mp4 = firstUrl(images.fixed_height?.mp4, images.original?.mp4);
  const sendUrl = mode === 'gif' ? mp4 : webp ?? firstUrl(images.original?.url);
  if (!previewUrl || !sendUrl) return null;
  return {
    id: raw.id, title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : mode === 'gif' ? 'GIF' : 'Figurinha',
    previewUrl, sendUrl, sendKind: mode === 'gif' ? 'video' : 'image',
    mimeType: mode === 'gif' ? 'video/mp4' : webp ? 'image/webp' : 'image/gif',
    provider: 'giphy',
  };
}

export const tenorMediaRepository = {
  async search(query: string, mode: TenorMediaMode, signal?: AbortSignal): Promise<TenorMediaItem[]> {
    // GIPHY documents direct client requests with an application API key.
    const key = import.meta.env.VITE_GIPHY_API_KEY?.trim();
    if (!key) throw new Error('A biblioteca de GIFs e figurinhas ainda precisa ser configurada.');
    const term = query.trim();
    const url = new URL(`https://api.giphy.com/v1/${mode === 'gif' ? 'gifs' : 'stickers'}/${term ? 'search' : 'trending'}`);
    url.search = new URLSearchParams({ api_key: key, limit: '24', rating: 'g', lang: 'pt', ...(term ? { q: term } : {}) }).toString();
    const deadline = AbortSignal.timeout(15000);
    const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (response.status === 429) throw new Error('Limite de buscas atingido. Tente novamente mais tarde.');
    if (response.status === 401 || response.status === 403) throw new Error('A biblioteca precisa de uma chave de acesso válida.');
    if (!response.ok) throw new Error('Não foi possível carregar a biblioteca agora.');
    const payload = await response.json() as { data?: unknown };
    if (!Array.isArray(payload.data)) throw new Error('A biblioteca retornou uma resposta inválida.');
    return payload.data.map((item: GiphyResult) => mapGiphyItem(item, mode)).filter((item): item is TenorMediaItem => item !== null);
  },
};

export async function downloadDrawerMedia(item: Pick<TenorMediaItem, 'sendUrl' | 'mimeType'>): Promise<File> {
  if (!mediaUrl(item.sendUrl)) throw new Error('Origem da mídia não permitida.');
  const response = await fetch(item.sendUrl, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('Não foi possível baixar a mídia selecionada.');
  const max = 32 * 1024 * 1024;
  const type = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
  if (type !== item.mimeType || !['video/mp4', 'image/webp', 'image/gif'].includes(type ?? '')) throw new Error('Formato de mídia não suportado.');
  if (Number(response.headers.get('content-length')) > max) throw new Error('Mídia acima do limite de 32 MB.');
  const blob = await response.blob();
  if (!blob.size || blob.size > max) throw new Error('Mídia vazia ou acima do limite de 32 MB.');
  const extension = item.mimeType === 'video/mp4' ? 'mp4' : item.mimeType === 'image/webp' ? 'webp' : 'gif';
  return new File([blob], `giphy.${extension}`, { type: item.mimeType });
}
