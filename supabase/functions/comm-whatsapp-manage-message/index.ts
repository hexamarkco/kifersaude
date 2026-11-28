import { whatsappCapabilities } from '../_shared/comm-whatsapp/contracts.ts';
import { runUazapiMutation } from '../_shared/comm-whatsapp/transport.ts';
import { assertContactPermissionForSend } from '../_shared/contact-permissions.ts';
import { readWhatsAppTransport, resolveMessageProvider, runZapiMutation, withWhatsAppOperation, WhatsAppTransportError } from '../_shared/comm-whatsapp/transport.ts';
import { zapiDestination, zapiExternalId, zapiNativeId, zapiRecord } from '../_shared/comm-whatsapp/zapi.ts';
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
  ensureWhapiGroupChatMetadata,
  extractPhoneFromChatId,
  extractWhapiMessageId,
  formatPhoneLabel,
  getNowIso,
  isInboxWhapiChatId,
  isWhapiGroupChatId,
  normalizeWhapiChatId,
  persistCommWhatsAppMessage,
  parseWhapiError,
  readResponsePayload,
  resolveCommWhatsAppCanonicalChatRoute,
  resolveCommWhatsAppCanonicalChatRouteByUuid,
  resolveWhapiOutboundDeliveryStatus,
  sanitizeWhapiToken,
  toTrimmedString,
} from '../_shared/comm-whatsapp.ts';

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

type ManageMessageBody = {
  messageId?: string;
  action?: string;
  text?: string;
  targetChatId?: string;
  targetChatIds?: string[];
  starred?: boolean;
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' };
const EDITABLE_MESSAGE_TYPES = new Set(['text', 'image', 'video', 'gif', 'short', 'document']);
const MEDIA_EDIT_MESSAGE_TYPES = new Set(['image', 'video', 'gif', 'short', 'document']);
const MANAGE_MESSAGE_RATE_LIMIT_SCOPE = 'comm-whatsapp-manage-message';
const MANAGE_MESSAGE_RATE_LIMIT_MAX_REQUESTS = 40;
const MANAGE_MESSAGE_RATE_LIMIT_WINDOW_SECONDS = 60;

const createAdminClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciais do Supabase nao configuradas.');
  }

  return createClient(supabaseUrl, serviceRoleKey);
};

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
    let actorUserId = '';
    let actorProfileId = '';
    if (serviceActor.isServiceRole) {
      if (!serviceActor.actorId || !serviceActor.authorized) {
        return new Response(JSON.stringify({ error: 'A conexão interna MCP exige um administrador ativo.' }), { status: 403, headers: jsonHeaders });
      }
      actorUserId = serviceActor.actorId;
      actorProfileId = serviceActor.actorId;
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
      actorProfileId = authResult.user.profileId;
    }

    const withinRateLimit = await checkCommWhatsAppActionRateLimit(
      supabaseAdmin,
      actorUserId,
      MANAGE_MESSAGE_RATE_LIMIT_SCOPE,
      MANAGE_MESSAGE_RATE_LIMIT_MAX_REQUESTS,
      MANAGE_MESSAGE_RATE_LIMIT_WINDOW_SECONDS,
    );
    if (!withinRateLimit) {
      return new Response(JSON.stringify(RATE_LIMIT_RESPONSE_BODY), {
        status: 429,
        headers: jsonHeaders,
      });
    }

    const body = (await req.json().catch(() => ({}))) as ManageMessageBody;
    const messageId = toTrimmedString(body.messageId);
    const action = toTrimmedString(body.action).toLowerCase();
    const nextText = toTrimmedString(body.text);

    if (!messageId) {
      return new Response(JSON.stringify({ error: 'Mensagem obrigatoria.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    if (action !== 'edit' && action !== 'delete' && action !== 'forward' && action !== 'star') {
      return new Response(JSON.stringify({ error: 'Acao invalida para a mensagem.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const settings = await ensureCommWhatsAppSettings(supabaseAdmin);
    const channel = await ensurePrimaryChannel(supabaseAdmin);
    const token = sanitizeWhapiToken(settings.token);

    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Integração WhatsApp desabilitada.' }), {
        status: 403,
        headers: jsonHeaders,
      });
    }

    const transport = await readWhatsAppTransport(supabaseAdmin);
    if (transport.provider === 'whapi' && !token) {
      return new Response(JSON.stringify({ error: 'Token da Whapi nao configurado.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const { data: message, error: messageError } = await supabaseAdmin
      .from('comm_whatsapp_messages')
      .select('id, chat_id, channel_id, external_message_id, direction, message_type, delivery_status, text_content, media_id, media_url, media_file_name, media_caption, metadata')
      .eq('id', messageId)
      .maybeSingle();

    if (messageError) {
      throw new Error(`Erro ao localizar mensagem: ${messageError.message}`);
    }

    if (!message) {
      return new Response(JSON.stringify({ error: 'Mensagem nao encontrada.' }), {
        status: 404,
        headers: jsonHeaders,
      });
    }

    if (message.channel_id !== channel.id) {
      return new Response(JSON.stringify({ error: 'Mensagem fora do canal principal configurado.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    if ((action === 'edit' || action === 'delete') && toTrimmedString(message.direction).toLowerCase() !== 'outbound') {
      return new Response(JSON.stringify({ error: 'Somente mensagens enviadas por voce podem ser alteradas aqui.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const externalMessageId = toTrimmedString(message.external_message_id);
    if (!externalMessageId) {
      return new Response(JSON.stringify({ error: 'Mensagem ainda nao possui identificador externo para gerenciar na Whapi.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    if (toTrimmedString(message.delivery_status).toLowerCase() === 'deleted') {
      return new Response(JSON.stringify({ error: 'Esta mensagem ja foi apagada.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const sourceChatRoute = await resolveCommWhatsAppCanonicalChatRouteByUuid(supabaseAdmin, message.chat_id);
    const externalChatId = sourceChatRoute?.externalChatId || '';
    if (!externalChatId) {
      return new Response(JSON.stringify({ error: 'Conversa da mensagem nao encontrada.' }), {
        status: 404,
        headers: jsonHeaders,
      });
    }

    if (sourceChatRoute?.identityConflict) throw new WhatsAppTransportError('Revise a identidade da conversa antes de alterar a mensagem.');
    const provider = resolveMessageProvider(transport, externalMessageId);
    const capabilities = whatsappCapabilities[provider];
    if ((action === 'star' && !capabilities.star) || (action === 'edit' && !capabilities.editText) ||
        (action === 'forward' && !capabilities.forward)) {
      throw new WhatsAppTransportError('Esta ação não está disponível no provedor ativo.', false, 422);
    }

    if (action === 'edit') {
      const messageType = toTrimmedString(message.message_type).toLowerCase();
      if (!EDITABLE_MESSAGE_TYPES.has(messageType)) {
        return new Response(JSON.stringify({ error: 'Este tipo de mensagem nao pode ser editado no momento.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      if (!nextText) {
        return new Response(JSON.stringify({ error: 'Digite o novo texto da mensagem.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      const isMediaEdit = MEDIA_EDIT_MESSAGE_TYPES.has(messageType);
      const mediaReference = isMediaEdit
        ? toTrimmedString(message.media_id) || toTrimmedString(message.media_url)
        : '';

      if (isMediaEdit && provider === 'uazapi') {
        throw new WhatsAppTransportError('A edição de legenda não está disponível na Uazapi.', false, 422);
      }

      if (isMediaEdit && !mediaReference) {
        return new Response(JSON.stringify({ error: 'Esta mensagem nao possui midia reutilizavel para editar a legenda na Whapi.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      const editPayload: Record<string, unknown> = isMediaEdit
        ? {
            to: externalChatId,
            media: mediaReference,
            caption: nextText,
            edit: externalMessageId,
          }
        : {
            to: externalChatId,
            body: nextText,
            edit: externalMessageId,
          };

      const mediaFileName = toTrimmedString(message.media_file_name);
      if (isMediaEdit && messageType === 'document' && mediaFileName) {
        editPayload.filename = mediaFileName;
      }

      const whapi = createWhapiClient(token);
      const response = provider === 'uazapi'
        ? await runUazapiMutation(supabaseAdmin, transport, channel.phone_number, externalMessageId, 'edit', nextText)
        : await withWhatsAppOperation(supabaseAdmin, transport, () => whapi.editMessage(externalMessageId, JSON.stringify(editPayload), isMediaEdit ? messageType : 'text'));
      const payload = await readResponsePayload(response);

      if (!response.ok) {
        return new Response(JSON.stringify({ error: parseWhapiError(payload) || 'Falha ao editar mensagem na Whapi.' }), {
          status: response.status,
          headers: jsonHeaders,
        });
      }

      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const sent = (payload as Record<string, unknown>).sent;
        if (sent === false) {
          return new Response(JSON.stringify({ error: parseWhapiError(payload) || 'A Whapi nao confirmou a edicao da mensagem.' }), {
            status: 400,
            headers: jsonHeaders,
          });
        }
      }

      const editedAt = getNowIso();
      await applyCommWhatsAppMessageMutation(supabaseAdmin, {
        channelId: channel.id,
        targetExternalMessageId: externalMessageId,
        mutationType: 'edit',
        occurredAt: editedAt,
        payload: {
          edited_text: nextText,
          original_text: toTrimmedString(message.media_caption) || toTrimmedString(message.text_content) || null,
          action_type: 'manual_edit',
        },
        dedupeKey: `manual-edit:${externalMessageId}:${editedAt}`,
      });

      return new Response(JSON.stringify({
        success: true,
        action: 'edit',
        editedText: nextText,
        editedAt,
      }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    if (action === 'forward') {
      const requestedTargets = Array.isArray(body.targetChatIds)
        ? body.targetChatIds.map((value) => normalizeWhapiChatId(value)).filter(Boolean).slice(0, 20)
        : [];
      const singleTarget = normalizeWhapiChatId(body.targetChatId);
      const requestedTargetChatIds = singleTarget
        ? [singleTarget]
        : requestedTargets;

      if (requestedTargetChatIds.length === 0) {
        return new Response(JSON.stringify({ error: 'Conversa de destino invalida para encaminhar.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      for (const targetChatId of requestedTargetChatIds) {
        if (!isInboxWhapiChatId(targetChatId)) {
          return new Response(JSON.stringify({ error: 'Conversa de destino invalida para encaminhar.' }), {
            status: 400,
            headers: jsonHeaders,
          });
        }
      }

      const targetRoutes = await Promise.all(requestedTargetChatIds.map((targetChatId) => (
        resolveCommWhatsAppCanonicalChatRoute(supabaseAdmin, {
          channelId: channel.id,
          externalChatId: targetChatId,
        })
      )));
      const uniqueTargetRoutes = Array.from(
        new Map(targetRoutes.map((route) => [route.externalChatId, route])).values(),
      );

      const whapi = createWhapiClient(token);
      const forwarded: Array<{ targetChatId: string; messageId: string | null; status: string }> = [];

      for (const targetRoute of uniqueTargetRoutes) {
        const targetChatId = targetRoute.externalChatId;
        if (provider === 'whapi' && isWhapiGroupChatId(targetChatId)) {
          await ensureWhapiGroupChatMetadata(supabaseAdmin, {
            channelId: channel.id,
            groupId: targetChatId,
            name: targetRoute.displayName,
          });
        }
        if (targetRoute.identityConflict) throw new WhatsAppTransportError('Revise a identidade da conversa de destino.');
        if (!isWhapiGroupChatId(targetChatId)) {
          await assertContactPermissionForSend(supabaseAdmin, targetRoute.phoneNumber || extractPhoneFromChatId(targetChatId), 'commercial');
        }
        const response = provider === 'whapi'
          ? await withWhatsAppOperation(supabaseAdmin, transport, () =>
              whapi.forwardMessage(externalMessageId, JSON.stringify({ to: targetChatId, force: true }), {}))
          : await runZapiMutation(supabaseAdmin, transport, channel.phone_number, async (adapter, instanceId) => {
              const phone = zapiDestination(targetChatId, targetRoute.phoneNumber);
              const messagePhone = zapiDestination(externalChatId, sourceChatRoute?.phoneNumber);
              const nativeId = zapiNativeId(instanceId, externalMessageId);
              if (!phone || !messagePhone || !nativeId) throw new WhatsAppTransportError('A origem ou o destino do encaminhamento não pôde ser confirmado.');
              if (!isWhapiGroupChatId(targetChatId)) await assertContactPermissionForSend(supabaseAdmin, phone, 'commercial');
              const result = zapiRecord(await adapter.request('forward-message', {
                body: { phone, messagePhone, messageId: nativeId }, dispatch: true,
              }));
              const id = zapiExternalId(instanceId, result.messageId);
              if (!id) throw new WhatsAppTransportError('O encaminhamento ainda está sem confirmação. Confira a conversa antes de tentar de novo.', true);
              return Response.json({ id, status: 'queued' });
            }, `forward:${externalMessageId}:${targetChatId}`);
        const payload = await readResponsePayload(response);

        if (!response.ok) {
          return new Response(JSON.stringify({ error: parseWhapiError(payload) || `Falha ao encaminhar mensagem para ${targetChatId} na Whapi.` }), {
            status: response.status,
            headers: jsonHeaders,
          });
        }

        const forwardedMessageId = extractWhapiMessageId(payload);
        const deliveryStatus = resolveWhapiOutboundDeliveryStatus(payload, forwardedMessageId);
        const nowIso = getNowIso();
        const phoneDigits = targetRoute.phoneNumber || extractPhoneFromChatId(targetChatId);
        const summaryText = toTrimmedString(message.media_caption) || toTrimmedString(message.text_content) || '[Mensagem encaminhada]';

        await persistCommWhatsAppMessage(supabaseAdmin, {
          channelId: channel.id,
          externalChatId: targetChatId,
          phoneNumber: phoneDigits || null,
          displayName: isWhapiGroupChatId(targetChatId)
            ? targetRoute.displayName || 'Grupo'
            : targetRoute.displayName || formatPhoneLabel(phoneDigits),
          pushName: targetRoute.pushName,
          lastMessageText: summaryText,
          lastMessageDirection: 'outbound',
          lastMessageAt: nowIso,
          incrementUnread: false,
          externalMessageId: forwardedMessageId || null,
          direction: 'outbound',
          messageType: toTrimmedString(message.message_type) || 'text',
          deliveryStatus,
          textContent: summaryText,
          createdBy: actorProfileId,
          source: 'api',
          senderPhone: channel.phone_number,
          senderName: channel.connected_user_name,
          statusUpdatedAt: nowIso,
          errorMessage: null,
          mediaId: null,
          mediaUrl: null,
          mediaMimeType: null,
          mediaFileName: null,
          mediaSizeBytes: null,
          mediaDurationSeconds: null,
          mediaCaption: null,
          metadata: {
            provider: 'whapi',
            ...(isWhapiGroupChatId(targetChatId) ? { is_group: true } : {}),
            forwarded: true,
            forwarded_from_external_message_id: externalMessageId,
          },
        });

        forwarded.push({
          targetChatId,
          messageId: forwardedMessageId || null,
          status: deliveryStatus,
        });
      }

      return new Response(JSON.stringify({
        success: true,
        action: 'forward',
        forwarded,
      }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    if (action === 'star') {
      const starred = body.starred === true;

      const whapi = createWhapiClient(token);
      const response = await withWhatsAppOperation(supabaseAdmin, transport, () => whapi.starMessage(externalMessageId, starred));
      const payload = await readResponsePayload(response);

      if (!response.ok) {
        return new Response(JSON.stringify({ error: parseWhapiError(payload) || 'Falha ao atualizar a estrela na Whapi.' }), {
          status: response.status,
          headers: jsonHeaders,
        });
      }

      const starredAt = getNowIso();
      await applyCommWhatsAppMessageMutation(supabaseAdmin, {
        channelId: channel.id,
        targetExternalMessageId: externalMessageId,
        mutationType: 'star',
        occurredAt: starredAt,
        payload: {
          starred,
          action_type: starred ? 'manual_star' : 'manual_unstar',
        },
        dedupeKey: `manual-star:${externalMessageId}:${starredAt}`,
      });

      return new Response(JSON.stringify({
        success: true,
        action: 'star',
        starred,
        starredAt,
      }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    const whapi = createWhapiClient(token);
    const response = provider === 'whapi'
      ? await withWhatsAppOperation(supabaseAdmin, transport, () => whapi.deleteMessage(externalMessageId))
      : provider === 'uazapi'
        ? await runUazapiMutation(supabaseAdmin, transport, channel.phone_number, externalMessageId, 'delete')
        : await runZapiMutation(supabaseAdmin, transport, channel.phone_number, async (adapter, instanceId) => {
          const phone = zapiDestination(externalChatId, sourceChatRoute?.phoneNumber);
          const nativeId = zapiNativeId(instanceId, externalMessageId);
          if (!phone || !nativeId) throw new WhatsAppTransportError('A Z-API não confirmou a origem da mensagem.');
          const query = new URLSearchParams({ messageId: nativeId, phone, owner: 'true' });
          const result = zapiRecord(await adapter.request(`messages?${query}`, { method: 'DELETE', dispatch: true }));
          if (result.value !== true) throw new WhatsAppTransportError('A Z-API não confirmou a exclusão.', true);
          return Response.json(result);
        });
    const payload = await readResponsePayload(response);

    if (!response.ok) {
      return new Response(JSON.stringify({ error: parseWhapiError(payload) || 'Falha ao apagar mensagem na Whapi.' }), {
        status: response.status,
        headers: jsonHeaders,
      });
    }

    const deletedAt = getNowIso();
    await applyCommWhatsAppMessageMutation(supabaseAdmin, {
      channelId: channel.id,
      targetExternalMessageId: externalMessageId,
      mutationType: 'delete',
      occurredAt: deletedAt,
      payload: {
        original_text: toTrimmedString(message.media_caption) || toTrimmedString(message.text_content) || null,
        action_type: 'manual_delete',
        deleted_by: 'self',
      },
      dedupeKey: `manual-delete:${externalMessageId}:${deletedAt}`,
    });

    return new Response(JSON.stringify({
      success: true,
      action: 'delete',
      deletedAt,
    }), {
      status: 200,
      headers: jsonHeaders,
    });
  } catch (error) {
    console.error('[comm-whatsapp-manage-message] erro inesperado', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno ao gerenciar mensagem.' }),
      {
        status: error instanceof WhatsAppTransportError ? error.status : 500,
        headers: jsonHeaders,
      },
    );
  }
});
