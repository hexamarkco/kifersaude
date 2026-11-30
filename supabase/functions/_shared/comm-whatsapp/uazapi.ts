import {
  blobDataUrl, phoneDigits, ProviderRequestError, record, safeId, string,
  type WhatsAppAcceptance, type WhatsAppConnection, type WhatsAppSend,
} from './contracts.ts';

export type UazapiCredentials = { baseUrl: string; instanceId: string; token: string };
export const uazapiWebhookEvents = ['connection', 'messages', 'messages_update', 'history', 'presence'] as const;

export function httpsOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        url.port || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname) ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname) || /^[\d.]+$/.test(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function getUazapiCredentials(get: (key: string) => string | undefined): UazapiCredentials | null {
  const baseUrl = httpsOrigin(string(get('UAZAPI_BASE_URL')));
  const instanceId = safeId(get('UAZAPI_INSTANCE_ID'));
  const token = string(get('UAZAPI_INSTANCE_TOKEN'));
  return baseUrl && instanceId && token ? { baseUrl, instanceId, token } : null;
}

export const uazapiExternalId = (instanceId: string, nativeId: unknown) =>
  safeId(instanceId) && safeId(nativeId) ? 'uazapi:' + instanceId + ':' + safeId(nativeId) : '';
export const uazapiNativeId = (instanceId: string, id: string) => {
  const prefix = 'uazapi:' + instanceId + ':';
  return id.startsWith(prefix) ? safeId(id.slice(prefix.length)) : '';
};

export function uazapiDestination(chatId: string, verifiedPhone?: string | null): string {
  if (/^\d+(?:-\d+)?@g\.us$/.test(chatId)) return chatId;
  if (/^\d+@lid$/.test(chatId)) return phoneDigits(verifiedPhone);
  const direct = phoneDigits(chatId.replace(/@s\.whatsapp\.net$/, ''));
  return direct && (!verifiedPhone || direct === verifiedPhone) ? direct : '';
}

export function uazapiStatus(value: unknown): string {
  const status = string(value).toLowerCase();
  return ['queued', 'sent', 'delivered', 'read', 'played', 'failed'].includes(status) ? status : '';
}

type JsonBody = Record<string, string | number | boolean | string[]>;
const error = (status: number, uncertain = false) => new ProviderRequestError(
  uncertain ? 'O envio pela Uazapi ficou sem confirmação. Confira a conversa antes de tentar novamente.'
    : 'A Uazapi recusou a operação (HTTP ' + status + ').', status, uncertain,
);

export function createUazapiAdapter(credentials: UazapiCredentials, fetcher: typeof fetch = fetch) {
  async function request(path: string, body?: JsonBody, options: {
    timeoutMs?: number; dispatch?: boolean;
  } = {}): Promise<unknown> {
    const signal = AbortSignal.timeout(options.timeoutMs ?? 15_000);
    try {
      const response = await fetcher(credentials.baseUrl + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { token: credentials.token, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal,
      });
      if (!response.ok) throw error(response.status, options.dispatch && (
        response.status >= 500 || response.status === 408 || response.status === 429
      ));
      if (response.status === 204) return null;
      const payload: unknown = await response.json();
      if (record(payload).error) throw error(502, options.dispatch);
      return payload;
    } catch (failure) {
      if (failure instanceof ProviderRequestError) throw failure;
      throw error(signal.aborted ? 504 : 502, options.dispatch);
    }
  }

  async function getConnection(): Promise<WhatsAppConnection> {
    const result = record(await request('/instance/status'));
    const instance = record(result.instance);
    if (instance.id !== credentials.instanceId) throw error(409);
    const status = record(result.status);
    const connected = status.connected === true && status.loggedIn === true;
    return { connected, phone: connected ? phoneDigits(instance.owner) || null : null };
  }

  async function send(input: WhatsAppSend, timeoutMs?: number): Promise<WhatsAppAcceptance> {
    const body: JsonBody = { number: input.phone, async: false };
    if (input.quote) body.replyid = input.quote;
    if (input.trackingId) {
      body.track_source = 'kifer-crm';
      body.track_id = input.trackingId;
    }
    let endpoint = '/send/text';
    if (input.kind === 'text') {
      body.text = input.text;
    } else {
      if (input.kind === 'gif') throw error(422);
      endpoint = '/send/media';
      body.type = input.kind === 'voice' ? 'ptt' : input.kind;
      if (input.media instanceof Blob) {
        if (input.media.size > 32 * 1024 * 1024) throw error(413);
        body.file = await blobDataUrl(input.media);
      } else {
        // Never ask the provider to fetch an arbitrary URL supplied by a caller.
        if (!/^data:[\w.+/-]+(?:;name=[^;]*)?;base64,[a-z0-9+/=\s]+$/i.test(input.media) ||
            input.media.length > 45_000_000) throw error(422);
        body.file = input.media.replace(/;name=[^;]*;base64,/, ';base64,');
      }
      if (input.caption && ['image', 'video', 'document'].includes(input.kind)) body.text = input.caption;
      if (input.kind === 'document' && input.fileName) body.docName = input.fileName;
    }
    const result = record(await request(endpoint, body, { dispatch: true, timeoutMs }));
    const messageId = uazapiExternalId(credentials.instanceId, result.messageid);
    if (!messageId) throw error(502, true);
    return { messageId, queueId: null, status: uazapiStatus(result.status) || 'queued' };
  }

  async function findMessages(offset: number, limit: number, chatId?: string) {
    const data = record(await request('/message/find', { offset, limit, ...(chatId ? { chatid: chatId } : {}) }));
    const page = record(data.pagination);
    if (!Array.isArray(data.messages) || typeof page.hasMore !== 'boolean') throw error(502);
    const next = page.nextOffset;
    if (page.hasMore && (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= offset)) throw error(502);
    return { messages: data.messages as unknown[], nextOffset: page.hasMore ? Number(next) : null };
  }

  async function lookupDeliveryStatus(externalMessageId: string, channelPhone: string | null) {
    const nativeId = uazapiNativeId(credentials.instanceId, externalMessageId);
    const owner = phoneDigits(channelPhone);
    if (!nativeId || !/^[1-9]\d{7,14}$/.test(owner)) return null;

    const id = owner + ':' + nativeId;
    try {
      const data = record(await request('/message/find', { id, limit: 1 }, { timeoutMs: 5_000 }));
      if (!Array.isArray(data.messages)) throw error(502);
      const matches = data.messages.map(record).filter((message) =>
        message.id === id && message.messageid === nativeId && message.fromMe === true
      );
      if (matches.length !== 1) return null;
      return uazapiStatus(matches[0].status) || null;
    } catch (failure) {
      if (failure instanceof ProviderRequestError && failure.status === 404) return null;
      throw failure;
    }
  }

  async function listSavedContacts() {
    const contacts = new Map<string, Record<string, unknown>>();
    let offset = 0;
    for (let page = 0; page < 25; page++) {
      const data = record(await request('/contacts/list', { offset, limit: 100, contactScope: 'address_book' }));
      if (!Array.isArray(data.contacts)) throw error(502);
      for (const entry of data.contacts) {
        const contact = record(entry);
        const phone = /^([1-9]\d{7,14})@s\.whatsapp\.net$/.exec(string(contact.jid))?.[1];
        const name = string(contact.contact_name);
        if (phone && name) contacts.set(phone, {
          id: 'uazapi-contact:' + credentials.instanceId + ':' + phone,
          phone, name, short_name: contact.contact_FirstName, phonebook: true,
        });
      }
      const pagination = record(data.pagination);
      if (pagination.hasMore === false) return [...contacts.values()];
      if (pagination.hasMore !== true || typeof pagination.nextOffset !== 'number' ||
          !Number.isSafeInteger(pagination.nextOffset) || pagination.nextOffset <= offset) throw error(502);
      offset = pagination.nextOffset;
    }
    throw error(503);
  }

  async function saveContact(phone: string, name: string) {
    const result = record(await request('/contact/add', { number: phone, name }));
    if (result.success !== true) throw error(502);
  }

  async function checkContact(phone: string) {
    const result = await request('/chat/check', { numbers: [phone] });
    const contact = Array.isArray(result) ? record(result[0]) : {};
    if (contact.query !== phone || contact.error) return 'unknown';
    if (contact.isInWhatsapp === false) return 'invalid';
    return contact.isInWhatsapp === true && contact.jid === phone + '@s.whatsapp.net' ? 'valid' : 'unknown';
  }

  return {
    getConnection, send, findMessages, lookupDeliveryStatus, listSavedContacts, saveContact, checkContact,
    findChats: (offset: number, limit: number) => request('/chat/find', { offset, limit, compact: true }),
    readGroup: (groupId: string) => request('/group/info', { groupjid: groupId }),
    downloadMedia: (id: string) => request('/message/download', { id, return_base64: false, generate_mp3: false }),
    readWebhooks: () => request('/webhook'),
    connect: (phone?: string) => request('/instance/connect', phone ? { phone } : {}),
    disconnect: () => request('/instance/disconnect', {}),
    mutateMessage: (action: 'edit' | 'delete' | 'react', id: string, text?: string) =>
      request('/message/' + action, { id, ...(text !== undefined ? { text } : {}) }, { dispatch: true }),
  };
}
