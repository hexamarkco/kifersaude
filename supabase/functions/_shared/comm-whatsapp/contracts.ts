export const whatsappProviders = ['whapi', 'zapi', 'uazapi'] as const;
export type WhatsAppProvider = typeof whatsappProviders[number];
export const isWhatsAppProvider = (value: unknown): value is WhatsAppProvider =>
  whatsappProviders.some((provider) => provider === value);

export const whatsappCapabilities = {
  whapi: { remoteHistory: true, recoveryAfterReconnect: false, editText: true, star: true, forward: true, pairingInCrm: false, outboundGif: false },
  zapi: { remoteHistory: false, recoveryAfterReconnect: false, editText: false, star: false, forward: true, pairingInCrm: false, outboundGif: true },
  uazapi: { remoteHistory: true, recoveryAfterReconnect: true, editText: true, star: false, forward: false, pairingInCrm: true, outboundGif: false },
} as const satisfies Record<WhatsAppProvider, Record<string, boolean>>;

export type WhatsAppConnection = { connected: boolean; phone: string | null };
export type MediaKind = 'image' | 'video' | 'audio' | 'voice' | 'document' | 'sticker' | 'gif';
export type WhatsAppSend = { phone: string; quote?: string; trackingId?: string } & (
  | { kind: 'text'; text: string }
  | { kind: MediaKind; media: string | Blob; caption?: string; fileName?: string }
);
export type WhatsAppAcceptance = { messageId: string; queueId: string | null; status?: string };

export class ProviderRequestError extends Error {
  constructor(message: string, readonly status: number, readonly uncertain: boolean) {
    super(message);
  }
}

export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
export const phoneDigits = (value: unknown) => /^[1-9]\d{7,14}$/.test(string(value)) ? string(value) : '';
export const safeId = (value: unknown) => /^[\w.-]{1,128}$/.test(string(value)) ? string(value) : '';

export function messageProvider(id: string): WhatsAppProvider {
  return whatsappProviders.find((provider) => provider !== 'whapi' && id.startsWith(provider + ':')) ?? 'whapi';
}

export const isProviderMediaId = (id: string) => /^(zapi|uazapi)-media-[a-f0-9]{64}$/.test(id);

export async function providerMediaId(externalId: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(externalId));
  return `${messageProvider(externalId)}-media-` + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function blobDataUrl(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 16_384)));
  }
  return `data:${file.type.split(';')[0] || 'application/octet-stream'};base64,${btoa(chunks.join(''))}`;
}
