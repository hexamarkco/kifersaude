// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest';
import { ingestUazapiMessage } from '../comm-whatsapp/uazapi-ingest';

const database = vi.hoisted(() => ({
  mutate: vi.fn(),
  persist: vi.fn(async () => ({ chatId: 'chat', inserted: true })),
  route: vi.fn(async () => ({ identityConflict: false, phoneNumber: '5511977777777' })),
}));

vi.mock('../comm-whatsapp', async (importOriginal) => ({
  ...await importOriginal<typeof import('../comm-whatsapp')>(),
  applyCommWhatsAppMessageMutation: database.mutate,
  persistCommWhatsAppMessage: database.persist,
  resolveCommWhatsAppCanonicalChatRoute: database.route,
}));

const admin = {} as Parameters<typeof ingestUazapiMessage>[0];
const channel = { id: 'channel', phone_number: '5511888888888' };
const persistLive = vi.fn(async () => ({ id: 'chat' }));
const instanceId = 'instance-1';
const message = {
  id: '5511888888888:EDIT-ID', messageid: 'EDIT-ID', chatid: '5511977777777@s.whatsapp.net',
  fromMe: true, messageType: 'Conversation', messageTimestamp: Date.parse('2026-12-02T17:35:20Z'),
  text: 'Qual é o prazo de retorno?',
};

beforeEach(() => vi.clearAllMocks());

test.each([
  ['ao vivo', persistLive, 'ORIGINAL-ID'],
  ['na importação', undefined, '5511888888888:ORIGINAL-ID'],
] as const)('aplica a edição à bolha original %s, mesmo com ID próprio no evento', async (_, persist, edited) => {
  const event = { ...message, edited };
  expect(await ingestUazapiMessage(admin, channel, instanceId, event, persist)).toBeNull();
  expect(database.mutate).toHaveBeenCalledTimes(1);
  expect(database.mutate).toHaveBeenCalledWith(admin, {
    channelId: channel.id,
    targetExternalMessageId: 'uazapi:instance-1:ORIGINAL-ID',
    mutationType: 'edit',
    eventExternalMessageId: 'uazapi:instance-1:EDIT-ID',
    occurredAt: '2026-12-02T17:35:20.000Z',
    payload: { edited_text: message.text, action_type: 'edit' },
    dedupeKey: 'uazapi:instance-1:EDIT-ID',
  });
  expect(persistLive).not.toHaveBeenCalled();
  expect(database.persist).not.toHaveBeenCalled();
});

test('continua registrando uma mensagem normal que cita outra mensagem', async () => {
  const result = await ingestUazapiMessage(admin, channel, instanceId, {
    ...message, edited: '', quoted: 'ORIGINAL-ID',
  }, persistLive);
  expect(result?.id).toBe('chat');
  expect(database.mutate).not.toHaveBeenCalled();
  expect(persistLive).toHaveBeenCalledWith(expect.objectContaining({
    id: 'uazapi:instance-1:EDIT-ID', context: { quoted_id: 'uazapi:instance-1:ORIGINAL-ID' },
  }));
});

test('ignora edição que referencia um identificador de outra conta', async () => {
  expect(await ingestUazapiMessage(admin, channel, instanceId, {
    ...message, edited: '5511999999999:ORIGINAL-ID',
  }, persistLive)).toBeNull();
  expect(database.mutate).not.toHaveBeenCalled();
  expect(persistLive).not.toHaveBeenCalled();
});
