import { record, string, type WhatsAppConnection } from '../_shared/comm-whatsapp/contracts.ts';
import { createUazapiAdapter, getUazapiCredentials, uazapiWebhookEvents } from '../_shared/comm-whatsapp/uazapi.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { fetchWhapiWithTimeout, getHealthStatusText, getWhapiToken, WHAPI_BASE_URL } from '../_shared/comm-whatsapp.ts';
import {
  getZapiCredentials, readWhatsAppTransport, WhatsAppTransportError, type WhatsAppProvider,
} from '../_shared/comm-whatsapp/transport.ts';
import { createZapiAdapter, zapiPhone, zapiRecord, zapiString } from '../_shared/comm-whatsapp/zapi.ts';

declare const Deno: { env: { get(key: string): string | undefined } };

function uazapiAdminAdapter() {
  const credentials = getUazapiCredentials(Deno.env.get);
  if (!credentials) throw new WhatsAppTransportError('Configure as credenciais da Uazapi.', false, 422);
  return createUazapiAdapter(credentials);
}

export async function manageUazapiConnection(action: 'connectUazapi' | 'disconnectUazapi', phone?: string) {
  const adapter = uazapiAdminAdapter();
  if (phone !== undefined && !/^[1-9]\d{9,14}$/.test(phone)) {
    throw new WhatsAppTransportError('Informe o número do canal com DDI e DDD.', false, 422);
  }
  const result = record(await (action === 'connectUazapi'
    ? adapter.connect(phone)
    : adapter.disconnect()));
  const instance = record(result.instance);
  const qr = string(instance.qrcode);
  const pairCode = string(instance.paircode);
  return {
    qr: /^data:image\/png;base64,[a-z0-9+/=]+$/i.test(qr) && qr.length <= 200_000 ? qr : null,
    pairCode: /^[a-z0-9-]{4,20}$/i.test(pairCode) ? pairCode : null,
  };
}

export async function verifyUazapiWebhook(expectedUrl: URL) {
  const adapter = uazapiAdminAdapter();
  const response = await adapter.readWebhooks();
  const hooks = Array.isArray(response) ? response : [];
  return hooks.some((item) => {
    const hook = record(item);
    try {
      const actual = new URL(string(hook.url));
      const events = Array.isArray(hook.events) ? hook.events : [];
      return actual.origin === expectedUrl.origin && actual.pathname === expectedUrl.pathname &&
        !actual.username && !actual.password && !actual.hash &&
        [...expectedUrl.searchParams].every(([key, value]) => actual.searchParams.getAll(key).length === 1 && actual.searchParams.get(key) === value) && hook.enabled === true &&
        hook.addUrlEvents !== true && hook.addUrlTypesMessages !== true &&
        (!Array.isArray(hook.excludeMessages) || hook.excludeMessages.length === 0) &&
        (!events.length || uazapiWebhookEvents.every((event) => events.includes(event)) || events.includes('All'));
    } catch { return false; }
  });
}

export async function inspectWhatsAppProvider(provider: WhatsAppProvider): Promise<WhatsAppConnection> {
  if (provider === 'uazapi') return uazapiAdminAdapter().getConnection();
  if (provider === 'zapi') {
    const credentials = getZapiCredentials();
    if (!credentials) throw new WhatsAppTransportError('Configure as credenciais da Z-API.', false, 422);
    return createZapiAdapter(credentials).getConnection();
  }
  const token = getWhapiToken();
  if (!token) throw new WhatsAppTransportError('Configure a chave de acesso da WHAPI Cloud.', false, 422);
  const response = await fetchWhapiWithTimeout(`${WHAPI_BASE_URL}/health?wakeup=false`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!response.ok) throw new WhatsAppTransportError('A WHAPI Cloud recusou a consulta de conexão.', false, 503);
  const payload = zapiRecord(await response.json());
  const user = zapiRecord(payload.user);
  const idPhone = /^([1-9]\d{7,14})(?:@s\.whatsapp\.net)?$/.exec(zapiString(user.id))?.[1];
  return { connected: getHealthStatusText(payload).toUpperCase() === 'AUTH', phone: zapiPhone(user.phone) || idPhone || null };
}

export async function verifyWhatsAppProvider(admin: SupabaseClient, provider: WhatsAppProvider, webhookBase?: string) {
  const checkedAt = new Date().toISOString();
  let state: WhatsAppConnection = { connected: false, phone: null };
  let error: string | null = null;
  let webhookVerified: boolean | null = null;
  try {
    state = await inspectWhatsAppProvider(provider);
    if (!state.connected) error = 'A instância está desconectada. Conecte o número no painel do provedor.';
    else if (!state.phone) error = 'O provedor não confirmou o número conectado.';
    if (provider === 'uazapi' && webhookBase) {
      const secret = Deno.env.get('UAZAPI_WEBHOOK_SECRET')?.trim();
      webhookVerified = false;
      if (secret && secret.length >= 32) {
        const url = new URL(webhookBase);
        url.searchParams.set('provider', 'uazapi');
        url.searchParams.set('secret', secret);
        webhookVerified = await verifyUazapiWebhook(url);
      }
    }
  } catch (failure) {
    error = failure instanceof WhatsAppTransportError
      ? failure.message : 'O provedor não respondeu à verificação. Confira a conexão e as credenciais.';
  }
  const { error: writeError } = await admin.from('whatsapp_transport_diagnostics').upsert({
    provider, ...(provider === 'uazapi' ? {
      instance_id: getUazapiCredentials(Deno.env.get)?.instanceId,
      ...(webhookBase ? { webhook_verified: webhookVerified } : {}),
    } : {}),
    checked_at: checkedAt, connected: state.connected, phone: state.phone, error,
  }, { onConflict: 'provider' });
  if (writeError) throw new WhatsAppTransportError('Não foi possível registrar a verificação.', false, 503);
  return { ...state, error };
}

export async function switchWhatsAppProvider(admin: SupabaseClient, params: {
  provider: WhatsAppProvider; revision: number; actorId: string; transferPending: boolean; webhookUrl?: string;
}) {
  const active = await readWhatsAppTransport(admin);
  if (active.revision !== params.revision) {
    throw new WhatsAppTransportError('O provedor mudou. Atualize a tela e verifique novamente.');
  }
  if (active.provider === params.provider) return;
  let instanceId: string | null = null;
  if (params.provider !== 'whapi') {
    instanceId = (params.provider === 'zapi' ? getZapiCredentials() : getUazapiCredentials(Deno.env.get))?.instanceId ?? null;
    if (!instanceId) throw new WhatsAppTransportError('Configure as credenciais do provedor de destino.');
    const secret = Deno.env.get(params.provider === 'zapi' ? 'ZAPI_WEBHOOK_SECRET' : 'UAZAPI_WEBHOOK_SECRET')?.trim();
    if (!secret || secret.length < 32) {
      throw new WhatsAppTransportError('Configure a chave de recebimento antes de ativar o provedor.');
    }
    if (params.provider === 'uazapi') {
      if (!params.webhookUrl) throw new WhatsAppTransportError('Configure o endereço de recebimento.');
      const expectedUrl = new URL(params.webhookUrl);
      expectedUrl.searchParams.set('provider', 'uazapi');
      expectedUrl.searchParams.set('secret', secret);
      if (!await verifyUazapiWebhook(expectedUrl)) {
        throw new WhatsAppTransportError('Confira o endereço, os eventos e os filtros do webhook da Uazapi antes de ativar.');
      }
    }
    const { data, error } = await admin.from('whatsapp_transport_diagnostics')
      .select('last_webhook_at').eq('provider', params.provider).eq('instance_id', instanceId).maybeSingle();
    if (error || !data?.last_webhook_at) {
      throw new WhatsAppTransportError('Ainda não houve uma atualização autenticada do provedor. Confira a configuração de recebimento.');
    }
  }
  const connection = await verifyWhatsAppProvider(admin, params.provider);
  if (connection.error || !connection.phone) {
    throw new WhatsAppTransportError(connection.error ?? 'Não foi possível confirmar o número conectado.');
  }
  const { error } = await admin.rpc('whatsapp_transport_switch', {
    p_revision: params.revision, p_provider: params.provider, p_actor_id: params.actorId, p_phone: connection.phone,
    p_instance_id: instanceId,
    p_transfer_pending: params.transferPending,
  });
  if (error) throw new WhatsAppTransportError(error.code === 'P0001' ? error.message :
    error.code === '55P03' ? 'As filas do WhatsApp estão sendo atualizadas. Tente a troca novamente em instantes.'
      : 'Não foi possível concluir a troca de provedor.');
}
