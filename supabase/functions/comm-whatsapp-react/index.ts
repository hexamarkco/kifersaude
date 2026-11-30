import { runUazapiMutation } from '../_shared/comm-whatsapp/transport.ts';
import { readWhatsAppTransport, resolveMessageProvider, runZapiMutation, withWhatsAppOperation, WhatsAppTransportError } from '../_shared/comm-whatsapp/transport.ts';
import { zapiDestination, zapiNativeId, zapiRecord } from '../_shared/comm-whatsapp/zapi.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { authorizeDashboardUser } from '../_shared/dashboard-auth.ts';
import { resolveMcpServiceActor } from '../_shared/mcp-internal-actor.ts';
import { checkCommWhatsAppActionRateLimit, RATE_LIMIT_RESPONSE_BODY } from '../_shared/rate-limit.ts';
import {
  applyCommWhatsAppMessageMutation,
  COMM_WHATSAPP_MODULE,
  corsHeaders,
  createWhapiClient,
  ensureCommWhatsAppSettings,
  ensurePrimaryChannel,
  getNowIso,
  parseWhapiError,
  readResponsePayload,
  resolveCommWhatsAppCanonicalChatRouteByUuid,
  toTrimmedString,
} from '../_shared/comm-whatsapp.ts';

declare const Deno: {
  env: { get: (key: string) => string | undefined };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

type ReactBody = {
  chatId?: string;
  messageId?: string;
  emoji?: string | null;
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' };
const REACT_RATE_LIMIT_SCOPE = 'comm-whatsapp-react';
const REACT_RATE_LIMIT_MAX_REQUESTS = 60;
const REACT_RATE_LIMIT_WINDOW_SECONDS = 60;

const createAdminClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciais do Supabase não configuradas.');
  }

  return createClient(supabaseUrl, serviceRoleKey);
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Método não permitido' }), { status: 405, headers: jsonHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const supabaseAdmin = createAdminClient();
    const serviceActor = await resolveMcpServiceActor(req, supabaseAdmin, serviceRoleKey);
    let actorUserId = '';
    if (serviceActor.isServiceRole) {
      if (!serviceActor.actorId || !serviceActor.authorized) {
        return new Response(JSON.stringify({ error: 'A conexão interna MCP exige um administrador ativo.' }), { status: 403, headers: jsonHeaders });
      }
      actorUserId = serviceActor.actorId;
    } else {
      const authResult = await authorizeDashboardUser({
        req,
        supabaseUrl,
        supabaseAnonKey,
        supabaseAdmin,
        module: COMM_WHATSAPP_MODULE,
        requiredPermission: 'edit',
      });
      if (!authResult.authorized) {
        return new Response(JSON.stringify(authResult.body), { status: authResult.status, headers: jsonHeaders });
      }
      actorUserId = authResult.user.userId;
    }

    const withinRateLimit = await checkCommWhatsAppActionRateLimit(
      supabaseAdmin,
      actorUserId,
      REACT_RATE_LIMIT_SCOPE,
      REACT_RATE_LIMIT_MAX_REQUESTS,
      REACT_RATE_LIMIT_WINDOW_SECONDS,
    );
    if (!withinRateLimit) {
      return new Response(JSON.stringify(RATE_LIMIT_RESPONSE_BODY), {
        status: 429,
        headers: jsonHeaders,
      });
    }

    const body = (await req.json().catch(() => ({}))) as ReactBody;
    const messageId = toTrimmedString(body.messageId);
    const emoji = toTrimmedString(body.emoji);

    if (!messageId) {
      return new Response(JSON.stringify({ error: 'Conversa e mensagem são obrigatórias para reagir.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const settings = await ensureCommWhatsAppSettings(supabaseAdmin);
    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Integração WhatsApp desabilitada.' }), {
        status: 403,
        headers: jsonHeaders,
      });
    }

    const transport = await readWhatsAppTransport(supabaseAdmin);
    const provider = resolveMessageProvider(transport, messageId);
    if (provider === 'whapi' && !settings.token) {
      return new Response(JSON.stringify({ error: 'Token da Whapi não configurado.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const channel = await ensurePrimaryChannel(supabaseAdmin);
    const { data: targetMessage, error: messageError } = await supabaseAdmin
      .from('comm_whatsapp_messages')
      .select('chat_id')
      .eq('channel_id', channel.id)
      .eq('external_message_id', messageId)
      .maybeSingle();
    if (messageError) throw new Error(`Erro ao localizar mensagem para reacao: ${messageError.message}`);
    if (!targetMessage?.chat_id) {
      return new Response(JSON.stringify({ error: 'Mensagem nao encontrada para reagir.' }), {
        status: 404,
        headers: jsonHeaders,
      });
    }

    const chatRoute = await resolveCommWhatsAppCanonicalChatRouteByUuid(supabaseAdmin, targetMessage.chat_id);
    if (!chatRoute) {
      return new Response(JSON.stringify({ error: 'Conversa da mensagem nao encontrada.' }), {
        status: 404,
        headers: jsonHeaders,
      });
    }

    const whapi = createWhapiClient(settings.token);
    if (chatRoute.identityConflict) throw new WhatsAppTransportError('Revise a identidade da conversa antes de reagir.');
    const response = provider === 'whapi'
      ? await withWhatsAppOperation(supabaseAdmin, transport, () => whapi.sendReaction(messageId, chatRoute.externalChatId, emoji || null))
      : provider === 'uazapi' ? await runUazapiMutation(supabaseAdmin, transport, channel.phone_number, messageId, 'react', emoji || '')
      : await runZapiMutation(supabaseAdmin, transport, channel.phone_number, async (adapter, instanceId) => {
          const phone = zapiDestination(chatRoute.externalChatId, chatRoute.phoneNumber);
          const nativeId = zapiNativeId(instanceId, messageId);
          if (!phone || !nativeId) throw new WhatsAppTransportError('A Z-API não confirmou a origem da mensagem.');
          const result = zapiRecord(await adapter.request(emoji ? 'send-reaction' : 'send-remove-reaction', {
            body: { phone, messageId: nativeId, ...(emoji ? { reaction: emoji } : {}) }, dispatch: true,
          }));
          if (!result.messageId && result.value !== true) throw new WhatsAppTransportError('A Z-API não confirmou a reação.', true);
          return Response.json(result);
        });

    const payload = await readResponsePayload(response);
    if (!response.ok) {
      throw new Error(parseWhapiError(payload) || 'Não foi possível atualizar a reação da mensagem.');
    }

    const reactedAt = getNowIso();
    if (provider !== 'whapi') {
      return new Response(JSON.stringify({ success: true, pending: true }), { status: 202, headers: jsonHeaders });
    }
    await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId: channel.id,
      targetExternalMessageId: messageId,
      mutationType: 'reaction',
      occurredAt: reactedAt,
      payload: {
        actor_key: 'self',
        emoji: emoji || null,
        from_me: true,
        from: channel.phone_number || null,
        from_name: channel.connected_user_name || null,
      },
      dedupeKey: `manual-reaction:${messageId}:${reactedAt}`,
    });

    return new Response(JSON.stringify({ success: true }), { status: 200, headers: jsonHeaders });
  } catch (error) {
    console.error('[comm-whatsapp-react] erro inesperado', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno ao reagir à mensagem.' }),
      { status: error instanceof WhatsAppTransportError ? error.status : 500, headers: jsonHeaders },
    );
  }
});
