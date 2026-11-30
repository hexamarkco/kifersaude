// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { createUazapiAdapter, getUazapiCredentials, uazapiDestination } from '../comm-whatsapp/uazapi';
import { normalizeUazapiMessage, normalizeUazapiReceipts } from '../comm-whatsapp/uazapi-events';
import { createZapiAdapter } from '../comm-whatsapp/zapi';
import { messageProvider, providerMediaId } from '../comm-whatsapp/contracts';
import { fetchAllowedOutboundAttachment } from '../comm-whatsapp/media';

const credentials = { baseUrl: 'https://api.vendor.example', instanceId: 'instance-1', token: 'fixture-token' };
const phone = '5511888888888';
const fromMe = false;
const timestamp = 1_790_000_000_000;
const inbound = {
  chatid: phone + '@s.whatsapp.net', messageid: 'NATIVE-11', messageTimestamp: timestamp,
  sender: phone + '@s.whatsapp.net', senderName: 'Contato', fromMe, isGroup: false,
  messageType: 'ExtendedTextMessage', text: 'Olá',
};

describe('contrato de transporte WhatsApp', () => {
  test('mantém os namespaces históricos da Whapi e da Z-API', async () => {
    expect(messageProvider('XqYvzWa-XrsPz12')).toBe('whapi');
    expect(messageProvider('zapi:instance-1:NATIVE-11')).toBe('zapi');
    expect(messageProvider('uazapi:instance-1:NATIVE-11')).toBe('uazapi');
    const mediaIds = await Promise.all(['zapi', 'uazapi'].map((provider) => providerMediaId(provider + ':instance-1:NATIVE-11')));
    expect(mediaIds[0]).toMatch(/^zapi-media-[a-f0-9]{64}$/);
    expect(mediaIds[1]).toMatch(/^uazapi-media-[a-f0-9]{64}$/);
    expect(mediaIds[0]).not.toBe(mediaIds[1]);
  });

  test('preserva token, destino e IDs distintos da Z-API', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ messageId: 'NATIVE-11', zaapId: 'QUEUE-1' }));
    const adapter = createZapiAdapter({ instanceId: 'instance-1', instanceToken: 'fixture', clientToken: 'account-fixture' }, fetcher);
    await expect(adapter.send({ phone, kind: 'text', text: 'Olá' })).resolves.toEqual({
      messageId: 'zapi:instance-1:NATIVE-11', queueId: 'QUEUE-1',
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.z-api.io/instances/instance-1/token/fixture/send-text',
      expect.objectContaining({ headers: expect.objectContaining({ 'Client-Token': 'account-fixture' }), redirect: 'error' }),
    );
  });

  test('usa token de instância e envio síncrono, preservando resposta citada e rastreio', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ messageid: 'NATIVE-11', id: 'opaque-id', status: 'Sent' }));
    const adapter = createUazapiAdapter(credentials, fetcher);
    await expect(adapter.send({ phone, kind: 'text', text: '  Olá  ', quote: 'QUOTE-1', trackingId: 'attempt-1' })).resolves.toEqual({
      messageId: 'uazapi:instance-1:NATIVE-11', queueId: null, status: 'sent',
    });
    expect(fetcher).toHaveBeenCalledWith(credentials.baseUrl + '/send/text', expect.objectContaining({
      headers: expect.objectContaining({ token: credentials.token }),
      redirect: 'error',
      body: JSON.stringify({ number: phone, async: false, replyid: 'QUOTE-1', track_source: 'kifer-crm', track_id: 'attempt-1', text: '  Olá  ' }),
    }));
  });

  test.each([
    ['image', 'image', 'image/jpeg'], ['video', 'video', 'video/mp4'],
    ['document', 'document', 'application/pdf'], ['voice', 'ptt', 'audio/ogg'],
    ['audio', 'audio', 'audio/mpeg'], ['sticker', 'sticker', 'image/webp'],
  ] as const)('envia %s com tipo de mídia documentado', async (kind, type, mime) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ messageid: 'NATIVE-11' }));
    const adapter = createUazapiAdapter(credentials, fetcher);
    await adapter.send({ phone, kind, media: new Blob(['abc'], { type: mime }), caption: 'Legenda', fileName: 'arquivo.pdf' });
    const request = fetcher.mock.calls[0]?.[1];
    expect(fetcher.mock.calls[0]?.[0]).toBe(credentials.baseUrl + '/send/media');
    expect(JSON.parse(String(request?.body))).toEqual({
      number: phone, async: false, type, file: 'data:' + mime + ';base64,YWJj',
      ...(['image', 'video', 'document'].includes(kind) ? { text: 'Legenda' } : {}),
      ...(kind === 'document' ? { docName: 'arquivo.pdf' } : {}),
    });
  });

  test('rejeita URLs externas, origem de instância insegura e GIF sem contrato', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const adapter = createUazapiAdapter(credentials, fetcher);
    await expect(adapter.send({ phone, kind: 'image', media: 'https://example.net/remote.jpg' })).rejects.toMatchObject({ status: 422, uncertain: false });
    await expect(adapter.send({ phone, kind: 'gif', media: new Blob(['abc']) })).rejects.toMatchObject({ status: 422, uncertain: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect(getUazapiCredentials((key) => ({
      UAZAPI_BASE_URL: 'https://127.0.0.1', UAZAPI_INSTANCE_ID: credentials.instanceId, UAZAPI_INSTANCE_TOKEN: credentials.token,
    })[key])).toBeNull();
  });

  test('baixa anexos legados somente de origens autorizadas e sem seguir redirecionamentos', async () => {
    const allowed = new Set(['https://attachments.example']);
    const fetcher = vi.fn<typeof fetch>(async () => new Response('PDF', { headers: { 'Content-Type': 'application/pdf' } }));
    await expect(fetchAllowedOutboundAttachment('https://attachments.example.other/doc.pdf', allowed, fetcher)).rejects.toThrow(/origem/);
    await expect(fetchAllowedOutboundAttachment('https://account@attachments.example/doc.pdf', allowed, fetcher)).rejects.toThrow(/origem/);
    expect(fetcher).not.toHaveBeenCalled();
    await expect(fetchAllowedOutboundAttachment('https://attachments.example/doc.pdf', allowed, fetcher)).resolves.toMatchObject({ type: 'application/pdf', size: 3 });
    expect(fetcher).toHaveBeenCalledWith(new URL('https://attachments.example/doc.pdf'), expect.objectContaining({ redirect: 'error' }));
  });

  test('confirma conexão, login, instância e número; transporta falhas ambíguas sem vazar o erro remoto', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ instance: { id: credentials.instanceId, owner: phone }, status: { connected: true, loggedIn: true } }))
      .mockResolvedValueOnce(Response.json({ instance: { id: 'other', owner: phone }, status: { connected: true, loggedIn: true } }))
      .mockRejectedValueOnce(new Error('URL com dados sensíveis'))
      .mockResolvedValueOnce(Response.json({ id: 'opaque-id' }));
    const adapter = createUazapiAdapter(credentials, fetcher);
    await expect(adapter.getConnection()).resolves.toEqual({ connected: true, phone });
    await expect(adapter.getConnection()).rejects.toMatchObject({ status: 409, uncertain: false });
    await expect(adapter.send({ phone, kind: 'text', text: 'Olá' })).rejects.toMatchObject({ status: 502, uncertain: true });
    await expect(adapter.send({ phone, kind: 'text', text: 'Olá' })).rejects.toMatchObject({ status: 502, uncertain: true });
  });

  test('confere status da mensagem própria pelo ID exato e pela instância', async () => {
    const nativeId = 'NATIVE-11';
    const id = phone + ':' + nativeId;
    const message = { id, messageid: nativeId, fromMe: true, status: 'Delivered' };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ messages: [message] }))
      .mockResolvedValueOnce(Response.json({ messages: [{ ...message, messageid: 'different' }] }))
      .mockResolvedValueOnce(Response.json({ messages: [{ ...message, fromMe: false }] }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const adapter = createUazapiAdapter(credentials, fetcher);
    const externalId = 'uazapi:' + credentials.instanceId + ':' + nativeId;
    await expect(adapter.lookupDeliveryStatus('uazapi:other:' + nativeId, phone)).resolves.toBeNull();
    await expect(adapter.lookupDeliveryStatus(externalId, null)).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(adapter.lookupDeliveryStatus(externalId, phone)).resolves.toBe('delivered');
    expect(fetcher).toHaveBeenCalledWith(credentials.baseUrl + '/message/find', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ id, limit: 1 }),
      redirect: 'error',
    }));
    await expect(adapter.lookupDeliveryStatus(externalId, phone)).resolves.toBeNull();
    await expect(adapter.lookupDeliveryStatus(externalId, phone)).resolves.toBeNull();
    await expect(adapter.lookupDeliveryStatus(externalId, phone)).resolves.toBeNull();
    await expect(adapter.lookupDeliveryStatus(externalId, phone)).rejects.toMatchObject({ status: 429, uncertain: false });
  });

  test('pagina o histórico disponível e rejeita cursor sem avanço', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ messages: [inbound], pagination: { hasMore: true, nextOffset: 1 } }))
      .mockResolvedValueOnce(Response.json({ messages: [], pagination: { hasMore: true, nextOffset: 1 } }))
      .mockResolvedValueOnce(Response.json({ messages: [], pagination: { hasMore: false } }));
    const adapter = createUazapiAdapter(credentials, fetcher);
    await expect(adapter.findMessages(0, 1, inbound.chatid)).resolves.toEqual({ messages: [inbound], nextOffset: 1 });
    await expect(adapter.findMessages(1, 1, inbound.chatid)).rejects.toMatchObject({ status: 502 });
    await expect(adapter.findMessages(1, 1, inbound.chatid)).resolves.toEqual({ messages: [], nextOffset: null });
  });

  test('conserva a identidade com evidência explícita e isola LIDs sem resolução', () => {
    const lid = '5511777777777@lid';
    expect(uazapiDestination(lid)).toBe('');
    expect(normalizeUazapiMessage({ ...inbound, chatid: lid, sender_pn: inbound.chatid }, credentials.instanceId))
      .toMatchObject({ kind: 'identity', lid });
    expect(normalizeUazapiMessage({ ...inbound, chatid: lid, sender_lid: lid, sender_pn: inbound.chatid }, credentials.instanceId))
      .toMatchObject({ kind: 'message', id: 'uazapi:instance-1:NATIVE-11', chatId: inbound.chatid, fromMe: false, payload: { type: 'text' } });
    expect(normalizeUazapiMessage({ ...inbound, chatid: lid, sender_lid: lid, sender_pn: inbound.chatid, fromMe: true }, credentials.instanceId))
      .toMatchObject({ kind: 'identity', lid });
  });

  test('normaliza mensagens próprias e recibos de grupo no formato documentado', () => {
    const instance = credentials.instanceId;
    expect(normalizeUazapiMessage({ ...inbound, fromMe: true, messageType: 'AudioMessage', content: { PTT: true }, status: 'Played' }, instance))
      .toMatchObject({ fromMe: true, media: true, payload: { type: 'voice', status: 'played' } });
    expect(normalizeUazapiReceipts({
      type: 'GroupReceipts', event: { IsGroup: true, IsFromMe: false, MessageIDs: ['NATIVE-11'],
        Receipts: [{ state: 'Read', timestamp: timestamp / 1000 }, { state: 'Delivered', timestamp: timestamp / 1000 - 1 }] },
    }, instance)).toEqual([
      { id: 'uazapi:instance-1:NATIVE-11', status: 'read', at: new Date(timestamp).toISOString() },
      { id: 'uazapi:instance-1:NATIVE-11', status: 'delivered', at: new Date(timestamp - 1000).toISOString() },
    ]);
  });
});
