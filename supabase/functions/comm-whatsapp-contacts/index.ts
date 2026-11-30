import { createUazapiAdapter, getUazapiCredentials } from '../_shared/comm-whatsapp/uazapi.ts';
import { checkWhatsAppContact, verifyConnectedNumber } from '../_shared/comm-whatsapp/transport.ts';
import { getZapiCredentials, readWhatsAppTransport, runZapiMutation, withWhatsAppOperation, WhatsAppTransportError } from '../_shared/comm-whatsapp/transport.ts';
import { createZapiAdapter, zapiPhone, zapiRecord, zapiString } from '../_shared/comm-whatsapp/zapi.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { authorizeDashboardUser } from '../_shared/dashboard-auth.ts';
import { resolveMcpServiceActor } from '../_shared/mcp-internal-actor.ts';
import {
  buildManualContactCacheRow,
  MANUAL_CONTACT_ID_PREFIX,
  isManualContactRow,
} from './domain/contactCache.ts';
import { isContactCacheStale } from './domain/contactSync.ts';
import {
  addWhapiContact,
  checkWhapiContactIdentity,
  COMM_WHATSAPP_MODULE,
  corsHeaders,
  editWhapiContact,
  ensureCommWhatsAppSettings,
  ensurePrimaryChannel,
  extractWhapiContactId,
  extractWhapiContactPushName,
  extractWhapiContactPhone,
  extractWhapiContactSaved,
  extractWhapiSavedContactName,
  extractWhapiContactShortName,
  fetchWhapiChatName,
  fetchWhapiContacts,
  getCommWhatsAppPhoneLookupKeys,
  getNowIso,
  isValidCommWhatsAppDisplayName,
  normalizeCommWhatsAppPhone,
  resolveVerifiedWhapiDirectIdentity,
  toTrimmedString,
} from '../_shared/comm-whatsapp.ts';

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

type ContactsAction = 'listContacts' | 'lookupContactsByPhones' | 'startChat' | 'saveContact' | 'renameContact';

type ContactsRequestBody = {
  action?: ContactsAction;
  query?: string;
  forceSync?: boolean;
  page?: number;
  pageSize?: number;
  source?: 'saved_contact' | 'crm' | 'manual';
  phoneNumber?: string;
  phoneNumbers?: string[];
  displayName?: string;
  contactId?: string;
  leadId?: string;
};

type SavedContactRow = {
  id: string;
  channel_id: string;
  contact_id: string;
  phone_number: string;
  phone_digits: string;
  display_name: string;
  short_name: string | null;
  push_name: string | null;
  saved: boolean;
  manual_override?: boolean | null;
  manual_override_name?: string | null;
  last_synced_at: string;
  created_at: string;
  updated_at: string;
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' };

const createAdminClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciais do Supabase nao configuradas.');
  }

  return createClient(supabaseUrl, serviceRoleKey);
};

async function getLatestCacheSync(channelId: string, supabaseAdmin: ReturnType<typeof createAdminClient>) {
  const { data, error } = await supabaseAdmin
    .from('comm_whatsapp_phone_contacts_sync_state')
    .select('last_synced_at')
    .eq('channel_id', channelId)
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao consultar cache de contatos do WhatsApp: ${error.message}`);
  }

  return (data?.last_synced_at as string | null | undefined) ?? null;
}

async function markCacheSyncCompleted(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  lastSyncedAt: string;
}) {
  const { error } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_sync_state')
    .upsert({
      channel_id: params.channelId,
      last_synced_at: params.lastSyncedAt,
      updated_at: params.lastSyncedAt,
    }, { onConflict: 'channel_id' });

  if (error) {
    throw new Error(`Erro ao registrar sincronizacao do cache de contatos do WhatsApp: ${error.message}`);
  }
}

async function refreshChatIdentitiesForPhones(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  phoneNumbers: string[];
}) {
  const phoneDigits = Array.from(
    new Set(
      params.phoneNumbers
        .flatMap((phoneNumber) => getCommWhatsAppPhoneLookupKeys(phoneNumber))
        .filter(Boolean),
    ),
  );

  if (phoneDigits.length === 0) {
    return;
  }

  const { error } = await params.supabaseAdmin.rpc('comm_whatsapp_refresh_chat_identities_for_phones', {
    p_channel_id: params.channelId,
    p_phone_digits: phoneDigits,
  });

  if (error) {
    console.error('[comm-whatsapp-contacts] falha ao atualizar identidade dos chats afetados', {
      channelId: params.channelId,
      phoneCount: phoneDigits.length,
      error: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
  }
}

async function fetchZapiSavedContacts(adapter: ReturnType<typeof createZapiAdapter>) {
  const contacts = new Map<string, Record<string, unknown>>();
  for (let page = 1; page <= 25; page += 1) {
    const rows = await adapter.request(`contacts?page=${page}&pageSize=100`);
    if (!Array.isArray(rows)) throw new WhatsAppTransportError('A lista de contatos da Z-API não pôde ser confirmada.');
    for (const row of rows) {
      const entry = zapiRecord(row);
      const phone = zapiPhone(entry.phone);
      const name = zapiString(entry.name);
      if (phone && name) contacts.set(phone, {
        id: `zapi-contact:${phone}`, phone, name, short_name: entry.short, pushname: entry.notify, phonebook: true,
      });
    }
    if (rows.length < 100) break;
  }
  return [...contacts.values()];
}

async function syncContactsToCache(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  token: string;
  fetchRemoteContacts?: () => Promise<Record<string, unknown>[]>;
}) {
  const { count: previousRemoteSavedCount, error: previousCountError } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .select('id', { count: 'exact', head: true })
    .eq('channel_id', params.channelId)
    .eq('saved', true)
    .eq('manual_override', false)
    .not('contact_id', 'like', `${MANUAL_CONTACT_ID_PREFIX}%`)
    .not('contact_id', 'like', 'chat:%')
    .not('contact_id', 'like', 'zapi-contact:%')
    .not('contact_id', 'like', 'uazapi-contact:%');

  if (previousCountError) {
    throw new Error(`Erro ao contar cache de contatos do WhatsApp: ${previousCountError.message}`);
  }

  const fetchedContacts = params.fetchRemoteContacts
    ? await params.fetchRemoteContacts()
    : await fetchWhapiContacts({ token: params.token });
  const nowIso = getNowIso();

  const { data: manualOverrides, error: manualOverridesError } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .select('phone_digits, contact_id, manual_override')
    .eq('channel_id', params.channelId)
    .eq('saved', true)
    .or(`manual_override.eq.true,contact_id.like.${MANUAL_CONTACT_ID_PREFIX}%`);

  if (manualOverridesError) {
    throw new Error(`Erro ao localizar sobrescritas manuais dos contatos do WhatsApp: ${manualOverridesError.message}`);
  }

  const manualOverridePhoneKeys = new Set(
    (manualOverrides ?? [])
      .filter((contact) => isManualContactRow(contact))
      .flatMap((contact) => getCommWhatsAppPhoneLookupKeys(contact.phone_digits || '')),
  );
  const affectedPhoneDigits = new Set(manualOverridePhoneKeys);

  const rows = fetchedContacts
    .filter((contact) => extractWhapiContactSaved(contact))
    .map((contact) => {
      const phoneNumber = extractWhapiContactPhone(contact);
      const contactId = extractWhapiContactId(contact);
      // Only contacts with phonebook: true are truly saved.
      // Non-phonebook contacts are chat-derived and handled separately.
      const displayName = extractWhapiSavedContactName(contact);

      if (!phoneNumber || !contactId || !displayName) {
        return null;
      }

      // A name saved through the Inbox is a local user decision. Keep the
      // manual row authoritative even when Whapi still returns the old name.
      if (getCommWhatsAppPhoneLookupKeys(phoneNumber).some((key) => manualOverridePhoneKeys.has(key))) {
        return null;
      }

      getCommWhatsAppPhoneLookupKeys(phoneNumber).forEach((key) => affectedPhoneDigits.add(key));

      return {
        channel_id: params.channelId,
        contact_id: contactId,
        phone_number: phoneNumber,
        phone_digits: phoneNumber,
        display_name: displayName,
        short_name: extractWhapiContactShortName(contact) || null,
        push_name: extractWhapiContactPushName(contact) || null,
        saved: true,
        last_synced_at: nowIso,
        updated_at: nowIso,
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  if (rows.length > 0) {
    const { error } = await params.supabaseAdmin
      .from('comm_whatsapp_phone_contacts_cache')
      .upsert(rows, { onConflict: 'channel_id,contact_id' });

    if (error) {
      throw new Error(`Erro ao atualizar cache de contatos do WhatsApp: ${error.message}`);
    }
  }

  const previousCount = previousRemoteSavedCount ?? 0;
  const looksSuspiciouslyPartial = previousCount >= 25 && rows.length < Math.floor(previousCount * 0.8);

  if (looksSuspiciouslyPartial) {
    console.warn('[comm-whatsapp-contacts] skipped destructive contact cleanup after suspicious partial sync', {
      previousCount,
      nextCount: rows.length,
      fetchedCount: fetchedContacts.length,
    });
  } else if (!params.fetchRemoteContacts) {
    const syncedContactIds = new Set(rows.map((row) => row.contact_id));

    const { data: existingIds, error: listError } = await params.supabaseAdmin
      .from('comm_whatsapp_phone_contacts_cache')
      .select('contact_id, phone_digits')
      .eq('channel_id', params.channelId)
      .eq('manual_override', false)
      .not('contact_id', 'like', `${MANUAL_CONTACT_ID_PREFIX}%`)
      .not('contact_id', 'like', 'chat:%')
      .not('contact_id', 'like', 'zapi-contact:%')
    .not('contact_id', 'like', 'uazapi-contact:%');

    if (listError) {
      throw new Error(`Erro ao listar cache de contatos do WhatsApp: ${listError.message}`);
    }

    const staleRows = (existingIds ?? []).filter((row) => !syncedContactIds.has(row.contact_id));
    const staleIds = staleRows.map((row) => row.contact_id);

    staleRows
      .flatMap((row) => getCommWhatsAppPhoneLookupKeys(row.phone_digits || ''))
      .forEach((key) => affectedPhoneDigits.add(key));

    if (staleIds.length > 0) {
      const { error: cleanupError } = await params.supabaseAdmin
        .from('comm_whatsapp_phone_contacts_cache')
        .delete()
        .eq('channel_id', params.channelId)
        .in('contact_id', staleIds);

      if (cleanupError) {
        const details = [cleanupError.message];
        if (cleanupError.details) details.push(`detalhes: ${cleanupError.details}`);
        if (cleanupError.hint) details.push(`dica: ${cleanupError.hint}`);
        if (cleanupError.code) details.push(`codigo: ${cleanupError.code}`);
        throw new Error(`Erro ao limpar cache obsoleto de contatos do WhatsApp: ${details.join(' | ')}`);
      }
    }
  }

  await refreshChatIdentitiesForPhones({
    supabaseAdmin: params.supabaseAdmin,
    channelId: params.channelId,
    phoneNumbers: Array.from(affectedPhoneDigits),
  });

  await markCacheSyncCompleted({
    supabaseAdmin: params.supabaseAdmin,
    channelId: params.channelId,
    lastSyncedAt: nowIso,
  });
}

async function listCachedContacts(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  query: string;
  page: number;
  pageSize: number;
}) {
  const from = Math.max(0, (params.page - 1) * params.pageSize);
  const to = from + params.pageSize - 1;
  let query = params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .select('*', { count: 'exact' })
    .eq('channel_id', params.channelId)
    .eq('saved', true)
    .order('display_name', { ascending: true })
    .range(from, to);

  const trimmedQuery = params.query.trim();
  if (trimmedQuery) {
    const digits = trimmedQuery.replace(/\D/g, '');
    const filters = [`display_name.ilike.%${trimmedQuery}%`];
    if (digits) {
      filters.push(`phone_number.ilike.%${digits}%`);
      filters.push(`phone_digits.ilike.%${digits}%`);
    }
    query = query.or(filters.join(','));
  }

  const { data, error, count } = await query;

  if (error) {
    throw new Error(`Erro ao listar contatos salvos do WhatsApp: ${error.message}`);
  }

  return {
    contacts: (data ?? []) as SavedContactRow[],
    total: count ?? 0,
  };
}

async function findCachedContactByPhone(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  phoneNumber: string;
}) {
  const phoneLookupKeys = getCommWhatsAppPhoneLookupKeys(params.phoneNumber);
  if (phoneLookupKeys.length === 0) {
    return null;
  }

  const { data, error } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .select('*')
    .eq('channel_id', params.channelId)
    .eq('saved', true)
    .in('phone_digits', phoneLookupKeys)
    .order('manual_override', { ascending: false })
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao localizar contato salvo do WhatsApp: ${error.message}`);
  }

  return (data as SavedContactRow | null | undefined) ?? null;
}

async function lookupCachedContactsByPhones(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  phoneNumbers: string[];
}) {
  const phoneLookupKeys = Array.from(
    new Set(
      params.phoneNumbers
        .flatMap((phoneNumber) => getCommWhatsAppPhoneLookupKeys(phoneNumber))
        .filter(Boolean),
    ),
  );

  if (phoneLookupKeys.length === 0) {
    return [] as SavedContactRow[];
  }

  const { data, error } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .select('*')
    .eq('channel_id', params.channelId)
    .eq('saved', true)
    .in('phone_digits', phoneLookupKeys)
    .order('manual_override', { ascending: false })
    .order('updated_at', { ascending: false })
    .limit(500);

  if (error) {
    throw new Error(`Erro ao localizar contatos salvos do WhatsApp: ${error.message}`);
  }

  return (data ?? []) as SavedContactRow[];
}

async function saveContactToCache(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  phoneNumber: string;
  displayName: string;
}) {
  const nowIso = getNowIso();
  const row = buildManualContactCacheRow({
    channelId: params.channelId,
    phoneNumber: params.phoneNumber,
    displayName: params.displayName,
    nowIso,
  });

  const { error } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .upsert(row, { onConflict: 'channel_id,contact_id' });

  if (error) {
    throw new Error(`Erro ao salvar contato no cache do WhatsApp: ${error.message}`);
  }

  const phoneLookupKeys = getCommWhatsAppPhoneLookupKeys(row.phone_digits);
  const { error: externalDuplicateError } = await params.supabaseAdmin
    .from('comm_whatsapp_phone_contacts_cache')
    .delete()
    .eq('channel_id', params.channelId)
    .eq('saved', true)
    .in('phone_digits', phoneLookupKeys)
    .not('contact_id', 'like', `${MANUAL_CONTACT_ID_PREFIX}%`);

  if (externalDuplicateError) {
    throw new Error(`Erro ao consolidar o contato salvo do WhatsApp: ${externalDuplicateError.message}`);
  }

  await refreshChatIdentitiesForPhones({
    supabaseAdmin: params.supabaseAdmin,
    channelId: params.channelId,
    phoneNumbers: phoneLookupKeys,
  });

  return row;
}

async function resolveLeadStartContext(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  leadId: string;
}) {
  const { data, error } = await params.supabaseAdmin
    .from('leads')
    .select('id, nome_completo, telefone')
    .eq('id', params.leadId)
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao carregar lead do CRM: ${error.message}`);
  }

  if (!data) {
    throw new Error('Lead do CRM nao encontrado para iniciar conversa.');
  }

  return data as { id: string; nome_completo: string; telefone: string };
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
    const body = (await req.json().catch(() => ({}))) as ContactsRequestBody;
    const action = body.action || 'listContacts';
    const serviceActor = await resolveMcpServiceActor(req, supabaseAdmin, serviceRoleKey);
    if (serviceActor.isServiceRole) {
      if (!serviceActor.actorId || !serviceActor.authorized) return new Response(JSON.stringify({ error: 'A conexão interna MCP exige um administrador ativo.' }), { status: 403, headers: jsonHeaders });
    } else {
      const authResult = await authorizeDashboardUser({
        req,
        supabaseUrl,
        supabaseAnonKey,
        supabaseAdmin,
        module: COMM_WHATSAPP_MODULE,
        requiredPermission: action === 'startChat' || action === 'saveContact' || action === 'renameContact' ? 'edit' : 'view',
      });
      if (!authResult.authorized) return new Response(JSON.stringify(authResult.body), { status: authResult.status, headers: jsonHeaders });
    }

    const authHeader = req.headers.get('Authorization') || '';
    const supabaseUser = createClient(supabaseUrl, supabaseAnonKey, {
      global: {
        headers: {
          Authorization: authHeader,
        },
      },
    });

    const settings = await ensureCommWhatsAppSettings(supabaseAdmin);
    const channel = await ensurePrimaryChannel(supabaseAdmin);

    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Integração WhatsApp desabilitada.' }), {
        status: 403,
        headers: jsonHeaders,
      });
    }

    const transport = await readWhatsAppTransport(supabaseAdmin);
    const zapiCredentials = transport.provider === 'zapi' ? getZapiCredentials(transport) : null;
    const zapi = zapiCredentials ? createZapiAdapter(zapiCredentials) : undefined;
    if (transport.provider === 'zapi' && !zapi) throw new WhatsAppTransportError('Configure as credenciais da Z-API.');
    const uazapiCredentials = transport.provider === 'uazapi' ? getUazapiCredentials(Deno.env.get) : null;
    const uazapi = uazapiCredentials && uazapiCredentials.instanceId === transport.instanceId
      ? createUazapiAdapter(uazapiCredentials) : undefined;
    if (transport.provider === 'uazapi' && !uazapi) throw new WhatsAppTransportError('Configure as credenciais da Uazapi.');
    const fetchRemoteContacts = zapi ? () => fetchZapiSavedContacts(zapi) : uazapi?.listSavedContacts;
    if (transport.provider === 'whapi' && !settings.token) {
      return new Response(JSON.stringify({ error: 'Token da Whapi nao configurado.' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const latestSync = await getLatestCacheSync(channel.id, supabaseAdmin);
    if (body.forceSync === true || isContactCacheStale(latestSync) || (fetchRemoteContacts && (!latestSync || latestSync < transport.changedAt))) {
      try {
        await syncContactsToCache({
          supabaseAdmin,
          channelId: channel.id,
          token: settings.token,
          fetchRemoteContacts,
        });
      } catch (syncError) {
        console.error('[comm-whatsapp-contacts] sync ignorado, servindo cache existente:', syncError);
      }
    }

    if (action === 'listContacts') {
      const contacts = await listCachedContacts({
        supabaseAdmin,
        channelId: channel.id,
        query: toTrimmedString(body.query),
        page: Math.max(1, Number(body.page) || 1),
        pageSize: Math.min(100, Math.max(1, Number(body.pageSize) || 50)),
      });

      const hasMore = contacts.total > Math.max(1, Number(body.page) || 1) * Math.min(100, Math.max(1, Number(body.pageSize) || 50));

      return new Response(JSON.stringify({ success: true, contacts: contacts.contacts, total: contacts.total, hasMore }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    if (action === 'lookupContactsByPhones') {
      const phoneNumbers = Array.isArray(body.phoneNumbers)
        ? body.phoneNumbers.map((phoneNumber) => toTrimmedString(phoneNumber)).filter(Boolean).slice(0, 120)
        : [];
      const contacts = await lookupCachedContactsByPhones({
        supabaseAdmin,
        channelId: channel.id,
        phoneNumbers,
      });

      return new Response(JSON.stringify({ success: true, contacts }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    if (action === 'startChat') {
      let phoneNumber = '';
      let savedContactName = '';
      let pushName = '';
      let leadId: string | null = null;

      if (body.source === 'saved_contact') {
        phoneNumber = normalizeCommWhatsAppPhone(body.phoneNumber);
        savedContactName = toTrimmedString(body.displayName);
        const cached = await findCachedContactByPhone({
          supabaseAdmin,
          channelId: channel.id,
          phoneNumber,
        });
        savedContactName = savedContactName || cached?.display_name || '';
      } else if (body.source === 'crm') {
        const lead = await resolveLeadStartContext({
          supabaseAdmin,
          leadId: toTrimmedString(body.leadId),
        });
        phoneNumber = normalizeCommWhatsAppPhone(lead.telefone);
        leadId = lead.id;
        const cached = await findCachedContactByPhone({
          supabaseAdmin,
          channelId: channel.id,
          phoneNumber,
        });
        savedContactName = cached?.display_name || '';
      } else {
        phoneNumber = normalizeCommWhatsAppPhone(body.phoneNumber);
        const cached = await findCachedContactByPhone({
          supabaseAdmin,
          channelId: channel.id,
          phoneNumber,
        });
        savedContactName = cached?.display_name || '';
      }

      if (!phoneNumber) {
        return new Response(JSON.stringify({ error: 'Numero invalido para iniciar conversa.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      const checkedIdentity = fetchRemoteContacts
        ? { exists: await checkWhatsAppContact(phoneNumber, transport), phone: phoneNumber, waId: `${phoneNumber}@s.whatsapp.net` }
        : await checkWhapiContactIdentity({ token: settings.token, contactId: phoneNumber });
      if (checkedIdentity.exists === 'unknown') {
        throw new WhatsAppTransportError('O provedor não confirmou esse número.', false, 503);
      }
      if (checkedIdentity.exists === false || checkedIdentity.exists === 'invalid' || !checkedIdentity.waId) {
        return new Response(JSON.stringify({ error: 'Esse numero nao existe no WhatsApp.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      phoneNumber = checkedIdentity.phone;
      const directChatId = checkedIdentity.waId;
      const verifiedIdentity = fetchRemoteContacts ? null : await resolveVerifiedWhapiDirectIdentity({
        token: settings.token,
        chatId: directChatId,
      }).catch(() => null);

      if (verifiedIdentity?.verified) {
        const { error: reconcileError } = await supabaseAdmin.rpc('comm_whatsapp_reconcile_lid_identifier', {
          p_channel_id: channel.id,
          p_lid_external_chat_id: verifiedIdentity.lidChatId,
          p_phone_external_chat_id: verifiedIdentity.phoneChatId,
          p_mapping_evidence: {
            round_trip_verified: true,
            source: 'comm-whatsapp-contacts',
          },
        });
        if (reconcileError) throw new Error(`Erro ao reconciliar identidade WhatsApp: ${reconcileError.message}`);
      }

      if (!savedContactName && !fetchRemoteContacts) {
        const whapiChatName = await fetchWhapiChatName({ token: settings.token, chatId: directChatId }).catch(() => '');
        const isOwnChannelName = channel.connected_user_name && whapiChatName.trim().toLowerCase() === channel.connected_user_name.trim().toLowerCase();
        if (isValidCommWhatsAppDisplayName(whapiChatName) && !isOwnChannelName) {
          pushName = whapiChatName;
        }
      }

      const { data, error } = await supabaseUser.rpc('comm_whatsapp_open_or_create_chat', {
        p_external_chat_id: directChatId,
        p_phone_number: phoneNumber,
        p_push_name: pushName || null,
        p_saved_contact_name: savedContactName || null,
        p_lead_id: leadId,
      });

      if (error) {
        throw new Error(`Erro ao abrir conversa do WhatsApp: ${error.message}`);
      }

      const rows = Array.isArray(data) ? data : [];
      const chat = rows[0] ?? null;
      if (!chat) {
        throw new Error('Nao foi possivel iniciar a conversa no WhatsApp.');
      }

      if (verifiedIdentity?.reason === 'reverse_mismatch') {
        const dedupeKey = `reverse:${channel.id}:${verifiedIdentity.lidChatId || directChatId}:${verifiedIdentity.phoneChatId || directChatId}`;
        const { error: conflictError } = await supabaseAdmin
          .from('comm_whatsapp_identity_conflicts')
          .upsert({
            dedupe_key: dedupeKey,
            channel_id: channel.id,
            chat_id: chat.id,
            conflict_type: 'reverse_mapping_conflict',
            status: 'open',
            details: {
              observed_chat_id: directChatId,
              lid_chat_id: verifiedIdentity.lidChatId || null,
              phone_chat_id: verifiedIdentity.phoneChatId || null,
              source: 'comm-whatsapp-contacts',
            },
            updated_at: getNowIso(),
            resolved_at: null,
            resolved_by: null,
          }, { onConflict: 'dedupe_key' });
        if (conflictError) throw new Error(`Erro ao registrar conflito de identidade: ${conflictError.message}`);

        const { error: flagError } = await supabaseAdmin
          .from('comm_whatsapp_chats')
          .update({ identity_conflict: true, updated_at: getNowIso() })
          .eq('id', chat.id);
        if (flagError) throw new Error(`Erro ao sinalizar conflito de identidade: ${flagError.message}`);
      }

      return new Response(JSON.stringify({ success: true, chat }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    if (action === 'saveContact') {
      const phoneNumber = normalizeCommWhatsAppPhone(body.phoneNumber);
      const displayName = toTrimmedString(body.displayName);

      if (!phoneNumber) {
        return new Response(JSON.stringify({ error: 'Numero invalido para salvar o contato.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      if (!displayName) {
        return new Response(JSON.stringify({ error: 'Informe um nome para salvar o contato.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      try {
        if (zapi) {
          await runZapiMutation(supabaseAdmin, transport, channel.phone_number, async (adapter) => {
            const [firstName, ...lastName] = displayName.split(/\s+/);
            const result = zapiRecord(await adapter.request('contacts/add', {
              body: [{ phone: phoneNumber, firstName, lastName: lastName.join(' ') }],
            }));
            if (result.success !== true || (Array.isArray(result.errors) && result.errors.length)) {
              throw new WhatsAppTransportError('A Z-API não confirmou o cadastro do contato.');
            }
            return Response.json({ success: true });
          });
        } else if (uazapi) {
          await withWhatsAppOperation(supabaseAdmin, transport, async () => {
            await verifyConnectedNumber(uazapi, channel.phone_number);
            await uazapi.saveContact(phoneNumber, displayName);
          });
        } else {
          await withWhatsAppOperation(supabaseAdmin, transport, () =>
            addWhapiContact({ token: settings.token, phone: phoneNumber, name: displayName }));
        }
      } catch {
        return new Response(JSON.stringify({ error: 'O serviço de WhatsApp não confirmou o cadastro do contato. Verifique o número.' }), {
          status: 502,
          headers: jsonHeaders,
        });
      }

      const savedContact = await saveContactToCache({
        supabaseAdmin,
        channelId: channel.id,
        phoneNumber,
        displayName,
      });

      try {
        await syncContactsToCache({ supabaseAdmin, channelId: channel.id, token: settings.token, fetchRemoteContacts });
      } catch {
        console.warn('[comm-whatsapp-contacts] sync apos salvar contato ignorado, servindo cache existente');
      }

      return new Response(JSON.stringify({ success: true, contact: savedContact }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    if (action === 'renameContact') {
      if (fetchRemoteContacts) throw new WhatsAppTransportError('Renomear na agenda do aparelho não está disponível no provedor ativo.', false, 422);
      const phoneNumber = normalizeCommWhatsAppPhone(body.phoneNumber);
      const displayName = toTrimmedString(body.displayName);

      if (!phoneNumber) {
        return new Response(JSON.stringify({ error: 'Numero invalido para renomear o contato.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      if (!displayName) {
        return new Response(JSON.stringify({ error: 'Informe um nome para renomear o contato.' }), {
          status: 400,
          headers: jsonHeaders,
        });
      }

      try {
        await withWhatsAppOperation(supabaseAdmin, transport, () =>
          editWhapiContact({ token: settings.token, phone: phoneNumber, name: displayName }));
      } catch {
        return new Response(JSON.stringify({ error: 'Falha ao renomear contato na Whapi. Verifique se o numero ja esta salvo.' }), {
          status: 502,
          headers: jsonHeaders,
        });
      }

      const savedContact = await saveContactToCache({
        supabaseAdmin,
        channelId: channel.id,
        phoneNumber,
        displayName,
      });

      try {
        await syncContactsToCache({ supabaseAdmin, channelId: channel.id, token: settings.token, fetchRemoteContacts });
      } catch {
        console.warn('[comm-whatsapp-contacts] sync apos renomear contato ignorado, servindo cache existente');
      }

      return new Response(JSON.stringify({ success: true, contact: savedContact }), {
        status: 200,
        headers: jsonHeaders,
      });
    }

    return new Response(JSON.stringify({ error: 'Acao invalida.' }), {
      status: 400,
      headers: jsonHeaders,
    });
  } catch (error) {
    console.error('[comm-whatsapp-contacts] erro inesperado', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno ao processar contatos do WhatsApp.' }),
      {
        status: error instanceof WhatsAppTransportError ? error.status : 500,
        headers: jsonHeaders,
      },
    );
  }
});
