// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { handleUazapiCallback } from '../../comm-whatsapp-webhook/uazapi-callback';
import { normalizeWhapiCall } from '../../comm-whatsapp-webhook/call-events';

const database = vi.hoisted(() => ({
  active: { provider: 'uazapi', instanceId: 'instance-1', revision: 1, changedAt: '2026-01-01T00:00:00.000Z' },
  begin: vi.fn(async () => ({ id: 'reservation' })),
  finish: vi.fn(async () => {}),
  ingest: vi.fn(async () => null),
  status: vi.fn(async () => {}),
  upsert: vi.fn(async () => ({ error: null })),
  rpc: vi.fn(async () => ({ error: null })),
  diagnosis: vi.fn<[], Promise<{ data: Record<string, string> | null; error: null }>>(async () => ({ data: null, error: null })),
}));
vi.mock('../comm-whatsapp/transport', () => ({
  readWhatsAppTransport: async () => database.active,
  beginWhatsAppOperation: database.begin,
  finishWhatsAppOperation: database.finish,
}));
vi.mock('../comm-whatsapp/uazapi-ingest', () => ({ ingestUazapiMessage: database.ingest }));
vi.mock('../comm-whatsapp', async (importOriginal) => ({
  ...await importOriginal<typeof import('../comm-whatsapp')>(),
  updateCommWhatsAppMessageStatus: database.status,
  resolveCommWhatsAppCanonicalChatRoute: async (_admin: unknown, { externalChatId }: { externalChatId: string }) => ({
    externalChatId, phoneNumber: externalChatId.split('@')[0],
  }),
}));

const base = 'https://provider.example';
const fixtureInstanceKey = 'instance-fixture';
const fixtureWebhookKey = 'local-test-secret-'.repeat(3);
const channel = { id: 'channel-fixture', slug: 'primary', phone_number: '5511888888888' };
const filter = { eq: () => filter, maybeSingle: database.diagnosis };
const admin = { from: () => ({ upsert: database.upsert, select: () => filter }), rpc: database.rpc } as unknown as Parameters<typeof handleUazapiCallback>[1];
const live = vi.fn(async () => null);
const incoming = { chatid: '5511977777777@s.whatsapp.net', messageid: 'NATIVE-ID', fromMe: false, text: 'Olá', messageType: 'Conversation' };
const fixedNow = new Date('2026-02-01T08:00:00.000Z');

function send(event: Record<string, unknown>, query = fixtureWebhookKey) {
  const url = new URL('https://crm.example/webhook?provider=uazapi&channel=primary');
  url.searchParams.set('secret', query);
  return handleUazapiCallback(new Request(url, {
    method: 'POST', body: JSON.stringify({ BaseUrl: base, owner: channel.phone_number, token: fixtureInstanceKey, ...event }),
  }), admin, channel, live);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(fixedNow);
  database.active.provider = 'uazapi';
  vi.stubGlobal('Deno', { env: { get: (key: string) => ({
    UAZAPI_BASE_URL: base, UAZAPI_INSTANCE_ID: 'instance-1', UAZAPI_INSTANCE_TOKEN: fixtureInstanceKey, UAZAPI_WEBHOOK_SECRET: fixtureWebhookKey,
  })[key] } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('valida URL de recebimento, instância, número e origem antes de persistir', async () => {
  expect((await send({ EventType: 'messages' }, 'incorrect')).status).toBe(401);
  expect((await send({ EventType: 'messages', token: 'other-token' })).status).toBe(400);
  expect((await send({ EventType: 'messages', owner: '5511999999999' })).status).toBe(400);
  expect((await send({ EventType: 'messages', BaseUrl: 'https://another.example' })).status).toBe(400);
  expect(database.ingest).not.toHaveBeenCalled();
  expect(database.upsert).not.toHaveBeenCalled();
});

test('histórico e reentregas entram sem o caminho de atendimento em tempo real', async () => {
  const message = { ...incoming, messageTimestamp: fixedNow.getTime() };
  expect((await send({ EventType: 'history', event: 'messages', messages: [message] })).status).toBe(200);
  expect(database.ingest).toHaveBeenLastCalledWith(admin, channel, 'instance-1', message);
  expect((await send({ EventType: 'messages', resent: true, message })).status).toBe(200);
  expect(database.ingest).toHaveBeenLastCalledWith(admin, channel, 'instance-1', message, undefined);
  expect((await send({ EventType: 'messages', message })).status).toBe(200);
  expect(database.ingest).toHaveBeenLastCalledWith(admin, channel, 'instance-1', message, live);
  database.diagnosis.mockResolvedValueOnce({ data: {
    recovery_status: 'recovering',
    outage_started_at: new Date(fixedNow.getTime() - 2000).toISOString(),
    recovered_connection_at: new Date(fixedNow.getTime() + 1000).toISOString(),
  }, error: null });
  expect((await send({ EventType: 'messages', message })).status).toBe(200);
  expect(database.ingest).toHaveBeenLastCalledWith(admin, channel, 'instance-1', message, undefined);
  expect(database.finish).toHaveBeenCalledTimes(4);
});

test('provedor anterior só atualiza recibos e não encaminha novas conversas para o processamento', async () => {
  database.active.provider = 'zapi';
  const message = { ...incoming, messageTimestamp: fixedNow.getTime() };
  expect((await send({ EventType: 'messages', message })).status).toBe(200);
  expect(database.ingest).not.toHaveBeenCalled();
  const event = { MessageIDs: ['NATIVE-ID'], IsFromMe: true, Timestamp: fixedNow.getTime() / 1000 };
  expect((await send({ EventType: 'messages_update', state: 'Read', event })).status).toBe(200);
  expect(database.status).toHaveBeenCalledWith(admin, {
    channelId: channel.id, externalMessageId: 'uazapi:instance-1:NATIVE-ID',
    deliveryStatus: 'read', statusUpdatedAt: fixedNow.toISOString(),
  });
  expect(database.begin).not.toHaveBeenCalled();
});

test('encaminha oferta recebida e registro final para o mesmo evento, sem processar mensagens', async () => {
  const callID = 'test-call-123';
  const contact = '5511977777777@s.whatsapp.net';
  const startedAt = fixedNow.toISOString();
  const offer = {
    EventType: 'call', type: 'Call', fromMe: false, sender_pn: contact,
    event: { CallID: callID, Timestamp: startedAt, CallCreator: contact, Data: { Tag: 'offer' } },
  };
  expect((await send(offer)).status).toBe(200);
  expect(database.rpc).toHaveBeenLastCalledWith('comm_whatsapp_record_call', expect.objectContaining({
    p_external_id: 'call:uazapi:instance-1:' + callID,
    p_channel_id: channel.id, p_chat_jid: contact, p_call_direction: 'inbound', p_state: 'ringing',
  }));
  expect((await send({
    EventType: 'call', type: 'CallLog', fromMe: false,
    event: { callID, isIncoming: true, startTime: fixedNow.getTime() / 1000, callResult: 0, duration: 73 },
  })).status).toBe(200);
  expect(database.rpc).toHaveBeenLastCalledWith('comm_whatsapp_record_call', expect.objectContaining({
    p_external_id: 'call:uazapi:instance-1:' + callID,
    p_chat_jid: null, p_state: 'answered', p_duration_seconds: 73, p_started_at: startedAt,
  }));
  expect(database.ingest).not.toHaveBeenCalled();
  expect(live).not.toHaveBeenCalled();
  expect(database.finish).toHaveBeenCalledTimes(2);
});

test('identifica ligações feitas e recebidas da Whapi pela conta conectada e pela conversa', () => {
  const own = channel.phone_number + '@s.whatsapp.net';
  const contact = '5511977777777@s.whatsapp.net';
  const event = { id: 'whapi-call-123', chat_id: contact, timestamp: fixedNow.getTime(), status: 'ringing', video_call: true };
  const normalize = (extra: Record<string, unknown>) =>
    normalizeWhapiCall({ ...event, ...extra }, 'whapi-test', channel.phone_number);

  expect(normalize({ from: own })).toMatchObject({
    id: 'call:whapi:whapi-test:whapi-call-123', chatJid: contact, direction: 'outbound', state: 'ringing', video: true,
  });
  expect(normalize({ chat_id: own, from: contact, status: 'answered' })).toMatchObject({
    chatJid: contact, direction: 'inbound', state: 'answered', duration: null,
  });
  expect(normalize({ from: contact, offline_call: true })).toMatchObject({ state: 'ended' });
  expect(normalize({ chat_id: '12345@g.us', from: contact, group_call: true })).toBeNull();
});
