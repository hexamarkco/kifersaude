import { readWhatsAppTransport } from '../_shared/comm-whatsapp/transport.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { isServiceRoleRequest } from '../_shared/dashboard-auth.ts';
import {
  corsHeaders,
  fetchWhapiChatName,
  fetchCommWhatsAppInboundPhoneHint,
  getWhapiToken,
  isWhapiLidChatId,
  isValidCommWhatsAppDisplayName,
  normalizeCommWhatsAppPhone,
  normalizePhoneDigits,
  resolveCommWhatsAppCanonicalChatRouteByUuid,
  resolveVerifiedWhapiDirectIdentity,
} from '../_shared/comm-whatsapp.ts';

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' };

type ResolveRequest = {
  apply?: boolean;
  cursor?: string;
  limit?: number;
};

type ResolveDetail = {
  chatId: string;
  externalChatId: string;
  phone: string | null;
  reverseVerified: boolean;
  action: 'reconcile' | 'clear_invalid_phone' | 'unresolved' | 'skip_own_number' | 'conflict' | 'error';
  canonicalChatId: string | null;
  error: string | null;
};

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return String(error || 'Erro desconhecido.');
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ success: false, error: 'Method not allowed' }), {
      status: 405,
      headers: jsonHeaders,
    });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const token = getWhapiToken();

  if (!supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ success: false, error: 'Supabase env missing' }), {
      status: 500,
      headers: jsonHeaders,
    });
  }

  if (!isServiceRoleRequest(req, serviceRoleKey)) {
    return new Response(JSON.stringify({ success: false, error: 'Unauthorized' }), {
      status: 401,
      headers: jsonHeaders,
    });
  }

  if (!token) {
    return new Response(JSON.stringify({ success: false, error: 'WHAPI_TOKEN not configured' }), {
      status: 503,
      headers: jsonHeaders,
    });
  }

  const body = (await req.json().catch(() => ({}))) as ResolveRequest;
  const apply = body.apply === true;
  const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 50), 1), 200);
  const cursor = String(body.cursor || '').trim();
  const supabase = createClient(supabaseUrl, serviceRoleKey);
  if ((await readWhatsAppTransport(supabase)).provider !== 'whapi') {
    return new Response(JSON.stringify({ success: false, error: 'A verificação de LIDs da WHAPI está indisponível com a provedor ativo ativa.' }), { status: 422, headers: jsonHeaders });
  }

  const { data: channel, error: channelError } = await supabase
    .from('comm_whatsapp_channels')
    .select('id, phone_number')
    .eq('slug', 'primary')
    .maybeSingle();

  if (channelError || !channel?.id) {
    return new Response(JSON.stringify({ success: false, error: channelError?.message || 'Primary channel missing' }), {
      status: 500,
      headers: jsonHeaders,
    });
  }

  let chatsQuery = supabase
    .from('comm_whatsapp_chats')
    .select('id,channel_id,external_chat_id,phone_digits,push_name,display_name,lead_id,deleted_at')
    .eq('channel_id', channel.id)
    .ilike('external_chat_id', '%@lid')
    .is('merged_into_chat_id', null)
    .order('id', { ascending: true })
    .limit(limit);

  if (cursor) {
    chatsQuery = chatsQuery.gt('id', cursor);
  }

  const { data: chats, error: chatsError } = await chatsQuery;
  if (chatsError) {
    return new Response(JSON.stringify({ success: false, error: chatsError.message }), {
      status: 500,
      headers: jsonHeaders,
    });
  }

  const ownNumber = normalizeCommWhatsAppPhone(channel.phone_number);
  const details: ResolveDetail[] = [];
  let resolved = 0;
  let reconciled = 0;
  let invalidPhones = 0;
  let unresolved = 0;
  let conflicts = 0;
  let errors = 0;

  for (const chat of chats ?? []) {
    const externalChatId = String(chat.external_chat_id || '').trim();
    const lidDigits = normalizePhoneDigits(externalChatId.replace(/@lid$/i, ''));
    const storedPhone = normalizePhoneDigits(chat.phone_digits);
    const detail: ResolveDetail = {
      chatId: chat.id,
      externalChatId,
      phone: null,
      reverseVerified: false,
      action: 'unresolved',
      canonicalChatId: null,
      error: null,
    };

    try {
      if (!isWhapiLidChatId(externalChatId)) {
        continue;
      }

      const identity = await resolveVerifiedWhapiDirectIdentity({
        token,
        chatId: externalChatId,
        phoneHint: await fetchCommWhatsAppInboundPhoneHint(supabase, {
          chatId: chat.id, channelId: chat.channel_id, ownPhoneNumber: channel.phone_number,
        }),
      });
      const postLookupRoute = apply
        ? await resolveCommWhatsAppCanonicalChatRouteByUuid(supabase, chat.id)
        : null;
      const writeChatId = postLookupRoute?.chatId || chat.id;
      if (apply && !postLookupRoute?.chatId) {
        throw new Error('Chat canonico nao encontrado apos consultar a Whapi.');
      }
      if (!identity.phone) {
        if (storedPhone && storedPhone === lidDigits) {
          invalidPhones += 1;
          detail.action = 'clear_invalid_phone';

          if (apply) {
            const fallbackName = isValidCommWhatsAppDisplayName(chat.push_name)
              ? String(chat.push_name).trim()
              : 'Contato privado';
            const { error: clearError } = await supabase.rpc('comm_whatsapp_clear_invalid_lid_phone', {
              p_chat_id: writeChatId,
              p_fallback_name: fallbackName,
            });
            if (clearError) throw clearError;
          }
        } else {
          unresolved += 1;
        }

        details.push(detail);
        continue;
      }

      const phoneDigits = normalizeCommWhatsAppPhone(identity.phone);
      detail.phone = phoneDigits;
      resolved += 1;

      if (ownNumber && phoneDigits === ownNumber) {
        detail.action = 'skip_own_number';
        details.push(detail);
        continue;
      }

      const phoneChatId = identity.phoneChatId;
      if (!identity.verified) {
        conflicts += 1;
        detail.action = 'conflict';
        detail.error = `Mapping verification failed: ${identity.reason}`;

        if (apply && identity.reason === 'reverse_mismatch') {
          const dedupeKey = `reverse:${chat.channel_id}:${identity.lidChatId || externalChatId}:${identity.phoneChatId || 'unknown'}`;
          const { error: conflictError } = await supabase
            .from('comm_whatsapp_identity_conflicts')
            .upsert({
              dedupe_key: dedupeKey,
              channel_id: chat.channel_id,
              chat_id: writeChatId,
              conflict_type: 'reverse_mapping_conflict',
              status: 'open',
              details: {
                observed_chat_id: externalChatId,
                lid_chat_id: identity.lidChatId || null,
                phone_chat_id: identity.phoneChatId || null,
                source: 'comm-whatsapp-resolve-lids',
              },
              updated_at: new Date().toISOString(),
              resolved_at: null,
              resolved_by: null,
            }, { onConflict: 'dedupe_key' });
          if (conflictError) throw conflictError;
        }

        details.push(detail);
        continue;
      }
      detail.reverseVerified = true;
      detail.action = 'reconcile';

      if (apply) {
        const { data: reconcileData, error: reconcileError } = await supabase.rpc(
          'comm_whatsapp_reconcile_lid_identifier',
          {
            p_channel_id: chat.channel_id,
            p_lid_external_chat_id: externalChatId,
            p_phone_external_chat_id: phoneChatId,
            p_mapping_evidence: {
              round_trip_verified: true,
              source: 'comm-whatsapp-resolve-lids',
            },
          },
        );
        if (reconcileError) throw reconcileError;

        const reconcileRow = Array.isArray(reconcileData) ? reconcileData[0] : reconcileData;
        if (!reconcileRow?.merged || !reconcileRow.chat_id) {
          conflicts += 1;
          detail.action = 'conflict';
          detail.error = String(reconcileRow?.conflict_reason || 'Reconciliation did not return a canonical chat.');
          details.push(detail);
          continue;
        }

        detail.canonicalChatId = reconcileRow.chat_id;
        reconciled += 1;

        const pushName = await fetchWhapiChatName({ token, chatId: externalChatId }).catch(() => '');
        const postNameLookupRoute = await resolveCommWhatsAppCanonicalChatRouteByUuid(supabase, reconcileRow.chat_id);
        if (!postNameLookupRoute?.chatId) {
          throw new Error('Chat canonico nao encontrado apos consultar o nome na Whapi.');
        }
        detail.canonicalChatId = postNameLookupRoute.chatId;
        if (isValidCommWhatsAppDisplayName(pushName)) {
          const { error: nameError } = await supabase.rpc('comm_whatsapp_set_chat_push_name', {
            p_chat_id: postNameLookupRoute.chatId,
            p_push_name: pushName,
          });
          if (nameError) throw nameError;
        } else {
          const { error: refreshError } = await supabase.rpc('comm_whatsapp_refresh_chat_identity', {
            p_chat_id: postNameLookupRoute.chatId,
          });
          if (refreshError) throw refreshError;
        }
      }
    } catch (error) {
      errors += 1;
      detail.action = 'error';
      detail.error = getErrorMessage(error).slice(0, 500);
    }

    details.push(detail);
  }

  const lastChat = (chats ?? []).at(-1);
  return new Response(JSON.stringify({
    success: true,
    dryRun: !apply,
    processed: (chats ?? []).length,
    resolved,
    reconciled,
    invalidPhones,
    unresolved,
    conflicts,
    errors,
    nextCursor: (chats ?? []).length === limit ? lastChat?.id ?? null : null,
    details,
  }), {
    status: 200,
    headers: jsonHeaders,
  });
});
