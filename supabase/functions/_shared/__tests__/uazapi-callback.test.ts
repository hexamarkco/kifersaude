// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { handleUazapiCallback } from '../../comm-whatsapp-webhook/uazapi-callback';

const database = vi.hoisted(() => ({
  active: { provider: 'uazapi', instanceId: 'instance-1', revision: 1, changedAt: '2026-01-01T00:00:00.000Z' },
  begin: vi.fn(async () => ({ id: 'reservation' })),
  finish: vi.fn(async () => {}),
  ingest: vi.fn(async () => null),
  status: vi.fn(async () => {}),
  upsert: vi.fn(async () => ({ error: null })),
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
}));

const base = 'https://provider.example';
const fixtureInstanceKey = 'instance-fixture';
const fixtureWebhookKey = 'local-test-secret-'.repeat(3);
const channel = { id: 'channel-fixture', slug: 'primary', phone_number: '5511888888888' };
const filter = { eq: () => filter, maybeSingle: database.diagnosis };
const admin = { from: () => ({ upsert: database.upsert, select: () => filter }) } as unknown as Parameters<typeof handleUazapiCallback>[1];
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
