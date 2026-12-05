import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import type { McpToolDescriptor } from './mcp-discovery.ts';
import { MAX_TEXT_RESPONSE_LENGTH } from './tool-result.ts';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ORDER = ['created_at', 'ultimo_contato', 'nome_completo'] as const;
const properties = {
  origem_id: { type: 'string', format: 'uuid' },
  status: { type: 'string', minLength: 1, maxLength: 160, description: 'Nome exato do status; alternativa a status_id.' },
  status_id: { type: 'string', format: 'uuid' },
  responsavel_id: { type: 'string', format: 'uuid' },
  created_at_de: { type: 'string', format: 'date-time' },
  created_at_ate: { type: 'string', format: 'date-time' },
  arquivado: { type: 'boolean' },
  order_by: { type: 'string', enum: ORDER, default: 'created_at' },
  ascending: { type: 'boolean', default: false },
  page: { type: 'integer', minimum: 1, default: 1 },
  page_size: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
};

export const MCP_LIST_LEADS_TOOL: McpToolDescriptor = {
  name: 'kifer_list_leads',
  description: 'Lista leads para análise de funil e atendimento, filtrando por IDs de origem, status e responsável, período de criação e arquivamento. status aceita o nome exato como alternativa a status_id. Retorna paginação, total e métricas de mensagens do chat mais recente, sem conteúdo das conversas. Quando necessário, retorna encoding=columns com leads em linhas posicionais na ordem de columns; índices em campos de dictionaries referenciam seus valores. É somente leitura.',
  inputSchema: { type: 'object', additionalProperties: false, properties, not: { required: ['status', 'status_id'] } },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const COLUMNS = [
  'id', 'nome_completo', 'telefone', 'status', 'status_id', 'origem', 'origem_id',
  'responsavel_id', 'created_at', 'ultimo_contato', 'proximo_retorno', 'arquivado',
  'chat_id', 'autonomous_attendance_status', 'inbound_message_count', 'outbound_message_count',
  'last_inbound_at', 'last_message_direction',
] as const;
type LeadColumn = typeof COLUMNS[number];
type LeadRow = Record<LeadColumn, string | number | boolean | null>;
const fail = (error_code: string, message: string) => ({ success: false, error_code, message });
const invalid = (message: string) => fail('INVALID_INPUT', message);
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function validDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month >= 1 && month <= 12 && day >= 1 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

export function encodeLeadPage(leads: LeadRow[], page: number, pageSize: number, total: number) {
  const metadata = { success: true, page, page_size: pageSize, total };
  const normal = { ...metadata, leads };
  if (JSON.stringify(normal).length <= MAX_TEXT_RESPONSE_LENGTH) return normal;
  // Avoid repeating long field names and repeated UUIDs; no field or lead is dropped.
  const dictionaries: Partial<Record<LeadColumn, (string | number | boolean | null)[]>> = {};
  const rows = leads.map((lead) => COLUMNS.map((column) => lead[column]));
  for (const [index, column] of COLUMNS.entries()) {
    const values = [...new Set(rows.map((row) => row[index]))];
    const indices = new Map(values.map((value, i) => [value, i]));
    const encoded = rows.map((row) => indices.get(row[index])!);
    if (JSON.stringify(values).length + JSON.stringify(encoded).length + column.length + 8 < JSON.stringify(rows.map((row) => row[index])).length) {
      dictionaries[column] = values;
      rows.forEach((row, i) => { row[index] = encoded[i]; });
    }
  }
  const compact = { ...metadata, encoding: 'columns', columns: COLUMNS, dictionaries, leads: rows };
  if (JSON.stringify(compact).length <= MAX_TEXT_RESPONSE_LENGTH) return compact;
  // Text columns are unbounded in Postgres; fail explicitly rather than silently losing data.
  return fail('RESPONSE_TOO_LARGE', 'A página excede o limite de resposta mesmo compactada. Reduza page_size; nenhum lead foi truncado.');
}

export async function executeMcpListLeads(supabase: SupabaseClient, raw: unknown) {
  if (raw !== undefined && !isRecord(raw)) return invalid('Informe um objeto de filtros.');
  const args = raw ?? {};
  if (!isRecord(args) || Object.keys(args).some((key) => !Object.hasOwn(properties, key))) return invalid('Filtro não permitido.');
  for (const key of ['origem_id', 'status_id', 'responsavel_id']) {
    if (key in args && (typeof args[key] !== 'string' || !UUID.test(args[key] as string))) return invalid(key + ' deve ser UUID válido.');
  }
  if ('status' in args && (typeof args.status !== 'string' || !args.status.trim() || args.status.length > 160)) return invalid('status deve ser um nome válido.');
  if ('status' in args && 'status_id' in args) return invalid('Informe status ou status_id, não ambos.');
  for (const key of ['created_at_de', 'created_at_ate']) {
    if (key in args && !validDate(args[key])) return invalid(key + ' deve ser date-time com fuso horário.');
  }
  if (validDate(args.created_at_de) && validDate(args.created_at_ate) && Date.parse(args.created_at_de) > Date.parse(args.created_at_ate)) return invalid('O início do período deve ser anterior ou igual ao fim.');
  for (const key of ['arquivado', 'ascending']) {
    if (key in args && typeof args[key] !== 'boolean') return invalid(key + ' deve ser booleano.');
  }
  if ('order_by' in args && !ORDER.some((field) => field === args.order_by)) return invalid('order_by inválido.');
  const page = 'page' in args ? args.page : 1;
  const pageSize = 'page_size' in args ? args.page_size : 50;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) return invalid('page deve ser inteiro >= 1.');
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) return invalid('page_size deve ser inteiro de 1 a 100.');
  if (!Number.isSafeInteger((page - 1) * pageSize)) return invalid('Página fora do intervalo suportado.');
  const { data, error } = await supabase.rpc('mcp_list_leads', {
    p_origem_id: args.origem_id ?? null, p_status: typeof args.status === 'string' ? args.status.trim() : null,
    p_status_id: args.status_id ?? null, p_responsavel_id: args.responsavel_id ?? null,
    p_created_at_de: args.created_at_de ?? null, p_created_at_ate: args.created_at_ate ?? null,
    p_arquivado: args.arquivado ?? null, p_order_by: args.order_by ?? 'created_at',
    p_ascending: args.ascending ?? false, p_page: page, p_page_size: pageSize,
  });
  if (error || !isRecord(data) || !Array.isArray(data.leads) || typeof data.total !== 'number') return fail('DATABASE_ERROR', 'Não foi possível listar os leads.');
  return encodeLeadPage(data.leads as LeadRow[], page, pageSize, data.total);
}
