import { getZapiCredentials, readWhatsAppTransport, WhatsAppTransportError, withWhatsAppOperation, type WhatsAppProvider } from '../_shared/comm-whatsapp/transport.ts';
import { isWhatsAppProvider, ProviderRequestError, whatsappCapabilities } from '../_shared/comm-whatsapp/contracts.ts';
import { getUazapiCredentials } from '../_shared/comm-whatsapp/uazapi.ts';
import { manageUazapiConnection, switchWhatsAppProvider, verifyWhatsAppProvider } from './providers.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { authorizeDashboardUser } from '../_shared/dashboard-auth.ts';
import { resolveMcpServiceActor } from '../_shared/mcp-internal-actor.ts';
import {
  buildWebhookUrl,
  COMM_WHATSAPP_INTEGRATION_SLUG,
  COMM_WHATSAPP_WEBHOOK_SECRET_HEADER,
  corsHeaders,
  createWhapiClient,
  ensureCommWhatsAppSettings,
  ensurePrimaryChannel,
  getCommWhatsAppWebhookSecret,
  getHealthStatusText,
  getNowIso,
  parseWhapiError,
  readResponsePayload,
  sanitizeChannelForClient,
} from '../_shared/comm-whatsapp.ts';

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

type AdminRequestBody = {
  action?: 'getConfig' | 'saveConfig' | 'refreshHealth' | 'switchProvider' | 'connectUazapi' | 'disconnectUazapi' | 'recoverHistory';
  provider?: WhatsAppProvider;
  revision?: number;
  transferPending?: boolean;
  enabled?: boolean;
  pairWithChannelPhone?: boolean;
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

const createAdminClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciais do Supabase nao configuradas.');
  }

  return createClient(supabaseUrl, serviceRoleKey);
};

async function buildAdminState(supabaseAdmin: ReturnType<typeof createAdminClient>) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const channel = await ensurePrimaryChannel(supabaseAdmin);
  const settings = await ensureCommWhatsAppSettings(supabaseAdmin);
  const webhookSecret = getCommWhatsAppWebhookSecret();
  const transport = await readWhatsAppTransport(supabaseAdmin);
  const { data: providerDiagnostics, error: diagnosticsError } = await supabaseAdmin
    .from('whatsapp_transport_diagnostics').select('provider,last_webhook_at,last_inbound_at,checked_at,phone,connected,error,outage_started_at,recovered_connection_at,recovery_status,last_recovery_at,webhook_verified');
  if (diagnosticsError) throw new Error('Não foi possível carregar os diagnósticos dos provedores.');
  const zapi = providerDiagnostics?.find((row) => row.provider === 'zapi');
  const uazapi = providerDiagnostics?.find((row) => row.provider === 'uazapi');
  const whapi = providerDiagnostics?.find((row) => row.provider === 'whapi');
  const zapiConfigured = Boolean(getZapiCredentials(transport));
  const uazapiConfigured = Boolean(getUazapiCredentials(Deno.env.get));
  const { count: uncertainAttempts, error: attemptsError } = await supabaseAdmin
    .from('whatsapp_transport_attempts').select('id', { count: 'exact', head: true })
    .is('finished_at', null).eq('uncertain', true);
  if (attemptsError) throw new Error('Não foi possível conferir os envios sem confirmação.');
  const [messageReceiptResult, inboundMessageResult] = await Promise.all([
    supabaseAdmin
      .from('comm_whatsapp_event_receipts')
      .select('received_at')
      .eq('channel_id', channel.id)
      .eq('event_type', 'message')
      .not('event_key', 'like', 'message:zapi:%')
      .not('event_key', 'like', 'message:uazapi:%')
      .order('received_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('comm_whatsapp_messages')
      .select('message_at')
      .eq('channel_id', channel.id)
      .eq('direction', 'inbound')
      .or('external_message_id.is.null,and(external_message_id.not.like.zapi:%,external_message_id.not.like.uazapi:%)')
      .order('message_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (messageReceiptResult.error) {
    throw new Error(`Erro ao consultar atividade do webhook: ${messageReceiptResult.error.message}`);
  }
  if (inboundMessageResult.error) {
    throw new Error(`Erro ao consultar mensagens recebidas: ${inboundMessageResult.error.message}`);
  }

  const lastMessageWebhookAt = messageReceiptResult.data?.received_at ?? null;
  const lastInboundMessageAt = inboundMessageResult.data?.message_at ?? null;
  const hasGenericWebhookActivity = Boolean(channel.last_webhook_received_at);
  const webhookMessageStatus = channel.last_error
    ? 'error'
    : hasGenericWebhookActivity && !lastMessageWebhookAt
      ? 'message_event_missing'
      : lastMessageWebhookAt
        ? 'receiving_messages'
        : 'waiting_first_event';

  const remote = transport.provider === 'uazapi' ? uazapi : zapi;
  const remoteDiagnostics = {
    status: remote?.error ? 'error' : remote?.last_inbound_at ? 'receiving_messages'
      : remote?.last_webhook_at ? 'message_event_missing' : 'waiting_first_event',
    lastWebhookAt: remote?.last_webhook_at ?? null,
    lastMessageWebhookAt: remote?.last_inbound_at ?? null,
    lastInboundMessageAt: remote?.last_inbound_at ?? null,
    lastError: remote?.error ?? null,
  };
  const safeChannel = sanitizeChannelForClient(channel);
  const remoteActive = transport.provider !== 'whapi';
  return {
    channel: remoteActive ? {
      ...safeChannel,
      connection_status: remote?.connected === true ? 'AUTH' : remote?.connected === false ? 'DISCONNECTED' : 'unknown',
      health_status: remote?.connected === true ? 'AUTH' : remote?.connected === false ? 'DISCONNECTED' : 'unknown',
      phone_number: remote?.phone ?? null,
      last_health_check_at: remote?.checked_at ?? null,
      health_snapshot: {},
      limits_snapshot: {},
    } : safeChannel,
    transport: {
      activeProvider: transport.provider,
      revision: transport.revision,
      uncertainAttempts: uncertainAttempts ?? 0,
      providers: {
        whapi: { capabilities: whatsappCapabilities.whapi, configured: Boolean(settings.token), webhookConfigured: Boolean(webhookSecret),
          checkedAt: whapi?.checked_at ?? channel.last_health_check_at, phone: whapi?.phone ?? channel.phone_number,
          connected: whapi?.connected ?? null, error: whapi?.error ?? null },
        zapi: { capabilities: whatsappCapabilities.zapi, configured: zapiConfigured, webhookConfigured: (Deno.env.get('ZAPI_WEBHOOK_SECRET')?.trim().length ?? 0) >= 32,
          checkedAt: zapi?.checked_at ?? null, phone: zapi?.phone ?? null, connected: zapi?.connected ?? null,
          error: zapi?.error ?? null, lastWebhookAt: zapi?.last_webhook_at ?? null, lastInboundAt: zapi?.last_inbound_at ?? null,
          webhookUrl: buildWebhookUrl(supabaseUrl) + '&provider=zapi' },
        uazapi: { capabilities: whatsappCapabilities.uazapi, configured: uazapiConfigured, webhookConfigured: (Deno.env.get('UAZAPI_WEBHOOK_SECRET')?.trim().length ?? 0) >= 32,
          checkedAt: uazapi?.checked_at ?? null, phone: uazapi?.phone ?? null, connected: uazapi?.connected ?? null,
          error: uazapi?.error ?? null, lastWebhookAt: uazapi?.last_webhook_at ?? null, lastInboundAt: uazapi?.last_inbound_at ?? null,
          webhookUrl: buildWebhookUrl(supabaseUrl) + '&provider=uazapi',
          outageStartedAt: uazapi?.outage_started_at ?? null, recoveredConnectionAt: uazapi?.recovered_connection_at ?? null,
          webhookVerified: uazapi?.webhook_verified ?? null,
          recoveryStatus: uazapi?.recovery_status ?? null, lastRecoveryAt: uazapi?.last_recovery_at ?? null },
      },
    },
    config: {
      enabled: settings.enabled,
      tokenConfigured: transport.provider === 'uazapi' ? uazapiConfigured : remoteActive ? zapiConfigured : Boolean(settings.token),
      webhookUrl: buildWebhookUrl(supabaseUrl) + (remoteActive ? '&provider=' + transport.provider : ''),
      webhookAuthentication: 'legacy_query',
      webhookHeaderName: webhookSecret ? COMM_WHATSAPP_WEBHOOK_SECRET_HEADER : null,
      webhookDiagnostics: remoteActive ? remoteDiagnostics : {
        status: webhookMessageStatus,
        lastWebhookAt: channel.last_webhook_received_at,
        lastMessageWebhookAt,
        lastInboundMessageAt,
        lastError: channel.last_error,
      },
    },
  };
}

async function persistConfig(
  supabaseAdmin: ReturnType<typeof createAdminClient>,
  payload: { enabled: boolean; nonSecretSettings: Record<string, unknown> },
) {
  const { error: settingsError } = await supabaseAdmin
    .from('integration_settings')
    .update({
      settings: {
        ...payload.nonSecretSettings,
        enabled: payload.enabled,
      },
      updated_at: getNowIso(),
    })
    .eq('slug', COMM_WHATSAPP_INTEGRATION_SLUG);

  if (settingsError) {
    throw new Error(`Erro ao salvar configuracao do WhatsApp: ${settingsError.message}`);
  }

  const { error: channelError } = await supabaseAdmin
    .from('comm_whatsapp_channels')
    .update({
      enabled: payload.enabled,
      updated_at: getNowIso(),
    })
    .eq('slug', 'primary');

  if (channelError) {
    throw new Error(`Erro ao atualizar canal WhatsApp: ${channelError.message}`);
  }
}

async function refreshHealth(supabaseAdmin: ReturnType<typeof createAdminClient>) {
  const channel = await ensurePrimaryChannel(supabaseAdmin);
  const settings = await ensureCommWhatsAppSettings(supabaseAdmin);
  const token = settings.token;

  if (!settings.enabled) {
    throw new Error('Integração WhatsApp desabilitada.');
  }

  if (!token) {
    throw new Error('Token da Whapi nao configurado.');
  }

  const whapi = createWhapiClient(token);

  const healthResponse = await whapi.health();
  const healthPayload = await readResponsePayload(healthResponse);

  if (!healthResponse.ok) {
    throw new Error(parseWhapiError(healthPayload) || 'Falha ao consultar a saude do canal.');
  }

  let limitsPayload: unknown = null;
  try {
    const limitsResponse = await whapi.limits();
    limitsPayload = await readResponsePayload(limitsResponse);
    if (!limitsResponse.ok) {
      limitsPayload = null;
    }
  } catch {
    limitsPayload = null;
  }

  const statusText = getHealthStatusText(healthPayload);
  const { error } = await supabaseAdmin
    .from('comm_whatsapp_channels')
    .update({
      enabled: settings.enabled,
      connection_status: statusText || 'unknown',
      health_status: statusText || 'unknown',
      health_snapshot: typeof healthPayload === 'object' && healthPayload !== null ? healthPayload : {},
      limits_snapshot:
        typeof limitsPayload === 'object' && limitsPayload !== null && !Array.isArray(limitsPayload)
          ? limitsPayload
          : {},
      last_health_check_at: getNowIso(),
      last_error: null,
    })
    .eq('id', channel.id);

  if (error) {
    throw new Error(`Erro ao atualizar status do canal: ${error.message}`);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Metodo nao permitido' }), {
      status: 405,
      headers: jsonHeaders,
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const supabaseAdmin = createAdminClient();

    const serviceActor = await resolveMcpServiceActor(req, supabaseAdmin, serviceRoleKey);
    let actorId = serviceActor.actorId;
    let isAdmin = serviceActor.isServiceRole && serviceActor.authorized;
    if (serviceActor.isServiceRole) {
      if (!serviceActor.actorId || !serviceActor.authorized) {
        return new Response(JSON.stringify({ error: 'A conexão interna MCP exige um administrador ativo.' }), { status: 403, headers: jsonHeaders });
      }
    } else {
      const authResult = await authorizeDashboardUser({
        req,
        supabaseUrl,
        supabaseAnonKey,
        supabaseAdmin,
        module: 'config-integrations',
        requiredPermission: 'edit',
      });

      if (!authResult.authorized) {
        return new Response(JSON.stringify(authResult.body), {
          status: authResult.status,
          headers: jsonHeaders,
        });
      }
      actorId = authResult.user.profileId;
      isAdmin = authResult.user.role === 'admin';
    }

    const body = (await req.json().catch(() => ({}))) as AdminRequestBody;
    const action = body.action || 'getConfig';

    await ensurePrimaryChannel(supabaseAdmin);
    const settings = await ensureCommWhatsAppSettings(supabaseAdmin);

    if (action === 'saveConfig') {
      await persistConfig(supabaseAdmin, {
        enabled: body.enabled === true,
        nonSecretSettings: settings.nonSecretSettings,
      });
    }

    if (action === 'refreshHealth') {
      const provider = body.provider ?? (await readWhatsAppTransport(supabaseAdmin)).provider;
      if (!isWhatsAppProvider(provider)) {
        throw new WhatsAppTransportError('Selecione um provedor válido.', false, 400);
      }
      if (provider === 'whapi' && !body.provider) {
        const transport = await readWhatsAppTransport(supabaseAdmin);
        if (transport.provider !== 'whapi') throw new WhatsAppTransportError('O provedor mudou. Atualize a tela.');
        await withWhatsAppOperation(supabaseAdmin, transport, () => refreshHealth(supabaseAdmin));
      } else await verifyWhatsAppProvider(supabaseAdmin, provider, buildWebhookUrl(supabaseUrl));
    }

    if (action === 'switchProvider') {
      if (!isAdmin || !actorId) throw new WhatsAppTransportError('Somente administradores podem trocar o provedor.', false, 403);
      if (!isWhatsAppProvider(body.provider) || typeof body.revision !== 'number' || !Number.isInteger(body.revision)) {
        throw new WhatsAppTransportError('Selecione um provedor e atualize a tela antes da troca.', false, 400);
      }
      await switchWhatsAppProvider(supabaseAdmin, {
        provider: body.provider, revision: body.revision, actorId, transferPending: body.transferPending === true, webhookUrl: buildWebhookUrl(supabaseUrl),
      });
    }

    let pairing: Awaited<ReturnType<typeof manageUazapiConnection>> | undefined;
    if (action === 'connectUazapi' || action === 'disconnectUazapi' || action === 'recoverHistory') {
      if (!isAdmin || !actorId) throw new WhatsAppTransportError('Somente administradores podem gerenciar esta instância.', false, 403);
      const transport = await readWhatsAppTransport(supabaseAdmin);
      if (body.revision !== transport.revision) throw new WhatsAppTransportError('O provedor mudou. Atualize a tela antes de continuar.');
      if (action === 'recoverHistory') {
        if (transport.provider !== 'uazapi' || !settings.enabled) {
          throw new WhatsAppTransportError('Ative o canal com a Uazapi para importar o histórico disponível.');
        }
        const { error } = await supabaseAdmin.rpc('whatsapp_transport_request_uazapi_history', { p_revision: transport.revision });
        if (error) throw new WhatsAppTransportError('Não foi possível solicitar a importação.', false, 503);
      } else {
        const channel = await ensurePrimaryChannel(supabaseAdmin);
        const phone = body.pairWithChannelPhone ? channel.phone_number : undefined;
        if (body.pairWithChannelPhone && !phone) throw new WhatsAppTransportError('O número do canal ainda não está definido.');
        pairing = await withWhatsAppOperation(supabaseAdmin, transport, () => manageUazapiConnection(action, phone || undefined));
        if (action === 'disconnectUazapi' && transport.provider === 'uazapi') {
          const { error } = await supabaseAdmin.rpc('whatsapp_transport_note_uazapi_outage', {
            p_revision: transport.revision, p_observed_at: getNowIso(),
          });
          if (error) throw new WhatsAppTransportError('A instância foi desconectada. Atualize a conexão para conferir o estado.', false, 503);
        }
        await verifyWhatsAppProvider(supabaseAdmin, 'uazapi');
      }
    }

    const state = await buildAdminState(supabaseAdmin);
    return new Response(JSON.stringify({ success: true, ...state, ...(pairing ? { pairing } : {}) }), {
      status: 200,
      headers: jsonHeaders,
    });
  } catch (error) {
    console.error('[comm-whatsapp-admin] erro inesperado', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno no admin do WhatsApp.' }),
      {
        status: error instanceof WhatsAppTransportError || error instanceof ProviderRequestError ? error.status : 500,
        headers: jsonHeaders,
      },
    );
  }
});
