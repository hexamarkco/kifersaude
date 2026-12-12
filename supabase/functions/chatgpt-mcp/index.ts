import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { authenticateOAuthAccessToken, getMcpOAuthChallenge, handleOAuthRoute } from './oauth.ts';
import { executeMcpCommercialReadAction, executeMcpWriteAction } from './write-actions.ts';
import { productionHeaders, requiresProductionOperator, validateProductionOperator, withProductionOperator } from './production-operator.ts';
import { MCP_LEAD_ADMIN_TOOL_NAMES } from './lead-admin-actions.ts';
import { MCP_OPPORTUNITY_TOOLS, MCP_OPPORTUNITY_WRITE_TOOL_NAMES } from './opportunity-actions.ts';
import { MCP_CONTRACT_TOOLS, MCP_CONTRACT_WRITE_TOOL_NAMES } from './contract-actions.ts';
import { MCP_CONTRACT_HOLDER_IMPORT_TOOLS, MCP_CONTRACT_HOLDER_IMPORT_WRITE_TOOL_NAMES } from './contract-holder-import-actions.ts';
import { MCP_CONTRACT_DEPENDENT_IMPORT_TOOLS, MCP_CONTRACT_DEPENDENT_IMPORT_WRITE_TOOL_NAMES } from './contract-dependent-import-actions.ts';
import { MCP_CONTRACT_DOCUMENT_TOOLS, MCP_CONTRACT_DOCUMENT_TOOL_NAMES } from './contract-document-actions.ts';
import { MCP_CONTACT_PERMISSION_TOOLS, MCP_CONTACT_PERMISSION_READ_TOOL_NAMES, MCP_CONTACT_PERMISSION_WRITE_TOOL_NAMES } from './contact-permission-actions.ts';
import { MCP_INBOX_TOOLS, MCP_INBOX_WRITE_TOOL_NAMES } from './inbox-actions.ts';
import { MCP_WHATSAPP_MEDIA_READ_TOOL, MCP_WHATSAPP_MEDIA_READ_TOOL_NAMES } from './media-read-action.ts';
import { executeMcpPublicContentAction, MCP_PUBLIC_CONTENT_READ_TOOL_NAMES, MCP_PUBLIC_CONTENT_TOOLS, MCP_PUBLIC_CONTENT_WRITE_TOOL_NAMES } from './public-content-actions.ts';
import { executeMcpAnalyticsReadAction, MCP_ANALYTICS_READ_TOOL_NAMES, MCP_ANALYTICS_TOOLS, MCP_ANALYTICS_WRITE_TOOL_NAMES } from './analytics-actions.ts';
import { CONFIGURATION_CATEGORIES, executeMcpConfigAdminReadAction, MCP_CONFIG_ADMIN_READ_TOOL_NAMES, MCP_CONFIG_ADMIN_TOOLS, MCP_CONFIG_ADMIN_WRITE_TOOL_NAMES } from './config-admin-actions.ts';
import { executeMcpAiConfigReadAction, MCP_AI_CONFIG_READ_TOOL_NAMES, MCP_AI_CONFIG_TOOLS, MCP_AI_CONFIG_WRITE_TOOL_NAMES } from './ai-config-actions.ts';
import { executeMcpUserAccessReadAction, MCP_USER_ACCESS_READ_TOOL_NAMES, MCP_USER_ACCESS_TOOLS, MCP_USER_ACCESS_WRITE_TOOL_NAMES } from './user-access-actions.ts';
import { executeMcpAiSandboxReadAction, MCP_AI_SANDBOX_READ_TOOL_NAMES, MCP_AI_SANDBOX_TOOLS, MCP_AI_SANDBOX_WRITE_TOOL_NAMES } from './ai-sandbox-actions.ts';
import { executeMcpWhatsAppAdminReadAction, MCP_WHATSAPP_ADMIN_READ_TOOL_NAMES, MCP_WHATSAPP_ADMIN_TOOLS, MCP_WHATSAPP_ADMIN_WRITE_TOOL_NAMES } from './whatsapp-admin-actions.ts';
import { MCP_WHATSAPP_MESSAGE_TOOLS, MCP_WHATSAPP_MESSAGE_WRITE_TOOL_NAMES } from './whatsapp-message-actions.ts';
import { executeMcpWhatsAppAiReadAction, MCP_WHATSAPP_AI_READ_TOOL_NAMES, MCP_WHATSAPP_AI_TOOLS, MCP_WHATSAPP_AI_WRITE_TOOL_NAMES } from './whatsapp-ai-actions.ts';
import { executeMcpWhatsAppContactReadAction, MCP_WHATSAPP_CONTACT_READ_TOOL_NAMES, MCP_WHATSAPP_CONTACT_TOOLS, MCP_WHATSAPP_CONTACT_WRITE_TOOL_NAMES } from './whatsapp-contact-actions.ts';
import { executeMcpWhatsAppQuickReplyReadAction, MCP_WHATSAPP_QUICK_REPLY_READ_TOOL_NAMES, MCP_WHATSAPP_QUICK_REPLY_TOOLS, MCP_WHATSAPP_QUICK_REPLY_WRITE_TOOL_NAMES } from './whatsapp-quick-reply-actions.ts';
import { executeMcpTrackingConfigReadAction, MCP_TRACKING_CONFIG_READ_TOOL_NAMES, MCP_TRACKING_CONFIG_TOOLS, MCP_TRACKING_CONFIG_WRITE_TOOL_NAMES } from './tracking-config-actions.ts';
import { MCP_IDENTITY_CONFLICT_TOOLS, MCP_IDENTITY_CONFLICT_WRITE_TOOL_NAMES } from './identity-conflict-actions.ts';
import { campaignReadAuditSummary, executeMcpWhatsAppCampaignReadAction, MCP_WHATSAPP_CAMPAIGN_READ_TOOL_NAMES, MCP_WHATSAPP_CAMPAIGN_TOOLS, MCP_WHATSAPP_CAMPAIGN_WRITE_TOOL_NAMES } from './whatsapp-campaign-actions.ts';
import { executeMcpCampaignExtendedRead, MCP_CAMPAIGN_EXT_READ_NAMES, MCP_CAMPAIGN_EXT_TOOLS, MCP_CAMPAIGN_EXT_WRITE_NAMES } from './campaign-coverage-actions.ts';
import { executeMcpFlowTemplateRead, MCP_FLOW_TEMPLATE_READ_NAMES, MCP_FLOW_TEMPLATE_TOOLS, MCP_FLOW_TEMPLATE_WRITE_NAMES } from './flow-template-actions.ts';
import { mcpAdminAuthorizationError, mcpWriteAuthorizationError } from './authorization.ts';
import { toMcpToolResult } from './tool-result.ts';
import { executeMcpListLeads, MCP_LIST_LEADS_TOOL } from './list-leads.ts';
import { getMcpConnectionAccess, getMcpDiscoverableTools, getMcpToolScopeError, MCP_CONNECTION_ACCESS_TOOL, MCP_FULL_ACCESS_SCOPES } from './oauth-tool-access.ts';
import { executeMcpAgendaReadAction, MCP_AGENDA_TOOLS, MCP_AGENDA_WRITE_TOOL_NAMES } from './agenda-actions.ts';
import { attachMcpOAuthSecuritySchemes, getMcpPrompt, MCP_PROMPTS, MCP_RESOURCES, readMcpResource, type McpToolDescriptor } from './mcp-discovery.ts';

/**
 * Endpoint MCP remoto para consultas no Kifer Saude.
 *
 * Nao aceita SQL, RPC arbitraria ou escrita generica. As poucas acoes de
 * escrita sao ferramentas comerciais fechadas, auditadas e explicitamente
 * declaradas abaixo.
 */

const MCP_PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;
const SCHEDULED_MEDIA_REFERENCE_SCHEMA = {
  type: 'object',
  required: ['storage_path', 'message_type', 'mime_type', 'file_name'],
  additionalProperties: false,
  properties: {
    storage_path: { type: 'string', description: 'Referência opaca retornada por kifer_upload_scheduled_whatsapp_media; nunca informe URL ou caminho inventado.' },
    message_type: { type: 'string', enum: ['image', 'video', 'document', 'audio'] },
    mime_type: { type: 'string', maxLength: 160 },
    file_name: { type: 'string', maxLength: 255 },
  },
} as const;
const MCP_MEDIA_MIME_TYPES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'video/mp4', 'video/webm', 'video/quicktime',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4',
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'text/csv',
] as const;

const SCHEDULED_SEQUENCE_ACTION_SCHEMA = {
  oneOf: [
    {
      type: 'object', required: ['type'], additionalProperties: false,
      properties: { type: { const: 'update_status' }, status_id: { type: 'string' }, status_name: { type: 'string', minLength: 1, maxLength: 160 } },
    },
    {
      type: 'object', required: ['type'], additionalProperties: false,
      properties: { type: { const: 'complete_reminder' }, reminder_id: { type: 'string' } },
    },
    {
      type: 'object', required: ['type', 'title'], additionalProperties: false,
      properties: {
        type: { const: 'create_reminder' },
        title: { type: 'string', minLength: 1, maxLength: 160 },
        description: { type: 'string', maxLength: 4000 },
        due_seconds: { type: 'integer', minimum: 0, maximum: 31622400, default: 0 },
        priority: { type: 'string', enum: ['baixa', 'normal', 'alta'], default: 'normal' },
      },
    },
    {
      type: 'object', required: ['type'], additionalProperties: false,
      properties: { type: { const: 'cancel_sequence' } },
    },
  ],
} as const;

const SCHEDULED_SEQUENCE_STEP_SCHEMA = {
  type: 'object', required: ['delay_seconds'], additionalProperties: false,
  properties: {
    delay_seconds: { type: 'integer', minimum: 0, maximum: 31622400, description: 'Atraso em segundos em relação à etapa anterior; a primeira etapa deve ser zero.' },
    message: { type: 'string', maxLength: 4096, description: 'Texto literal opcional; preserve --- e quebras de linha.' },
    media: SCHEDULED_MEDIA_REFERENCE_SCHEMA,
    reminder_id: { type: 'string', description: 'Lembrete usado por complete_reminder quando a ação não informa outro ID.' },
    actions: { type: 'array', maxItems: 10, items: SCHEDULED_SEQUENCE_ACTION_SCHEMA },
  },
} as const;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'Mcp-Protocol-Version',
};

const jsonHeaders = {
  ...corsHeaders,
  'Content-Type': 'application/json; charset=utf-8',
  'Mcp-Protocol-Version': MCP_PROTOCOL_VERSION,
  'Cache-Control': 'no-store',
};

// Dados operacionais e historicos. Credenciais, configuracoes de integracao,
// payloads brutos de webhook e artefatos internos ficam deliberadamente fora.
const READABLE_TABLES = [
  'lead_origens',
  'lead_status_config',
  'lead_tipos_contratacao',
  'operadoras',
  'produtos_planos',
  'contract_abrangencias',
  'contract_acomodacoes',
  'contract_carencias',
  'contract_modalidades',
  'contract_status_config',
  'blog_posts',
  'public_link_page_settings',
  'public_link_items',
] as const;

const READABLE_TABLE_SET = new Set<string>(READABLE_TABLES);
const FILTER_OPERATORS = new Set(['eq', 'neq', 'ilike', 'like', 'gt', 'gte', 'lt', 'lte', 'is', 'in']);
const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

type RecordFilter = {
  field?: unknown;
  operator?: unknown;
  value?: unknown;
};

type ReadableQueryResult = {
  data: unknown;
  error: { message: string } | null;
  count: number | null;
};

type ReadableQuery = {
  eq: (field: string, value: unknown) => ReadableQuery;
  neq: (field: string, value: unknown) => ReadableQuery;
  ilike: (field: string, value: unknown) => ReadableQuery;
  like: (field: string, value: unknown) => ReadableQuery;
  gt: (field: string, value: unknown) => ReadableQuery;
  gte: (field: string, value: unknown) => ReadableQuery;
  lt: (field: string, value: unknown) => ReadableQuery;
  lte: (field: string, value: unknown) => ReadableQuery;
  is: (field: string, value: boolean | null) => ReadableQuery;
  in: (field: string, values: string[]) => ReadableQuery;
  order: (field: string, options: { ascending: boolean; nullsFirst: boolean }) => {
    range: (from: number, to: number) => Promise<ReadableQueryResult>;
  };
};

const errorResponse = (id: JsonRpcRequest['id'], code: number, message: string, data?: unknown) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } }), {
    status: 200,
    headers: jsonHeaders,
  });

const resultResponse = (id: JsonRpcRequest['id'], result: unknown) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }), { status: 200, headers: jsonHeaders });

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const positiveInt = (value: unknown, fallback: number, maximum: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(1, Math.floor(parsed)));
};

const isSafeIdentifier = (value: string): boolean => SAFE_IDENTIFIER.test(value);

const getBearerToken = (request: Request): string => {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || '';
};

const equalTokens = (received: string, expected: string): boolean => {
  if (!received || !expected || received.length !== expected.length) return false;
  let result = 0;
  for (let index = 0; index < received.length; index += 1) {
    result |= received.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return result === 0;
};

const toToolResult = toMcpToolResult;

const getSupabaseAdmin = (): SupabaseClient => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Configuracao Supabase ausente.');
  return createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
};

const assertReadableTable = (value: unknown): string => {
  const table = text(value);
  if (!READABLE_TABLE_SET.has(table)) {
    throw new Error('Recurso nao permitido para consulta. Use kifer_list_resources para ver os recursos disponiveis.');
  }
  return table;
};

async function writeAuditLog(params: {
  supabase: SupabaseClient;
  toolName: string;
  actor?: string;
  resourceName?: string | null;
  requestSummary?: Record<string, unknown>;
}) {
  const actor = params.actor || text(Deno.env.get('KIFER_MCP_ACTOR')) || 'chatgpt-mcp-admin';
  const { error } = await params.supabase.from('chatgpt_mcp_audit_log').insert({
    actor,
    tool_name: params.toolName,
    resource_name: params.resourceName || null,
    request_summary: params.requestSummary || {},
  });
  if (error) console.error('[chatgpt-mcp] falha ao registrar auditoria:', error.message);
}

async function listRecords(supabase: SupabaseClient, params: Record<string, unknown>) {
  const table = assertReadableTable(params.table);
  const page = positiveInt(params.page, 1, 10_000);
  const pageSize = positiveInt(params.page_size, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const orderBy = text(params.order_by) || 'created_at';
  const ascending = params.ascending === true;

  if (!isSafeIdentifier(orderBy)) throw new Error('Campo de ordenacao invalido.');

  let query = supabase.from(table).select('*', { count: 'exact' }) as unknown as ReadableQuery;
  const filters = Array.isArray(params.filters) ? (params.filters as RecordFilter[]).slice(0, 12) : [];

  for (const filter of filters) {
    const field = text(filter.field);
    const operator = text(filter.operator) || 'eq';
    if (!isSafeIdentifier(field) || !FILTER_OPERATORS.has(operator)) {
      throw new Error('Filtro invalido. Campos e operadores sao estritamente validados.');
    }

    if (operator === 'in') {
      const values = Array.isArray(filter.value) ? filter.value.map(String).slice(0, 100) : [];
      if (values.length === 0) throw new Error('O operador in requer uma lista de valores.');
      query = query.in(field, values);
    } else if (operator === 'is') {
      const value = filter.value === null || filter.value === 'null' ? null : Boolean(filter.value);
      query = query.is(field, value);
    } else {
      switch (operator) {
        case 'eq':
          query = query.eq(field, filter.value);
          break;
        case 'neq':
          query = query.neq(field, filter.value);
          break;
        case 'ilike':
          query = query.ilike(field, filter.value);
          break;
        case 'like':
          query = query.like(field, filter.value);
          break;
        case 'gt':
          query = query.gt(field, filter.value);
          break;
        case 'gte':
          query = query.gte(field, filter.value);
          break;
        case 'lt':
          query = query.lt(field, filter.value);
          break;
        case 'lte':
          query = query.lte(field, filter.value);
          break;
        default:
          throw new Error('Filtro invalido. Operador nao suportado.');
      }
    }
  }

  const from = (page - 1) * pageSize;
  const { data, error, count } = await query.order(orderBy, { ascending, nullsFirst: false }).range(from, from + pageSize - 1);
  if (error) throw new Error(`Falha ao consultar ${table}: ${error.message}`);

  return {
    table,
    page,
    page_size: pageSize,
    total: count ?? null,
    has_more: count === null ? data.length === pageSize : from + data.length < count,
    records: data,
  };
}

async function getRecord(supabase: SupabaseClient, params: Record<string, unknown>) {
  const table = assertReadableTable(params.table);
  const id = text(params.id);
  if (!id) throw new Error('Informe o id do registro.');
  const { data, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(`Falha ao consultar ${table}: ${error.message}`);
  return { table, record: data };
}

async function searchOperationalData(supabase: SupabaseClient, params: Record<string, unknown>) {
  const query = text(params.query);
  if (query.length < 2) throw new Error('A busca deve ter pelo menos 2 caracteres.');
  const limit = positiveInt(params.limit, 20, 50);
  const pattern = `%${query.replace(/[%_]/g, '\\$&')}%`;

  const [leadByName, leadByPhone, leadByEmail, chatsByName, chatsByPhone] = await Promise.all([
    supabase.from('leads').select('id,nome_completo,telefone,email,status,cidade,responsavel_id,updated_at').ilike('nome_completo', pattern).limit(limit),
    supabase.from('leads').select('id,nome_completo,telefone,email,status,cidade,responsavel_id,updated_at').ilike('telefone', pattern).limit(limit),
    supabase.from('leads').select('id,nome_completo,telefone,email,status,cidade,responsavel_id,updated_at').ilike('email', pattern).limit(limit),
    supabase.from('comm_whatsapp_chats').select('id,lead_id,display_name,phone_number,last_message_text,last_message_at,unread_count,status').is('deleted_at', null).is('merged_into_chat_id', null).ilike('display_name', pattern).limit(limit),
    supabase.from('comm_whatsapp_chats').select('id,lead_id,display_name,phone_number,last_message_text,last_message_at,unread_count,status').is('deleted_at', null).is('merged_into_chat_id', null).ilike('phone_number', pattern).limit(limit),
  ]);

  const firstError = [leadByName, leadByPhone, leadByEmail, chatsByName, chatsByPhone].find((result) => result.error)?.error;
  if (firstError) throw new Error(`Falha na busca: ${firstError.message}`);

  const uniqueById = <T extends { id: string }>(rows: T[]) => Array.from(new Map(rows.map((row) => [row.id, row])).values());
  return {
    query,
    leads: uniqueById([...(leadByName.data || []), ...(leadByPhone.data || []), ...(leadByEmail.data || [])]).slice(0, limit),
    whatsapp_chats: uniqueById([...(chatsByName.data || []), ...(chatsByPhone.data || [])]).slice(0, limit),
  };
}

async function getLead360(supabase: SupabaseClient, params: Record<string, unknown>, actorId: string) {
  const leadId = text(params.lead_id);
  if (!leadId) throw new Error('Informe lead_id.');
  if (!UUID.test(actorId)) throw new Error('OAuth admin obrigatório para consultar oportunidades do lead.');

  const [lead, contracts, interactions, reminders, chats, statusHistory, jobs, opportunities] = await Promise.all([
    supabase.from('leads').select('*').eq('id', leadId).maybeSingle(),
    supabase.from('contracts').select('id,lead_id,codigo_contrato,status,modalidade,operadora,produto_plano,abrangencia,acomodacao,data_inicio,data_renovacao,vidas,mensalidade_total,comissao_prevista,responsavel,updated_at').eq('lead_id', leadId).order('updated_at', { ascending: false }).limit(20),
    supabase.from('interactions').select('*').eq('lead_id', leadId).order('data_interacao', { ascending: false }).limit(30),
    supabase.from('reminders').select('*').eq('lead_id', leadId).order('data_lembrete', { ascending: true }).limit(30),
    supabase.from('comm_whatsapp_chats').select('*').eq('lead_id', leadId).is('deleted_at', null).is('merged_into_chat_id', null).order('last_message_at', { ascending: false }).limit(10),
    supabase.from('lead_status_history').select('*').eq('lead_id', leadId).order('created_at', { ascending: false }).limit(30),
    supabase.from('auto_contact_flow_jobs').select('*').eq('lead_id', leadId).order('created_at', { ascending: false }).limit(20),
    supabase.rpc('mcp_get_opportunities_for_leads', { p_actor_user_id: actorId, p_lead_ids: [leadId] }),
  ]);

  const firstError = [lead, contracts, interactions, reminders, chats, statusHistory, jobs, opportunities].find((result) => result.error)?.error;
  if (firstError) throw new Error(`Falha ao carregar contexto do lead: ${firstError.message}`);
  const opportunityData = opportunities.data as { opportunities?: unknown[]; opportunities_truncated?: boolean } | null;
  return {
    lead: lead.data,
    contracts: contracts.data || [],
    interactions: interactions.data || [],
    reminders: reminders.data || [],
    whatsapp_chats: chats.data || [],
    status_history: statusHistory.data || [],
    automation_jobs: jobs.data || [],
    opportunities: opportunityData?.opportunities ?? [],
    opportunities_truncated: opportunityData?.opportunities_truncated ?? false,
  };
}

async function getChatTranscript(supabase: SupabaseClient, params: Record<string, unknown>) {
  const chatId = text(params.chat_id);
  if (!chatId) throw new Error('Informe chat_id.');
  const page = positiveInt(params.page, 1, 10_000);
  const pageSize = positiveInt(params.page_size, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const from = (page - 1) * pageSize;

  const [chat, messages] = await Promise.all([
    supabase.from('comm_whatsapp_chats').select('*').eq('id', chatId).maybeSingle(),
    supabase
      .from('comm_whatsapp_messages')
      .select('*', { count: 'exact' })
      .eq('chat_id', chatId)
      .order('message_at', { ascending: true })
      .range(from, from + pageSize - 1),
  ]);
  if (chat.error || messages.error) throw new Error(`Falha ao carregar conversa: ${chat.error?.message || messages.error?.message}`);
  return {
    chat: chat.data,
    page,
    page_size: pageSize,
    total_messages: messages.count ?? null,
    messages: messages.data || [],
  };
}

async function getOperationalOverview(supabase: SupabaseClient) {
  const [leads, contracts, chats, unreadChats, pendingJobs, failedRuns, latestRuns] = await Promise.all([
    supabase.from('leads').select('*', { count: 'exact', head: true }),
    supabase.from('contracts').select('*', { count: 'exact', head: true }),
    supabase.from('comm_whatsapp_chats').select('*', { count: 'exact', head: true }).is('deleted_at', null),
    supabase.from('comm_whatsapp_chats').select('*', { count: 'exact', head: true }).gt('unread_count', 0).is('deleted_at', null),
    supabase.from('auto_contact_flow_jobs').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
    supabase.from('automation_run_log').select('*', { count: 'exact', head: true }).neq('status', 'ok'),
    supabase.from('automation_run_log').select('*').order('run_at', { ascending: false }).limit(10),
  ]);
  const firstError = [leads, contracts, chats, unreadChats, pendingJobs, failedRuns, latestRuns].find((result) => result.error)?.error;
  if (firstError) throw new Error(`Falha ao carregar resumo: ${firstError.message}`);
  return {
    counts: {
      leads: leads.count ?? 0,
      contracts: contracts.count ?? 0,
      whatsapp_chats: chats.count ?? 0,
      chats_with_unread: unreadChats.count ?? 0,
      pending_automation_jobs: pendingJobs.count ?? 0,
      non_ok_automation_runs: failedRuns.count ?? 0,
    },
    latest_automation_runs: latestRuns.data || [],
  };
}

const FLOW_MESSAGE_ITEM_SCHEMA = {
  anyOf: [
    { type: 'object', required: ['template_id'], additionalProperties: false, properties: { template_id: { type: 'string', minLength: 1, maxLength: 160 } } },
    { type: 'object', required: ['templateId'], additionalProperties: false, properties: { templateId: { type: 'string', minLength: 1, maxLength: 160 } } },
    { type: 'object', required: ['custom'], additionalProperties: false, properties: { custom: { type: 'object', required: ['type', 'text'], additionalProperties: false, properties: { type: { type: 'string', enum: ['text'] }, text: { type: 'string', minLength: 1, maxLength: 4096 } } } } },
    { type: 'object', required: ['ai'], additionalProperties: false, properties: { ai: { type: 'object', required: ['instruction'], additionalProperties: false, properties: { instruction: { type: 'string', minLength: 1, maxLength: 4000 } } } } },
  ],
} as const;

const FLOW_MESSAGE_ITEMS_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 20,
  items: FLOW_MESSAGE_ITEM_SCHEMA,
} as const;

const FLOW_MESSAGE_VARIATIONS_SCHEMA = {
  type: 'array', minItems: 0, maxItems: 20,
  items: {
    type: 'object', required: ['id','messages'], additionalProperties: false,
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
      messages: FLOW_MESSAGE_ITEMS_SCHEMA,
    },
  },
} as const;

const commercialTools = [
  { name: 'kifer_bulk_cancel_automation_jobs', description: 'Cancela logicamente até 100 jobs pendentes que correspondam a filtros fechados. Nunca exclui histórico. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', additionalProperties: false, properties: { flow_id: { type: 'string', maxLength: 160 }, status: { type: 'string', maxLength: 32 }, step_id: { type: 'string', maxLength: 160 }, scheduled_before: { type: 'string', format: 'date-time' }, scheduled_after: { type: 'string', format: 'date-time' }, observacao: { type: 'string', maxLength: 4000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_create_followup_flow', description: 'Cria um fluxo comercial de follow-up vazio, com gatilho e janela operacional fechados. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['nome', 'ativo', 'trigger_type', 'trigger_statuses', 'trigger_duration_hours', 'start_hour', 'end_hour', 'allowed_weekdays', 'daily_send_limit'], additionalProperties: false, properties: { nome: { type: 'string', minLength: 1, maxLength: 160 }, ativo: { type: 'boolean' }, trigger_type: { type: 'string', enum: ['lead_created', 'status_changed', 'status_duration', 'inactivity_duration'] }, trigger_statuses: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 160 } }, trigger_duration_hours: { type: 'integer', minimum: 0, maximum: 8760 }, start_hour: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, end_hour: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, allowed_weekdays: { type: 'array', minItems: 1, maxItems: 7, items: { type: 'integer', minimum: 0, maximum: 6 } }, daily_send_limit: { type: ['integer', 'null'], minimum: 1, maximum: 1000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_create_followup_step', description: 'Adiciona uma etapa comercial segura a um fluxo existente. Em send_message, aceita texto customizado, um template ou messages com itens ordenados de template, custom e IA; a instrução IA é obrigatória e a geração ocorre somente no envio. Altera dados reais.', inputSchema: { type: 'object', required: ['flow_id', 'ordem', 'action_type', 'delay_value', 'delay_unit', 'enabled', 'action_config'], additionalProperties: false, properties: { flow_id: { type: 'string', maxLength: 160 }, ordem: { type: 'integer', minimum: 0, maximum: 100 }, action_type: { type: 'string', enum: ['send_message', 'update_status', 'create_task', 'activate_autonomous_service'] }, delay_value: { type: 'integer', minimum: 0, maximum: 3650 }, delay_unit: { type: 'string', enum: ['seconds', 'minutes', 'hours', 'days'] }, enabled: { type: 'boolean' }, action_config: { type: 'object', additionalProperties: false, properties: { message: { type: 'string', maxLength: 4096, description: 'Atalho para uma mensagem customizada.' }, messages: FLOW_MESSAGE_ITEMS_SCHEMA, message_variations: FLOW_MESSAGE_VARIATIONS_SCHEMA, message_source: { type: 'string', enum: ['template', 'custom', 'ai'] }, template_id: { type: 'string', minLength: 1, maxLength: 160 }, ai_instruction: { type: 'string', minLength: 1, maxLength: 4000 }, status: { type: 'string', maxLength: 160 }, title: { type: 'string', maxLength: 160 }, description: { type: 'string', maxLength: 4000 }, priority: { type: 'string', enum: ['baixa', 'normal', 'alta'] }, due_hours: { type: 'integer', minimum: 0, maximum: 8760 } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_followup_step_message', description: 'Altera uma única mensagem de uma etapa send_message existente. Por padrão troca o texto customizado; use message_source=template com template_id ou message_source=ai com ai_instruction para alterar a origem. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id', 'step_id'], additionalProperties: false, properties: { flow_id: { type: 'string', maxLength: 160 }, step_id: { type: 'string', maxLength: 160 }, message: { type: 'string', minLength: 1, maxLength: 4096 }, message_source: { type: 'string', enum: ['template', 'custom', 'ai'] }, template_id: { type: 'string', minLength: 1, maxLength: 160 }, ai_instruction: { type: 'string', minLength: 1, maxLength: 4000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_followup_step_variations', description: 'Substitui todas as variações alternativas de uma etapa de Fluxos; preserva a lista principal. Exige expected_updated_at da configuração e bloqueia alterações com jobs pendentes/processando. Cada variação contém balões separados de texto, template ou IA. Não envia mensagens.', inputSchema: { type:'object', required:['flow_id','step_id','expected_updated_at','variations'], additionalProperties:false, properties: { flow_id:{type:'string',minLength:1,maxLength:160}, step_id:{type:'string',minLength:1,maxLength:160}, expected_updated_at:{type:'string',format:'date-time'}, variations:FLOW_MESSAGE_VARIATIONS_SCHEMA } }, annotations: { readOnlyHint:false, destructiveHint:false,openWorldHint:false } },
  { name: 'kifer_update_followup_step_messages', description: 'Substitui a lista completa e ordenada de mensagens de uma etapa send_message. Aceita itens template, custom e IA; não envia mensagens nem gera IA nesta operação. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id', 'step_id', 'messages'], additionalProperties: false, properties: { flow_id: { type: 'string', maxLength: 160 }, step_id: { type: 'string', maxLength: 160 }, messages: FLOW_MESSAGE_ITEMS_SCHEMA } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_delete_followup_step', description: 'Remove uma etapa de um fluxo de follow-up. Bloqueia a operação quando há jobs pendentes ou em processamento para o fluxo. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id', 'step_id'], additionalProperties: false, properties: { flow_id: { type: 'string', minLength: 1, maxLength: 160 }, step_id: { type: 'string', minLength: 1, maxLength: 160 } } }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } },
  { name: 'kifer_reorder_followup_steps', description: 'Reordena todas as etapas existentes de um fluxo. step_ids deve incluir cada etapa exatamente uma vez; bloqueia a operação com jobs pendentes ou em processamento. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id', 'step_ids'], additionalProperties: false, properties: { flow_id: { type: 'string', minLength: 1, maxLength: 160 }, step_ids: { type: 'array', maxItems: 101, items: { type: 'string', minLength: 1, maxLength: 160 } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_clone_followup_flow', description: 'Clona um fluxo e suas etapas com novos identificadores, permitindo somente sobrescrever gatilho, horários, limite diário e ativação. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['source_flow_id', 'overrides'], additionalProperties: false, properties: { source_flow_id: { type: 'string', maxLength: 160 }, overrides: { type: 'object', required: ['nome'], additionalProperties: false, properties: { nome: { type: 'string', minLength: 1, maxLength: 160 }, ativo: { type: 'boolean' }, trigger_type: { type: 'string', enum: ['lead_created', 'status_changed', 'status_duration', 'inactivity_duration'] }, trigger_statuses: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 160 } }, trigger_duration_hours: { type: 'integer', minimum: 0, maximum: 8760 }, start_hour: { type: 'string' }, end_hour: { type: 'string' }, allowed_weekdays: { type: 'array', minItems: 1, maxItems: 7, items: { type: 'integer', minimum: 0, maximum: 6 } }, daily_send_limit: { type: ['integer', 'null'], minimum: 1, maximum: 1000 } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_list_automation_jobs', description: 'Lista jobs de automação com filtros fechados, paginação e ordenação segura. É somente leitura.', inputSchema: { type: 'object', additionalProperties: false, properties: { status: { type: 'string' }, tipo: { type: 'string' }, lead_id: { type: 'string' }, flow_id: { type: 'string' }, data_inicial: { type: 'string', format: 'date-time' }, data_final: { type: 'string', format: 'date-time' }, erro: { type: 'boolean' }, page: { type: 'integer', minimum: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 50 }, order_by: { type: 'string', enum: ['scheduled_at', 'created_at', 'updated_at', 'attempts'] }, ascending: { type: 'boolean' } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_get_automation_job', description: 'Consulta um job de automação específico pelo id. É somente leitura.', inputSchema: { type: 'object', required: ['job_id'], additionalProperties: false, properties: { job_id: { type: 'string' } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_cancel_automation_job', description: 'Cancela um job de automação pendente, sem excluir histórico. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['job_id'], additionalProperties: false, properties: { job_id: { type: 'string' }, observacao: { type: 'string', maxLength: 4000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_retry_automation_job', description: 'Reagenda um job falho ou ignorado. Nunca use para job concluído, pois isso pode duplicar uma ação externa. Altera dados reais.', inputSchema: { type: 'object', required: ['job_id'], additionalProperties: false, properties: { job_id: { type: 'string' }, scheduled_at: { type: 'string', format: 'date-time' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_get_automation_settings', description: 'Consulta as configurações operacionais permitidas do motor de automação. Não retorna segredos nem credenciais.', inputSchema: { type: 'object', additionalProperties: false, properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_automation_settings', description: 'Altera configurações operacionais explicitamente permitidas da automação. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['settings'], additionalProperties: false, properties: { settings: { type: 'object', minProperties: 1, additionalProperties: false, properties: { enabled: { type: 'boolean' }, auto_send: { type: 'boolean' }, timezone: { type: 'string' }, refresh_seconds: { type: 'integer', minimum: 5, maximum: 3600 } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_list_followup_flows', description: 'Lista os fluxos de follow-up configurados com paginação, sem expor templates, URLs ou credenciais internas. Use include_steps=false para consultar somente o resumo; consulte kifer_get_followup_flow para as etapas. É somente leitura.', inputSchema: { type: 'object', additionalProperties: false, properties: { page: { type: 'integer', minimum: 1, maximum: 10000, default: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 50, default: 1 }, include_steps: { type: 'boolean', default: true } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_get_followup_flow', description: 'Consulta detalhes operacionais de um fluxo de follow-up existente. É somente leitura.', inputSchema: { type: 'object', required: ['flow_id'], additionalProperties: false, properties: { flow_id: { type: 'string', minLength: 1, maxLength: 160 } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_followup_flow', description: 'Altera nome, gatilho, ativação, horários, limites, status de gatilho e configuração das etapas existentes. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id', 'changes'], additionalProperties: false, properties: { flow_id: { type: 'string', minLength: 1, maxLength: 160 }, changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: { nome: { type: 'string', minLength: 1, maxLength: 160 }, ativo: { type: 'boolean' }, trigger_type: { type: 'string', enum: ['lead_created', 'status_changed', 'status_duration', 'inactivity_duration'] }, trigger_duration_hours: { type: 'integer', minimum: 0, maximum: 8760 }, daily_send_limit: { type: ['integer', 'null'], minimum: 1, maximum: 1000 }, start_hour: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, end_hour: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, allowed_weekdays: { type: 'array', minItems: 1, maxItems: 7, items: { type: 'integer', minimum: 0, maximum: 6 } }, trigger_statuses: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 160 } }, enabled_step_ids: { type: 'array', maxItems: 101, items: { type: 'string', minLength: 1, maxLength: 160 } }, step_delays: { type: 'array', maxItems: 101, items: { type: 'object', required: ['step_id', 'delay_value', 'delay_unit'], additionalProperties: false, properties: { step_id: { type: 'string', minLength: 1, maxLength: 160 }, delay_value: { type: 'integer', minimum: 0, maximum: 3650 }, delay_unit: { type: 'string', enum: ['seconds', 'minutes', 'hours', 'days'] } } } } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_pause_followup_flow', description: 'Pausa um fluxo de follow-up existente. Use somente quando o usuário pedir explicitamente; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id'], additionalProperties: false, properties: { flow_id: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_resume_followup_flow', description: 'Retoma um fluxo de follow-up existente. Use somente quando o usuário pedir explicitamente; altera dados reais.', inputSchema: { type: 'object', required: ['flow_id'], additionalProperties: false, properties: { flow_id: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_enqueue_lead_followup', description: 'Insere um lead em um fluxo de follow-up existente, uma vez por fluxo ativo. Use somente quando o usuário pedir explicitamente; altera dados reais.', inputSchema: { type: 'object', required: ['lead_id', 'flow_id'], additionalProperties: false, properties: { lead_id: { type: 'string' }, flow_id: { type: 'string' }, scheduled_at: { type: 'string', format: 'date-time' }, observacao: { type: 'string', maxLength: 4000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_remove_lead_from_followup', description: 'Cancela jobs futuros pendentes de um lead em um fluxo específico. Use somente quando o usuário pedir explicitamente; altera dados reais.', inputSchema: { type: 'object', required: ['lead_id', 'flow_id'], additionalProperties: false, properties: { lead_id: { type: 'string' }, flow_id: { type: 'string' }, observacao: { type: 'string', maxLength: 4000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_lead', description: 'Atualiza apenas dados comerciais permitidos de um lead. Use somente quando o usuário solicitar explicitamente; altera dados reais.', inputSchema: { type: 'object', required: ['lead_id', 'changes'], additionalProperties: false, properties: { lead_id: { type: 'string' }, changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: { nome_completo: { type: 'string', maxLength: 160 }, email: { type: 'string', maxLength: 160 }, telefone: { type: 'string', maxLength: 32 }, cidade: { type: 'string', maxLength: 160 }, cep: { type: 'string', maxLength: 16 }, endereco: { type: 'string', maxLength: 160 }, estado: { type: 'string', minLength: 2, maxLength: 2 }, regiao: { type: 'string', maxLength: 160 }, canal: { type: 'string', maxLength: 160 }, operadora_atual: { type: 'string', maxLength: 160 }, observacoes: { type: 'string', maxLength: 4000 }, origem_id: { type: 'string' }, responsavel_id: { type: 'string' } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_create_lead', description: 'Cria um lead com os campos comerciais suportados pelo CRM. A criação pode iniciar os fluxos automáticos configurados; use skip_automation=true somente quando solicitado. client_request_id estável torna a criação idempotente. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead', 'client_request_id'], additionalProperties: false, properties: { client_request_id: { type: 'string', minLength: 1, maxLength: 128 }, lead: { type: 'object', required: ['nome_completo', 'telefone'], additionalProperties: false, properties: { nome_completo: { type: 'string', minLength: 1, maxLength: 160 }, telefone: { type: 'string', minLength: 10, maxLength: 32 }, email: { type: ['string', 'null'], maxLength: 160 }, cidade: { type: ['string', 'null'], maxLength: 160 }, cep: { type: ['string', 'null'], maxLength: 16 }, endereco: { type: ['string', 'null'], maxLength: 160 }, estado: { type: ['string', 'null'], minLength: 2, maxLength: 2 }, regiao: { type: ['string', 'null'], maxLength: 160 }, canal: { type: ['string', 'null'], maxLength: 160 }, operadora_atual: { type: ['string', 'null'], maxLength: 160 }, observacoes: { type: ['string', 'null'], maxLength: 4000 }, origem_id: { type: 'string', description: 'Omitido: usa a primeira origem ativa.' }, responsavel_id: { type: 'string', description: 'Omitido: usa o primeiro responsável ativo.' }, tipo_contratacao_id: { type: 'string', description: 'Omitido: usa o primeiro tipo ativo.' }, status_id: { type: 'string', description: 'Omitido: usa o status padrão ativo ou o primeiro ativo.' }, skip_automation: { type: 'boolean', default: false } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_archive_lead', description: 'Arquiva logicamente um lead, sem excluir histórico. O arquivamento não cancela automaticamente jobs ou fluxos de follow-up. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_id'], additionalProperties: false, properties: { lead_id: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_unarchive_lead', description: 'Desarquiva um lead preservando seu histórico. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_id'], additionalProperties: false, properties: { lead_id: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_set_lead_favorite', description: 'Define explicitamente o estado de favorito de um lead. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_id', 'favorite'], additionalProperties: false, properties: { lead_id: { type: 'string' }, favorite: { type: 'boolean' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_lead_administration', description: 'Atualiza somente controles comerciais administrativos do lead: reativação, skip automation, limite individual e datas de blackout. Não altera credenciais nem contadores internos. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_id', 'changes'], additionalProperties: false, properties: { lead_id: { type: 'string' }, changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: { reativacao_habilitada: { type: 'boolean' }, skip_automation: { type: 'boolean' }, daily_send_limit: { type: ['integer', 'null'], minimum: 1, maximum: 1000 }, blackout_dates: { type: ['array', 'null'], maxItems: 100, items: { type: 'string', format: 'date' } } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_list_lead_statuses', description: 'Lista os status comerciais ativos e válidos para uso em atualizações de status. É somente leitura.', inputSchema: { type: 'object', additionalProperties: false, properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_list_reminders', description: 'Lista lembretes por lead, estado, período e prioridade. Para pendências use status=pending (inclui atrasados). lido=true encerra o lembrete mesmo quando concluido_em é null em registros antigos; não conte esses itens como vencidos. Sem filtro de estado, inclui histórico encerrado. É somente leitura.', inputSchema: { type: 'object', additionalProperties: false, properties: { lead_id: { type: 'string' }, status: { type: 'string', enum: ['pending', 'completed', 'cancelled'] }, data_inicial: { type: 'string', format: 'date-time' }, data_final: { type: 'string', format: 'date-time' }, prioridade: { type: 'string', enum: ['baixa', 'normal', 'alta'] }, page: { type: 'integer', minimum: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 50 } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_update_reminder', description: 'Atualiza título, descrição, data ou prioridade de um lembrete. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['reminder_id', 'changes'], additionalProperties: false, properties: { reminder_id: { type: 'string' }, changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: { titulo: { type: 'string', minLength: 1, maxLength: 160 }, descricao: { type: 'string', maxLength: 4000 }, data_lembrete: { type: 'string', format: 'date-time' }, prioridade: { type: 'string', enum: ['baixa', 'normal', 'alta'] } } } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_complete_reminder', description: 'Marca um lembrete como concluído. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['reminder_id'], additionalProperties: false, properties: { reminder_id: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_cancel_reminder', description: 'Cancela um lembrete sem exclusão física. Use somente mediante pedido explícito; altera dados reais.', inputSchema: { type: 'object', required: ['reminder_id'], additionalProperties: false, properties: { reminder_id: { type: 'string' }, observacao: { type: 'string', maxLength: 4000 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_get_next_follow_up', description: 'Consulta o próximo lembrete de Follow-up ainda pendente de um lead. É somente leitura.', inputSchema: { type: 'object', required: ['lead_id'], additionalProperties: false, properties: { lead_id: { type: 'string' } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
];

const BULK_LEAD_IDS_SCHEMA = { type: 'array', minItems: 1, maxItems: 25, uniqueItems: true, items: { type: 'string', format: 'uuid' } };
const LEAD_CHANGES_SCHEMA = { type: 'object', minProperties: 1, additionalProperties: false, properties: { nome_completo: { type: 'string', maxLength: 160 }, email: { type: 'string', maxLength: 160 }, telefone: { type: 'string', maxLength: 32 }, cidade: { type: 'string', maxLength: 160 }, cep: { type: 'string', maxLength: 16 }, endereco: { type: 'string', maxLength: 160 }, estado: { type: 'string', minLength: 2, maxLength: 2 }, regiao: { type: 'string', maxLength: 160 }, canal: { type: 'string', maxLength: 160 }, operadora_atual: { type: 'string', maxLength: 160 }, observacoes: { type: 'string', maxLength: 4000 }, origem_id: { type: 'string', format: 'uuid' }, responsavel_id: { type: 'string', format: 'uuid' } } };

const bulkLeadTools = [
  { name: 'kifer_bulk_update_leads', description: 'Atualiza os mesmos campos comerciais permitidos em até 25 leads. Use dry_run=true para validar todos sem gravar; resultados são independentes e podem ser parciais. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_ids', 'changes'], additionalProperties: false, properties: { lead_ids: BULK_LEAD_IDS_SCHEMA, changes: LEAD_CHANGES_SCHEMA, dry_run: { type: 'boolean', default: false } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_bulk_assign_leads', description: 'Atribui até 25 leads a um responsável ativo. Use dry_run=true para validar sem gravar; resultados são independentes e podem ser parciais. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_ids', 'responsavel_id'], additionalProperties: false, properties: { lead_ids: BULK_LEAD_IDS_SCHEMA, responsavel_id: { type: 'string', format: 'uuid' }, dry_run: { type: 'boolean', default: false } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_bulk_update_lead_status', description: 'Altera o status de até 25 leads usando status ativo do CRM e registrando interação e histórico por lead. Use dry_run=true para validar sem gravar; resultados são independentes e podem ser parciais. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_ids', 'status'], additionalProperties: false, properties: { lead_ids: BULK_LEAD_IDS_SCHEMA, status: { type: 'string', minLength: 1, maxLength: 160 }, observacao: { type: 'string', maxLength: 4000 }, dry_run: { type: 'boolean', default: false } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_bulk_archive_leads', description: 'Arquiva logicamente até 25 leads sem excluir histórico. Não cancela jobs ou follow-ups; resultados são independentes e podem ser parciais. Use dry_run=true para validar sem gravar. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_ids'], additionalProperties: false, properties: { lead_ids: BULK_LEAD_IDS_SCHEMA, dry_run: { type: 'boolean', default: false } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_bulk_enqueue_followup', description: 'Insere até 25 leads em um fluxo de follow-up existente. client_request_id estável torna a chamada idempotente por lead; use dry_run=true para validar sem inserir jobs. Resultados são independentes e podem ser parciais. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['lead_ids', 'flow_id', 'client_request_id'], additionalProperties: false, properties: { lead_ids: BULK_LEAD_IDS_SCHEMA, flow_id: { type: 'string', minLength: 1, maxLength: 160 }, scheduled_at: { type: 'string', format: 'date-time' }, observacao: { type: 'string', maxLength: 4000 }, client_request_id: { type: 'string', minLength: 1, maxLength: 128 }, dry_run: { type: 'boolean', default: false } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
];

const identityConflictTools = [
  { name: 'kifer_list_identity_conflicts', description: 'Lista conflitos de identidade do WhatsApp com projeção mínima. Nunca expõe detalhes brutos que podem conter telefones ou IDs de terceiros; OAuth de administrador obrigatório.', inputSchema: { type: 'object', additionalProperties: false, properties: { status: { type: 'string', enum: ['open', 'resolved', 'ignored', 'all'], default: 'open' }, conflict_type: { type: 'string', enum: ['lead_ambiguous', 'lead_conflict', 'identifier_conflict', 'reverse_mapping_conflict'] }, chat_id: { type: 'string', format: 'uuid' }, page: { type: 'integer', minimum: 1, default: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 50, default: 20 } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_get_identity_conflict', description: 'Consulta metadados de um conflito de identidade sem retornar detalhes brutos de mapeamento. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['conflict_id'], additionalProperties: false, properties: { conflict_id: { type: 'string', format: 'uuid' } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
];

const whatsappMediaTools = [
  { name: 'kifer_send_whatsapp_media', description: 'Envia imediatamente um anexo de imagem, vídeo, áudio/voz ou documento para uma conversa existente, usando o mesmo provider, validação de identidade, limite de taxa, persistência e idempotência do Inbox. Exige pedido explícito de envio. Aceita arquivos de até 20 MiB, sem URL externa; OAuth de administrador obrigatório. Se o resultado for ambiguous, confira a conversa antes de tentar novamente.', inputSchema: { type: 'object', required: ['chat_id', 'file_name', 'mime_type', 'content_base64', 'client_request_id'], additionalProperties: false, properties: { chat_id: { type: 'string', format: 'uuid' }, file_name: { type: 'string', minLength: 1, maxLength: 255 }, mime_type: { type: 'string', enum: [...MCP_MEDIA_MIME_TYPES] }, media_kind: { type: 'string', enum: ['image', 'video', 'audio', 'voice', 'document'], description: 'Opcional; deve corresponder ao MIME. Use voice apenas para MIME de áudio.' }, caption: { type: 'string', maxLength: 4096 }, content_base64: { type: 'string', minLength: 1, description: 'Arquivo codificado em base64. Máximo de 20 MiB; o conteúdo não é persistido na auditoria.' }, client_request_id: { type: 'string', minLength: 1, maxLength: 128 } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
];

const contractStatusTools = [
  { name: 'kifer_update_contract_status', description: 'Altera somente o status de um contrato para uma opção ativa, com controle otimista expected_updated_at. Não permite reabrir contratos cancelados ou encerrados; os triggers existentes de lembretes continuam valendo. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['contract_id', 'status', 'expected_updated_at'], additionalProperties: false, properties: { contract_id: { type: 'string', format: 'uuid' }, status: { type: 'string', minLength: 1, maxLength: 160 }, expected_updated_at: { type: 'string', format: 'date-time' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'kifer_cancel_contract', description: 'Cancela um contrato ativo usando o status Cancelado configurado no CRM. A operação é idempotente, exige expected_updated_at e não exclui contrato, titulares, lembretes ou histórico. OAuth de administrador obrigatório.', inputSchema: { type: 'object', required: ['contract_id', 'expected_updated_at'], additionalProperties: false, properties: { contract_id: { type: 'string', format: 'uuid' }, expected_updated_at: { type: 'string', format: 'date-time' } } }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
];

const tools = [
  ...bulkLeadTools,
  ...identityConflictTools,
  ...whatsappMediaTools,
  ...contractStatusTools,
  ...commercialTools,
  {
    name: 'kifer_list_resources',
    description: 'Lista todas as tabelas operacionais que podem ser consultadas. Nunca inclui segredos, credenciais, payloads brutos de webhooks ou tabelas de autenticacao.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_list_records',
    description: 'Lista registros de uma tabela operacional permitida, com filtros seguros, ordenacao e paginacao. Nao aceita SQL, RPCs nem tabelas fora da lista.',
    inputSchema: {
      type: 'object',
      required: ['table'],
      properties: {
        table: { type: 'string', description: 'Tabela retornada por kifer_list_resources.' },
        page: { type: 'integer', minimum: 1, default: 1 },
        page_size: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
        order_by: { type: 'string', default: 'created_at' },
        ascending: { type: 'boolean', default: false },
        filters: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            required: ['field', 'operator', 'value'],
            properties: {
              field: { type: 'string' },
              operator: { type: 'string', enum: ['eq', 'neq', 'ilike', 'like', 'gt', 'gte', 'lt', 'lte', 'is', 'in'] },
              value: {},
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_record',
    description: 'Retorna um registro pelo id em uma tabela operacional permitida.',
    inputSchema: {
      type: 'object',
      required: ['table', 'id'],
      properties: { table: { type: 'string' }, id: { type: 'string' } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_search',
    description: 'Busca leads e conversas de WhatsApp por nome, telefone ou e-mail. Use antes de solicitar o contexto completo de um lead ou a transcricao de uma conversa.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: { query: { type: 'string', minLength: 2 }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_lead_360',
    description: 'Retorna o contexto completo de um lead: dados, contratos, interacoes, lembretes, chats, historico de status e jobs de automacao.',
    inputSchema: { type: 'object', required: ['lead_id'], properties: { lead_id: { type: 'string' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_whatsapp_transcript',
    description: 'Retorna uma conversa de WhatsApp e suas mensagens, em ordem cronologica e com paginacao.',
    inputSchema: {
      type: 'object',
      required: ['chat_id'],
      properties: {
        chat_id: { type: 'string' },
        page: { type: 'integer', minimum: 1, default: 1 },
        page_size: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_operational_overview',
    description: 'Retorna os principais contadores operacionais e as ultimas execucoes de automacao.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_send_whatsapp_message',
    description: 'Envia uma mensagem de WhatsApp para uma conversa existente do CRM Kifer Saúde. Use somente quando o usuário solicitar explicitamente o envio. Esta ação tem efeito externo real e aceita apenas chat_id existente. Se retornar ambiguous, confira a conversa antes de tentar novamente.',
    inputSchema: { type: 'object', required: ['chat_id', 'message', 'client_request_id'], additionalProperties: false, properties: { chat_id: { type: 'string' }, message: { type: 'string', minLength: 1, maxLength: 4096 }, client_request_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Identificador estável para impedir duplicidade em tentativas repetidas.' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_or_create_whatsapp_chat',
    description: 'Cria ou retorna uma conversa de WhatsApp do Inbox a partir de um telefone brasileiro. Se já existir uma conversa para o telefone normalizado, retorna a existente sem duplicar. Não envia nem agenda mensagens e não cria leads. Use para obter chat_id antes de um envio ou agendamento solicitado explicitamente pelo usuário. Esta ação pode criar uma conversa real e associá-la com segurança a um lead compatível.',
    inputSchema: { type: 'object', required: ['phone'], additionalProperties: false, properties: { phone: { type: 'string', minLength: 10, maxLength: 32, description: 'Telefone brasileiro com DDD; aceita máscara, +55 ou somente dígitos.' }, lead_id: { type: 'string', description: 'Opcional. Só será associado se existir e o telefone cadastrado for compatível.' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_upload_scheduled_whatsapp_media',
    description: 'Armazena de forma privada um único anexo para uma mensagem de WhatsApp agendada e devolve uma referência segura para usar em kifer_schedule_whatsapp_message ou kifer_update_scheduled_whatsapp_message. Use somente quando o usuário solicitar explicitamente anexar uma imagem, vídeo, áudio ou documento real. Não envia nem agenda a mensagem por si só; content_base64 nunca é persistido em auditoria. client_request_id torna retries idempotentes.',
    inputSchema: { type: 'object', required: ['file_name', 'mime_type', 'content_base64', 'client_request_id'], additionalProperties: false, properties: { file_name: { type: 'string', minLength: 1, maxLength: 255 }, mime_type: { type: 'string', minLength: 1, maxLength: 160 }, content_base64: { type: 'string', minLength: 1, description: 'Conteúdo binário em base64. Máximo de 20 MB decodificado.' }, client_request_id: { type: 'string', minLength: 1, maxLength: 128 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_schedule_whatsapp_message',
    description: 'Agenda uma única mensagem de WhatsApp, com texto, anexo ou ambos. Use somente quando o usuário solicitar explicitamente o agendamento; altera dados reais. Informe chat_id para uma conversa existente, ou lead_id para o backend usar o telefone cadastrado do lead e criar/reutilizar com segurança a conversa canônica do Inbox. Nunca informe os dois e telefone não substitui esses IDs. Para anexos, envie somente a referência retornada por kifer_upload_scheduled_whatsapp_media; URLs externas não são aceitas. Preserva literalmente quebras de linha e --- para o Inbox separar no envio. Defina cancel_on_inbound_message como true somente se o usuário pedir para cancelar o agendamento caso o contato responda antes do envio. client_request_id torna retries idempotentes.',
    inputSchema: { type: 'object', required: ['scheduled_at', 'client_request_id'], anyOf: [{ required: ['chat_id'] }, { required: ['lead_id'] }], additionalProperties: false, properties: { chat_id: { type: 'string', description: 'ID de uma conversa existente do Inbox. Informe chat_id ou lead_id, nunca ambos.' }, lead_id: { type: 'string', description: 'ID de um lead existente. O backend usará somente o telefone cadastrado do lead e criará/reutilizará o chat do Inbox.' }, message: { type: 'string', maxLength: 4096, description: 'Texto literal opcional se houver media. Não remova nem altere --- ou quebras de linha.' }, media: SCHEDULED_MEDIA_REFERENCE_SCHEMA, scheduled_at: { type: 'string', format: 'date-time', description: 'Data e hora futura em ISO 8601, preferencialmente com offset, por exemplo -03:00.' }, cancel_on_inbound_message: { type: 'boolean', default: false, description: 'Quando true, o Inbox cancela este agendamento se o contato responder antes do envio.' }, client_request_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Identificador estável para impedir duplicidade em tentativas repetidas.' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_schedule_whatsapp_sequence',
    description: 'Agenda uma sequência de mensagens de WhatsApp no agendador nativo do Inbox. Cada etapa pode enviar texto/mídia e executar ações CRM ordenadas: alterar status, concluir o lembrete associado, criar o próximo Follow-up ou cancelar a sequência. Use somente quando o usuário solicitar explicitamente o agendamento; altera dados reais. Informe chat_id ou lead_id, nunca ambos. Para mídia, use somente referência retornada por kifer_upload_scheduled_whatsapp_media. A primeira etapa usa scheduled_at e delay_seconds=0; os demais delays são em segundos. client_request_id torna retries idempotentes. Ações CRM exigem lead vinculado à conversa.',
    inputSchema: {
      type: 'object', required: ['scheduled_at', 'steps', 'client_request_id'],
      anyOf: [{ required: ['chat_id'] }, { required: ['lead_id'] }],
      additionalProperties: false,
      properties: {
        chat_id: { type: 'string', description: 'ID de uma conversa existente. Informe chat_id ou lead_id, nunca ambos.' },
        lead_id: { type: 'string', description: 'ID de um lead; o backend cria/reutiliza a conversa canônica pelo telefone cadastrado.' },
        scheduled_at: { type: 'string', format: 'date-time', description: 'Data/hora futura da primeira etapa em ISO 8601.' },
        label: { type: 'string', maxLength: 160 },
        contract_id: { type: 'string' },
        reminder_id: { type: 'string', description: 'Lembrete padrão da sequência, usado por complete_reminder sem reminder_id próprio.' },
        cancel_on_inbound_message: { type: 'boolean', default: true, description: 'Cancela as etapas restantes se o contato responder antes da próxima etapa.' },
        client_request_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Identificador estável para impedir duplicidade em retries.' },
        steps: { type: 'array', minItems: 1, maxItems: 30, items: SCHEDULED_SEQUENCE_STEP_SCHEMA },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_list_scheduled_whatsapp_messages',
    description: 'Lista agendamentos existentes da fila nativa do Inbox. Use para conferir texto, status, horário e erros antes ou depois do envio. Somente leitura; o texto é retornado literalmente, inclusive --- e quebras de linha.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { lead_id: { type: 'string' }, chat_id: { type: 'string' }, status: { type: 'string', enum: ['scheduled', 'sending', 'sent', 'failed', 'cancelled', 'expired'] }, data_inicial: { type: 'string', format: 'date-time' }, data_final: { type: 'string', format: 'date-time' }, client_request_id: { type: 'string', maxLength: 128 }, page: { type: 'integer', minimum: 1, default: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 100, default: 20 }, order_by: { type: 'string', enum: ['scheduled_at', 'created_at', 'updated_at', 'sent_at', 'status'], default: 'scheduled_at' }, ascending: { type: 'boolean', default: false } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_list_scheduled_whatsapp_sequences',
    description: 'Lista sequências do agendador nativo do Inbox, incluindo etapas, ações CRM, status, próximo horário e erros. Somente leitura.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { lead_id: { type: 'string' }, chat_id: { type: 'string' }, status: { type: 'string', enum: ['scheduled', 'running', 'paused', 'completed', 'cancelled'] }, data_inicial: { type: 'string', format: 'date-time' }, data_final: { type: 'string', format: 'date-time' }, page: { type: 'integer', minimum: 1, default: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 50, default: 20 }, order_by: { type: 'string', enum: ['scheduled_at', 'created_at', 'updated_at', 'status'], default: 'scheduled_at' }, ascending: { type: 'boolean', default: false } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_update_scheduled_whatsapp_sequence',
    description: 'Edita uma sequência do agendador que ainda não começou. Consulte a sequência antes: envie updated_at como expected_updated_at e a lista completa de etapas em steps, que substitui as anteriores. Permite alterar horário, mensagens, mídias, ações, título e cancelamento por resposta. Sequências iniciadas ou alteradas desde a consulta são recusadas.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['scheduled_sequence_id', 'expected_updated_at', 'scheduled_at', 'steps'],
      properties: {
        scheduled_sequence_id: { type: 'string', format: 'uuid' },
        expected_updated_at: { type: 'string', format: 'date-time' },
        scheduled_at: { type: 'string', format: 'date-time' },
        label: { type: 'string', maxLength: 160, description: 'Omitir preserva o título; texto vazio remove.' },
        cancel_on_inbound_message: { type: 'boolean', description: 'Omitir preserva a configuração atual.' },
        steps: { type: 'array', minItems: 1, maxItems: 30, items: SCHEDULED_SEQUENCE_STEP_SCHEMA },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: 'kifer_get_scheduled_whatsapp_sequence',
    description: 'Consulta uma sequência do agendador pelo ID, com todas as etapas e ações CRM. Somente leitura.',
    inputSchema: { type: 'object', required: ['scheduled_sequence_id'], additionalProperties: false, properties: { scheduled_sequence_id: { type: 'string' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_scheduled_whatsapp_message',
    description: 'Consulta um agendamento específico da fila nativa do Inbox pelo ID. Use para auditar o texto exato, horário, status e erro seguro de uma única mensagem. Somente leitura.',
    inputSchema: { type: 'object', required: ['scheduled_message_id'], additionalProperties: false, properties: { scheduled_message_id: { type: 'string' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_get_commercial_followup_audit',
    description: 'Audita follow-ups comerciais sem alterar dados. Detecta lembretes comerciais duplicados ou vencidos, ausência de mensagem agendada, mensagens falhas/duplicadas, horários antes das 10h de Brasília e leads perdidos ou arquivados. Não corrige nada; a checagem de família/contato principal ainda não está disponível porque o modelo atual não possui uma oportunidade familiar explícita.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { data: { type: 'string', format: 'date-time', description: 'Restringe reminder e agendamento a esta data.' }, status_do_lead: { type: 'string', maxLength: 160 }, lead_id: { type: 'string' }, somente_problemas: { type: 'boolean', default: true } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_list_leads_without_whatsapp_chat',
    description: 'Lista leads que não possuem nenhum chat de WhatsApp vinculado no Inbox. A existência de chat é determinada exclusivamente por comm_whatsapp_chats.lead_id = leads.id, incluindo chats arquivados, legacy, manuais ou auto_phone. Somente leitura: não cria chat, não altera lead, não cria campanha e não envia mensagens. Quando include_phone_chat_diagnostic for true, informa chats sem vínculo com o mesmo telefone sem alterar o critério principal.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { status: { type: 'string', maxLength: 160 }, reativacao_habilitada: { type: 'boolean' }, arquivado: { type: 'boolean' }, tem_telefone: { type: 'boolean', description: 'true exclui telefone nulo ou vazio.' }, ultima_tentativa_reativacao_is_null: { type: 'boolean' }, data_criacao_de: { type: 'string', format: 'date-time' }, data_criacao_ate: { type: 'string', format: 'date-time' }, ultimo_contato_de: { type: 'string', format: 'date-time' }, ultimo_contato_ate: { type: 'string', format: 'date-time' }, page: { type: 'integer', minimum: 1, default: 1 }, page_size: { type: 'integer', minimum: 1, maximum: 100, default: 20 }, order_by: { type: 'string', enum: ['created_at', 'ultimo_contato', 'nome_completo'], default: 'created_at' }, ascending: { type: 'boolean', default: false }, include_phone_chat_diagnostic: { type: 'boolean', default: false, description: 'Somente diagnóstico: procura chat sem lead_id com telefone normalizado igual; não vincula nem exclui o lead.' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_count_leads_without_whatsapp_chat',
    description: 'Conta o total real de leads que não possuem nenhum chat de WhatsApp vinculado no Inbox, usando exclusivamente comm_whatsapp_chats.lead_id = leads.id. Somente leitura; use antes de listar a base ou planejar uma campanha.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { status: { type: 'string', maxLength: 160 }, reativacao_habilitada: { type: 'boolean' }, arquivado: { type: 'boolean' }, tem_telefone: { type: 'boolean' }, ultima_tentativa_reativacao_is_null: { type: 'boolean' }, data_criacao_de: { type: 'string', format: 'date-time' }, data_criacao_ate: { type: 'string', format: 'date-time' }, ultimo_contato_de: { type: 'string', format: 'date-time' }, ultimo_contato_ate: { type: 'string', format: 'date-time' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_update_scheduled_whatsapp_message',
    description: 'Altera texto, anexo, horário e/ou a regra de cancelar caso o contato responda de uma mensagem agendada existente. Use somente quando o usuário solicitar explicitamente a edição. Esta ação altera dados reais e só funciona enquanto o status for scheduled; não cria uma nova mensagem. Para trocar ou adicionar um anexo, informe somente a referência devolvida por kifer_upload_scheduled_whatsapp_media. Use remove_media para remover o anexo e mantenha texto não vazio. O texto é preservado literalmente, inclusive --- e quebras de linha.',
    inputSchema: { type: 'object', required: ['scheduled_message_id', 'changes'], additionalProperties: false, properties: { scheduled_message_id: { type: 'string' }, changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: { message: { type: 'string', maxLength: 4096, description: 'Texto literal; preserve --- e quebras de linha.' }, media: SCHEDULED_MEDIA_REFERENCE_SCHEMA, remove_media: { type: 'boolean', description: 'Remove somente o anexo atual. Só use se a mensagem tiver texto não vazio.' }, scheduled_at: { type: 'string', format: 'date-time', description: 'Data e hora futura ISO 8601, preferencialmente com offset.' }, cancel_on_inbound_message: { type: 'boolean', description: 'Quando true, o Inbox cancela o agendamento se o contato responder antes do envio.' } } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_cancel_scheduled_whatsapp_message',
    description: 'Cancela logicamente uma mensagem agendada, preservando seu histórico. Use somente quando o usuário solicitar explicitamente o cancelamento. Esta ação altera dados reais, é idempotente e não cancela mensagens já enviadas.',
    inputSchema: { type: 'object', required: ['scheduled_message_id'], additionalProperties: false, properties: { scheduled_message_id: { type: 'string' }, observacao: { type: 'string', maxLength: 4000 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_cancel_scheduled_whatsapp_sequence',
    description: 'Cancela logicamente uma sequência do agendador e suas etapas/mensagens derivadas ainda pendentes. Use somente quando o usuário solicitar explicitamente o cancelamento; é idempotente para sequências já canceladas.',
    inputSchema: { type: 'object', required: ['scheduled_sequence_id'], additionalProperties: false, properties: { scheduled_sequence_id: { type: 'string' }, observacao: { type: 'string', maxLength: 4000 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_retry_scheduled_whatsapp_sequence',
    description: 'Retoma uma sequência pausada rearmando a última etapa que falhou e suas ações pendentes. Use somente quando o usuário solicitar explicitamente a retomada.',
    inputSchema: { type: 'object', required: ['scheduled_sequence_id'], additionalProperties: false, properties: { scheduled_sequence_id: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_bulk_schedule_whatsapp_messages',
    description: 'Agenda entre 1 e 50 mensagens para conversas existentes do CRM, com texto, anexo ou ambos. Use somente quando o usuário solicitar explicitamente vários agendamentos. Esta ação altera dados reais: cada item é independente, não é all-or-nothing, exige chat_id (nunca telefone) e client_request_id próprio. Cada media deve ser uma referência retornada por kifer_upload_scheduled_whatsapp_media; URLs externas não são aceitas. Preserva literalmente --- e quebras de linha. cancel_on_inbound_message é individual e só deve ser true mediante pedido explícito para cancelar se o contato responder antes do envio.',
    inputSchema: { type: 'object', required: ['items'], additionalProperties: false, properties: { items: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['chat_id', 'scheduled_at', 'client_request_id'], additionalProperties: false, properties: { chat_id: { type: 'string' }, message: { type: 'string', maxLength: 4096, description: 'Texto literal opcional se houver media; preserve --- e quebras de linha.' }, media: SCHEDULED_MEDIA_REFERENCE_SCHEMA, scheduled_at: { type: 'string', format: 'date-time' }, cancel_on_inbound_message: { type: 'boolean', default: false, description: 'Cancela somente este item se o contato responder antes do envio.' }, client_request_id: { type: 'string', minLength: 1, maxLength: 128 } } } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_create_reminder',
    description: 'Cria um lembrete de lead ou uma tarefa avulsa da agenda. Para tarefa sem lead_id, use tipo "Tarefa" ou "Outro". Acompanhamento comercial exige lead_id e tipo exatamente "Follow-up". Use quando o usuário pedir para lembrar, agendar ou registrar uma próxima ação; altera dados reais.',
    inputSchema: { type: 'object', required: ['tipo', 'titulo', 'data_lembrete', 'prioridade'], additionalProperties: false, properties: { lead_id: { type: 'string', format: 'uuid' }, contract_id: { type: 'string', format: 'uuid' }, tipo: { type: 'string', minLength: 1, maxLength: 160, description: '"Tarefa" ou "Outro" para tarefa avulsa; "Follow-up" para acompanhamento comercial vinculado a lead.' }, titulo: { type: 'string', minLength: 1, maxLength: 160 }, descricao: { type: 'string', maxLength: 4000 }, data_lembrete: { type: 'string', format: 'date-time' }, prioridade: { type: 'string', enum: ['baixa', 'normal', 'alta'] } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_update_lead_status',
    description: 'Atualiza o status comercial de um lead existente para um status ativo configurado no CRM. Use somente quando o usuário pedir explicitamente uma alteração de status. Esta ação altera dados reais.',
    inputSchema: { type: 'object', required: ['lead_id', 'status'], additionalProperties: false, properties: { lead_id: { type: 'string' }, status: { type: 'string', minLength: 1, maxLength: 160 }, observacao: { type: 'string', maxLength: 4000 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_create_interaction',
    description: 'Registra uma interação ou observação no histórico comercial de um lead. Use somente quando o usuário pedir para registrar a informação. Esta ação altera dados reais.',
    inputSchema: { type: 'object', required: ['lead_id', 'tipo', 'descricao'], additionalProperties: false, properties: { lead_id: { type: 'string' }, contract_id: { type: 'string' }, tipo: { type: 'string', minLength: 1, maxLength: 160 }, descricao: { type: 'string', minLength: 1, maxLength: 4000 }, responsavel: { type: 'string', maxLength: 160 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'kifer_set_next_follow_up',
    description: 'Agenda o próximo retorno de um lead criando um lembrete, que é a fonte de verdade de próximos retornos do CRM. Use somente quando o usuário pedir explicitamente para agendar retorno. Esta ação altera dados reais.',
    inputSchema: { type: 'object', required: ['lead_id', 'proximo_retorno'], additionalProperties: false, properties: { lead_id: { type: 'string' }, proximo_retorno: { type: 'string', format: 'date-time' }, observacao: { type: 'string', maxLength: 4000 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  ...MCP_OPPORTUNITY_TOOLS,
  ...MCP_CONTRACT_TOOLS,
  ...MCP_CONTRACT_HOLDER_IMPORT_TOOLS,
  ...MCP_CONTRACT_DEPENDENT_IMPORT_TOOLS,
  ...MCP_CONTRACT_DOCUMENT_TOOLS,
  ...MCP_CONTACT_PERMISSION_TOOLS,
  ...MCP_INBOX_TOOLS,
  ...MCP_IDENTITY_CONFLICT_TOOLS,
  ...MCP_WHATSAPP_CAMPAIGN_TOOLS,
  ...MCP_CAMPAIGN_EXT_TOOLS,
  ...MCP_FLOW_TEMPLATE_TOOLS,
  ...MCP_PUBLIC_CONTENT_TOOLS,
  ...MCP_ANALYTICS_TOOLS,
  ...MCP_CONFIG_ADMIN_TOOLS,
  ...MCP_AI_CONFIG_TOOLS,
  ...MCP_USER_ACCESS_TOOLS,
  ...MCP_AI_SANDBOX_TOOLS,
  ...MCP_WHATSAPP_ADMIN_TOOLS,
  ...MCP_WHATSAPP_MESSAGE_TOOLS,
  ...MCP_WHATSAPP_AI_TOOLS,
  ...MCP_WHATSAPP_CONTACT_TOOLS,
  ...MCP_WHATSAPP_QUICK_REPLY_TOOLS,
  ...MCP_TRACKING_CONFIG_TOOLS,
  ...MCP_AGENDA_TOOLS,
  MCP_LIST_LEADS_TOOL,
  MCP_CONNECTION_ACCESS_TOOL,
  MCP_WHATSAPP_MEDIA_READ_TOOL,
];

const discoveryTools = withProductionOperator([...tools as readonly McpToolDescriptor[], {
  name: 'kifer_list_production_operators',
  description: 'Lista IDs e nomes dos atendentes ativos para atribuição declarada de produção. A conta ChatGPT é compartilhada; pergunte quem está operando antes de cada operação sem identificação explícita.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
}]);
const exposedTools = attachMcpOAuthSecuritySchemes(discoveryTools);

const ADMIN_READ_TOOLS = new Set([
  'kifer_get_reminder',
  'kifer_list_records', 'kifer_get_record', 'kifer_search', 'kifer_get_lead_360', 'kifer_get_whatsapp_transcript',
  'kifer_list_scheduled_whatsapp_messages', 'kifer_get_scheduled_whatsapp_message', 'kifer_list_scheduled_whatsapp_sequences', 'kifer_get_scheduled_whatsapp_sequence', 'kifer_get_commercial_followup_audit',
  'kifer_list_leads', 'kifer_list_leads_without_whatsapp_chat', 'kifer_list_reminders', 'kifer_get_next_follow_up',
  'kifer_list_automation_jobs', 'kifer_get_automation_job', 'kifer_get_automation_settings', 'kifer_get_operational_overview',
  'kifer_list_followup_flows', 'kifer_get_followup_flow', 'kifer_list_identity_conflicts', 'kifer_get_identity_conflict',
  'kifer_get_opportunity', 'kifer_get_opportunity_360',
  'kifer_list_contract_value_adjustments',
  ...MCP_CONTRACT_DOCUMENT_TOOL_NAMES.filter((name) => name === 'kifer_list_documents' || name === 'kifer_get_document'),
  ...MCP_CONTACT_PERMISSION_READ_TOOL_NAMES,
  ...MCP_WHATSAPP_MEDIA_READ_TOOL_NAMES,
  ...MCP_WHATSAPP_CAMPAIGN_READ_TOOL_NAMES,
  ...MCP_CAMPAIGN_EXT_READ_NAMES,
  ...MCP_FLOW_TEMPLATE_READ_NAMES,
  ...MCP_PUBLIC_CONTENT_READ_TOOL_NAMES,
  ...MCP_ANALYTICS_READ_TOOL_NAMES,
  ...MCP_CONFIG_ADMIN_READ_TOOL_NAMES,
  ...MCP_AI_CONFIG_READ_TOOL_NAMES,
  ...MCP_USER_ACCESS_READ_TOOL_NAMES,
  ...MCP_AI_SANDBOX_READ_TOOL_NAMES,
  ...MCP_WHATSAPP_ADMIN_READ_TOOL_NAMES,
  ...MCP_WHATSAPP_AI_READ_TOOL_NAMES,
  ...MCP_WHATSAPP_CONTACT_READ_TOOL_NAMES,
  ...MCP_WHATSAPP_QUICK_REPLY_READ_TOOL_NAMES,
  ...MCP_TRACKING_CONFIG_READ_TOOL_NAMES,
]);

async function callTool(supabase: SupabaseClient, name: string, rawArguments: unknown, actor: string, actorId: string | null, writeScopeAllowed: boolean) {
  const args = rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments) ? (rawArguments as Record<string, unknown>) : {};
  if (name === 'kifer_list_production_operators') {
    const authorizationError = mcpAdminAuthorizationError(actorId);
    if (authorizationError) return toToolResult(authorizationError);
    const { data, error } = await supabase.from('production_operators').select('user_id,display_name').eq('active', true).order('display_name');
    return toToolResult(error ? { success: false, error_code: 'OPERATOR_UNAVAILABLE', message: 'Não foi possível consultar os atendentes.' } : { success: true, operators: data });
  }
  const writeAction = new Set([
    'kifer_update_scheduled_whatsapp_sequence',
    'kifer_send_whatsapp_message', 'kifer_send_whatsapp_media', 'kifer_get_or_create_whatsapp_chat', 'kifer_upload_scheduled_whatsapp_media', 'kifer_schedule_whatsapp_message', 'kifer_schedule_whatsapp_sequence', 'kifer_bulk_schedule_whatsapp_messages', 'kifer_update_scheduled_whatsapp_message', 'kifer_cancel_scheduled_whatsapp_message', 'kifer_cancel_scheduled_whatsapp_sequence', 'kifer_retry_scheduled_whatsapp_sequence', 'kifer_create_reminder', 'kifer_update_lead_status', 'kifer_create_interaction', 'kifer_set_next_follow_up',
    'kifer_update_automation_settings', 'kifer_update_followup_flow', 'kifer_pause_followup_flow', 'kifer_resume_followup_flow',
    'kifer_enqueue_lead_followup', 'kifer_remove_lead_from_followup', 'kifer_update_lead', 'kifer_update_reminder',
    'kifer_complete_reminder', 'kifer_cancel_reminder', 'kifer_cancel_automation_job', 'kifer_retry_automation_job',
    'kifer_bulk_cancel_automation_jobs', 'kifer_create_followup_flow', 'kifer_create_followup_step',
    'kifer_update_followup_step_message', 'kifer_update_followup_step_messages', 'kifer_update_followup_step_variations', 'kifer_delete_followup_step', 'kifer_reorder_followup_steps', 'kifer_clone_followup_flow',
    'kifer_bulk_update_leads', 'kifer_bulk_assign_leads', 'kifer_bulk_update_lead_status', 'kifer_bulk_archive_leads', 'kifer_bulk_enqueue_followup',
    'kifer_update_contract_status', 'kifer_cancel_contract',
    ...MCP_OPPORTUNITY_WRITE_TOOL_NAMES,
    ...MCP_CONTRACT_WRITE_TOOL_NAMES,
    ...MCP_CONTRACT_HOLDER_IMPORT_WRITE_TOOL_NAMES,
    ...MCP_CONTRACT_DEPENDENT_IMPORT_WRITE_TOOL_NAMES,
    ...MCP_CONTRACT_DOCUMENT_TOOL_NAMES.filter((name) => name !== 'kifer_list_documents' && name !== 'kifer_get_document'),
    ...MCP_CONTACT_PERMISSION_WRITE_TOOL_NAMES,
    ...MCP_INBOX_WRITE_TOOL_NAMES,
    ...MCP_IDENTITY_CONFLICT_WRITE_TOOL_NAMES,
    ...MCP_WHATSAPP_CAMPAIGN_WRITE_TOOL_NAMES,
    ...MCP_CAMPAIGN_EXT_WRITE_NAMES,
    ...MCP_FLOW_TEMPLATE_WRITE_NAMES,
    ...MCP_PUBLIC_CONTENT_WRITE_TOOL_NAMES,
    ...MCP_ANALYTICS_WRITE_TOOL_NAMES,
    ...MCP_CONFIG_ADMIN_WRITE_TOOL_NAMES,
    ...MCP_AI_CONFIG_WRITE_TOOL_NAMES,
    ...MCP_USER_ACCESS_WRITE_TOOL_NAMES,
    ...MCP_AI_SANDBOX_WRITE_TOOL_NAMES,
    ...MCP_WHATSAPP_ADMIN_WRITE_TOOL_NAMES,
    ...MCP_WHATSAPP_MESSAGE_WRITE_TOOL_NAMES,
    ...MCP_WHATSAPP_AI_WRITE_TOOL_NAMES,
    ...MCP_WHATSAPP_CONTACT_WRITE_TOOL_NAMES,
    ...MCP_WHATSAPP_QUICK_REPLY_WRITE_TOOL_NAMES,
    ...MCP_TRACKING_CONFIG_WRITE_TOOL_NAMES,
    ...MCP_AGENDA_WRITE_TOOL_NAMES,
    ...MCP_LEAD_ADMIN_TOOL_NAMES,
  ]);
  if (writeAction.has(name)) {
    if (!writeScopeAllowed) return toToolResult({ success: false, error_code: 'INSUFFICIENT_SCOPE', message: 'Esta ferramenta exige o escopo OAuth kifer.write. Reautorize a conexão com leitura e escrita.' });
    const authorizationError = mcpWriteAuthorizationError(actorId);
    if (authorizationError) return toToolResult(authorizationError);
    const operator = requiresProductionOperator(name) ? args.operator_user_id : undefined;
    if (requiresProductionOperator(name)) {
      const operatorError = await validateProductionOperator(supabase, operator);
      if (operatorError) return toToolResult(operatorError);
    }
    const scopedClient = typeof operator === 'string' ? createClient(
      Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { ...productionHeaders(actorId!, operator), ...(typeof args.sale_operator_user_id === 'string' ? { 'X-Kifer-Production-Sale-Operator': args.sale_operator_user_id } : {}) } } },
    ) : supabase;
    const { operator_user_id: _operator, sale_operator_user_id: _saleOperator, ...businessArgs } = args;
    const result = await executeMcpWriteAction({ supabase: scopedClient, toolName: name, arguments: businessArgs, actor: { actor, actorId, operatorUserId: typeof operator === 'string' ? operator : undefined } });
    return toToolResult(result);
  }
  if (ADMIN_READ_TOOLS.has(name)) {
    const authorizationError = mcpAdminAuthorizationError(actorId);
    if (authorizationError) return toToolResult(authorizationError);
  }
  if (name === 'kifer_list_leads') {
    const result = await executeMcpListLeads(supabase, rawArguments);
    await writeAuditLog({ supabase, toolName: name, actor, resourceName: 'leads', requestSummary: { argument_keys: Object.keys(args).sort() } });
    return toToolResult(result);
  }
  const campaignRead = await executeMcpWhatsAppCampaignReadAction({ supabase, toolName: name, arguments: args, actorId: actorId ?? '' });
  if (campaignRead) {
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName: 'comm_whatsapp_campaigns',
      requestSummary: campaignReadAuditSummary(args),
    });
    return toToolResult(campaignRead);
  }
  const expandedRead = await executeMcpCampaignExtendedRead({ supabase, toolName: name, arguments: args, actorId: actorId ?? '' });
  if (expandedRead) {
    await writeAuditLog({
      supabase, toolName: name, actor,
      resourceName: name === 'kifer_find_duplicate_whatsapp_chats' ? 'comm_whatsapp_chats' : 'comm_whatsapp_campaigns',
      requestSummary: {
        campaign_id: typeof args.campaign_id === 'string' ? args.campaign_id : null,
        target_id: typeof args.target_id === 'string' ? args.target_id : null,
        argument_keys: Object.keys(args).sort(),
      },
    });
    return toToolResult(expandedRead);
  }
  const flowTemplateRead = await executeMcpFlowTemplateRead({ supabase, toolName: name, args });
  if (flowTemplateRead) {
    await writeAuditLog({ supabase, toolName: name, actor,
      resourceName: 'integration_settings',
      requestSummary: { argument_keys: Object.keys(args).sort(), template_id: typeof args.template_id === 'string' ? args.template_id : null },
    });
    return toToolResult(flowTemplateRead);
  }
  const publicContentResult = await executeMcpPublicContentAction({
    supabase,
    toolName: name,
    arguments: args,
    actor: { actor, actorId: actorId ?? '' },
  });
  if (publicContentResult) {
    const resourceName = name.includes('form') ? (name.includes('submission') ? 'public_form_submissions' : 'public_forms')
      : name.includes('blog') ? 'blog_posts' : 'public_link_items';
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName,
      requestSummary: {
        argument_keys: Object.keys(args).sort(),
        form_id: UUID.test(text(args.form_id)) ? text(args.form_id) : undefined,
        post_id: UUID.test(text(args.post_id)) ? text(args.post_id) : undefined,
        page: Number.isInteger(args.page) ? args.page : undefined,
        page_size: Number.isInteger(args.page_size) ? args.page_size : undefined,
      },
    });
    return toToolResult(publicContentResult);
  }
  const analyticsResult = await executeMcpAnalyticsReadAction({ supabase, toolName: name, arguments: args });
  if (analyticsResult) {
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName: name.includes('production') ? 'production_activities' : 'contracts',
      requestSummary: {
        start_date: text(args.start_date) || undefined,
        end_date: text(args.end_date) || undefined,
        operator_user_id: UUID.test(text(args.operator_user_id)) ? text(args.operator_user_id) : undefined,
        page: Number.isInteger(args.page) ? args.page : undefined,
        page_size: Number.isInteger(args.page_size) ? args.page_size : undefined,
      },
    });
    return toToolResult(analyticsResult);
  }
  const configAdminResult = await executeMcpConfigAdminReadAction({ supabase, toolName: name, arguments: args });
  if (configAdminResult) {
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName: name.includes('configuration_catalog') ? text(args.category) : 'system_settings',
      requestSummary: {
        category: CONFIGURATION_CATEGORIES.includes(text(args.category) as (typeof CONFIGURATION_CATEGORIES)[number]) ? text(args.category) : undefined,
        page: Number.isInteger(args.page) ? args.page : undefined,
        page_size: Number.isInteger(args.page_size) ? args.page_size : undefined,
      },
    });
    return toToolResult(configAdminResult);
  }
  const aiConfigResult = await executeMcpAiConfigReadAction({ supabase, toolName: name, arguments: args });
  if (aiConfigResult) {
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName: name.includes('model_catalog') ? 'ai_models' : 'ai_feature_configs',
      requestSummary: {
        feature_id: UUID.test(text(args.feature_id)) ? text(args.feature_id) : undefined,
        include_disabled: typeof args.include_disabled === 'boolean' ? args.include_disabled : undefined,
        page: Number.isInteger(args.page) ? args.page : undefined,
        page_size: Number.isInteger(args.page_size) ? args.page_size : undefined,
      },
    });
    return toToolResult(aiConfigResult);
  }
  const userAccessResult = await executeMcpUserAccessReadAction({ supabase, toolName: name, arguments: args });
  if (userAccessResult) {
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName: name.includes('permission') ? 'profile_permissions' : name.includes('profile') ? 'access_profiles' : 'user_profiles',
      requestSummary: {
        user_id: UUID.test(text(args.user_id)) ? text(args.user_id) : undefined,
        role: /^[a-z0-9-]{1,50}$/.test(text(args.role)) ? text(args.role) : undefined,
        page: Number.isInteger(args.page) ? args.page : undefined,
        page_size: Number.isInteger(args.page_size) ? args.page_size : undefined,
        search_provided: Boolean(text(args.search)),
      },
    });
    return toToolResult(userAccessResult);
  }
  const aiSandboxResult = await executeMcpAiSandboxReadAction({ supabase, toolName: name, arguments: args });
  if (aiSandboxResult) {
    await writeAuditLog({
      supabase,
      toolName: name,
      actor,
      resourceName: name === 'kifer_list_ai_sandbox_conversations' ? 'ai_sandbox_conversations' : 'ai_sandbox_messages',
      requestSummary: {
        conversation_id: UUID.test(text(args.conversation_id)) ? text(args.conversation_id) : undefined,
        page: Number.isInteger(args.page) ? args.page : undefined,
        page_size: Number.isInteger(args.page_size) ? args.page_size : undefined,
        automated: typeof args.automated === 'boolean' ? args.automated : undefined,
      },
    });
    return toToolResult(aiSandboxResult);
  }
  const whatsappAdminResult = await executeMcpWhatsAppAdminReadAction({ supabase, toolName: name, actor: { actor, actorId: actorId ?? '' } });
  if (whatsappAdminResult) return toToolResult(whatsappAdminResult);
  const whatsappAiResult = await executeMcpWhatsAppAiReadAction({ supabase, toolName: name, arguments: args, actor: { actor, actorId: actorId ?? '' } });
  if (whatsappAiResult) return toToolResult(whatsappAiResult);
  const whatsappContactResult = await executeMcpWhatsAppContactReadAction({ supabase, toolName: name, arguments: args, actor: { actor, actorId: actorId ?? '' } });
  if (whatsappContactResult) return toToolResult(whatsappContactResult);
  const whatsappQuickReplyResult = await executeMcpWhatsAppQuickReplyReadAction({ supabase, toolName: name, actor: { actor, actorId: actorId ?? '' } });
  if (whatsappQuickReplyResult) return toToolResult(whatsappQuickReplyResult);
  const trackingConfigResult = await executeMcpTrackingConfigReadAction({ supabase, toolName: name, actor: { actor, actorId: actorId ?? '' } });
  if (trackingConfigResult) return toToolResult(trackingConfigResult);
  const agendaResult = await executeMcpAgendaReadAction({ supabase, toolName: name, arguments: args, actor: { actor, actorId: actorId ?? '' } });
  if (agendaResult) return toToolResult(agendaResult);
  const commercialReadResult = await executeMcpCommercialReadAction({ supabase, toolName: name, arguments: args, actorId: actorId ?? '' });
  if (commercialReadResult) return toToolResult(commercialReadResult);
  let output: unknown;
  let resourceName: string | null = null;

  switch (name) {
    case 'kifer_list_resources':
      output = { resources: READABLE_TABLES, read_only: true, excluded: ['secrets', 'system_configurations', 'integration_settings', 'raw webhook archives', 'authentication/session tables'] };
      break;
    case 'kifer_list_records':
      resourceName = assertReadableTable(args.table);
      output = await listRecords(supabase, args);
      break;
    case 'kifer_get_record':
      resourceName = assertReadableTable(args.table);
      output = await getRecord(supabase, args);
      break;
    case 'kifer_search':
      output = await searchOperationalData(supabase, args);
      break;
    case 'kifer_get_lead_360':
      resourceName = 'leads';
      output = await getLead360(supabase, args, actorId ?? '');
      break;
    case 'kifer_get_whatsapp_transcript':
      resourceName = 'comm_whatsapp_messages';
      output = await getChatTranscript(supabase, args);
      break;
    case 'kifer_get_operational_overview':
      output = await getOperationalOverview(supabase);
      break;
    default:
      throw new Error('Ferramenta MCP desconhecida.');
  }

  await writeAuditLog({
    supabase,
    toolName: name,
    actor,
    resourceName,
    requestSummary: { argument_keys: Object.keys(args).sort(), filter_count: Array.isArray(args.filters) ? args.filters.length : 0 },
  });
  return toToolResult(output);
}

Deno.serve(async (request: Request) => {
  const oauthResponse = await handleOAuthRoute(request);
  if (oauthResponse) return oauthResponse;
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return new Response('Metodo nao permitido', { status: 405, headers: { ...jsonHeaders, Allow: 'POST, OPTIONS' } });

  const configuredToken = Deno.env.get('KIFER_MCP_ACCESS_TOKEN') || '';
  const legacyAuthenticated = Boolean(configuredToken) && equalTokens(getBearerToken(request), configuredToken);
  let actor = text(Deno.env.get('KIFER_MCP_ACTOR')) || 'chatgpt-mcp-admin';
  let actorId: string | null = null;
  let oauthScopes = new Set(['kifer.read']);
  if (!legacyAuthenticated) {
    try {
      const oauthPrincipal = await authenticateOAuthAccessToken(request);
      if (oauthPrincipal) {
        actor = oauthPrincipal.actor;
        actorId = oauthPrincipal.userId;
        oauthScopes = new Set(oauthPrincipal.scope.split(/\s+/).filter(Boolean));
      }
      else {
        return new Response('Nao autenticado.', {
          status: 401,
          headers: { ...jsonHeaders, 'WWW-Authenticate': getMcpOAuthChallenge(request) },
        });
      }
    } catch (error) {
      console.error('[chatgpt-mcp] falha ao validar OAuth:', error instanceof Error ? error.message : error);
      return new Response('Servico MCP indisponivel.', { status: 503, headers: jsonHeaders });
    }
  }
  let rpc: JsonRpcRequest;
  try {
    rpc = (await request.json()) as JsonRpcRequest;
  } catch {
    return errorResponse(null, -32700, 'JSON invalido.');
  }
  if (rpc.jsonrpc !== '2.0' || !rpc.method) return errorResponse(rpc.id, -32600, 'Requisicao JSON-RPC invalida.');

  if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202, headers: jsonHeaders });
  if (rpc.method === 'ping') return resultResponse(rpc.id, {});
  if (rpc.method === 'initialize') {
    return resultResponse(rpc.id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false, subscribe: false },
        prompts: { listChanged: false },
      },
      serverInfo: { name: 'kifer-saude-crm', version: '1.3.1' },
      instructions: 'Servidor do Kifer Saude para consultar e operar o CRM. O catálogo mostra todas as ferramentas, inclusive escritas. Pedidos do usuário podem autorizar ações individuais ou lotes; execute as ações já solicitadas e confira os resultados. kifer_get_connection_access diagnostica a autorização. Se uma escrita retornar mcp/www_authenticate, conclua o fluxo OAuth com leitura e escrita; a ferramenta existe, falta autorizar a conexão. Nunca use nem sugira SQL, RPC ou requisições arbitrárias.',
    });
  }
  if (rpc.method === 'tools/list') {
    return resultResponse(rpc.id, { tools: getMcpDiscoverableTools(exposedTools) });
  }
  if (rpc.method === 'resources/list') return resultResponse(rpc.id, { resources: MCP_RESOURCES });
  if (rpc.method === 'resources/read') {
    const result = readMcpResource(rpc.params?.uri, getMcpDiscoverableTools(discoveryTools));
    if (!result.ok) return errorResponse(rpc.id, -32602, result.message);
    return resultResponse(rpc.id, { contents: result.contents });
  }
  if (rpc.method === 'prompts/list') return resultResponse(rpc.id, { prompts: MCP_PROMPTS });
  if (rpc.method === 'prompts/get') {
    const result = getMcpPrompt(rpc.params?.name, rpc.params?.arguments);
    if (!result.ok) return errorResponse(rpc.id, -32602, result.message);
    return resultResponse(rpc.id, result.prompt);
  }
  if (rpc.method !== 'tools/call') return errorResponse(rpc.id, -32601, 'Metodo MCP nao suportado.');

  const toolName = text(rpc.params?.name);
  try {
    const scopeError = getMcpToolScopeError(exposedTools.find((tool) => tool.name === toolName), oauthScopes, getMcpOAuthChallenge(request, MCP_FULL_ACCESS_SCOPES, true));
    if (scopeError) return resultResponse(rpc.id, scopeError);
    if (toolName === MCP_CONNECTION_ACCESS_TOOL.name) return resultResponse(rpc.id, toToolResult(getMcpConnectionAccess(oauthScopes, exposedTools, actorId !== null)));
    const supabase = getSupabaseAdmin();
    const toolResult = await callTool(supabase, toolName, rpc.params?.arguments, actor, actorId, oauthScopes.has('kifer.write'));
    return resultResponse(rpc.id, toolResult);
  } catch (error) {
    console.error('[chatgpt-mcp] erro em tools/call', { toolName, error: error instanceof Error ? error.message : error });
    return resultResponse(rpc.id, {
      content: [{ type: 'text', text: error instanceof Error ? error.message : 'Erro interno ao executar a consulta.' }],
      isError: true,
    });
  }
});
