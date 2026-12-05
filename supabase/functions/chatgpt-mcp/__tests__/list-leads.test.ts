import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.4';
import { executeMcpListLeads, MCP_LIST_LEADS_TOOL } from '../list-leads';
import { toMcpToolResult } from '../tool-result';
import { attachMcpOAuthSecuritySchemes } from '../mcp-discovery';

const id = '00000000-0000-4000-8000-000000000001';
const lead = { id, nome_completo: 'Lead exemplo', telefone: '21900000000', status: 'Atendimento', status_id: id, origem: 'Meta Ads', origem_id: id, responsavel_id: id, created_at: '2026-11-12T00:00:00+00:00', ultimo_contato: null, proximo_retorno: null, arquivado: false, chat_id: null, autonomous_attendance_status: null, inbound_message_count: 0, outbound_message_count: 0, last_inbound_at: null, last_message_direction: null };
function client(leads = [lead], total = leads.length) {
  const rpc = vi.fn().mockResolvedValue({ data: { leads, total }, error: null });
  return { rpc, supabase: { rpc } as unknown as SupabaseClient };
}
describe('kifer_list_leads', () => {
  it('is strictly read-only and uses the read scope', () => {
    expect(MCP_LIST_LEADS_TOOL.inputSchema).toMatchObject({ additionalProperties: false });
    expect(attachMcpOAuthSecuritySchemes([MCP_LIST_LEADS_TOOL])[0].securitySchemes?.[0].scopes).toEqual(['kifer.read']);
  });
  it.each([
    [{ origem_id: id }, { p_origem_id: id }],
    [{ origem_id: id, created_at_de: '2026-11-12T00:00:00-03:00', created_at_ate: '2026-12-04T23:59:59-03:00' }, { p_origem_id: id, p_created_at_de: '2026-11-12T00:00:00-03:00', p_created_at_ate: '2026-12-04T23:59:59-03:00' }],
    [{ status: 'Atendimento' }, { p_status: 'Atendimento' }],
    [{ status_id: id, arquivado: false, responsavel_id: id }, { p_status_id: id, p_arquivado: false, p_responsavel_id: id }],
  ])('passes closed filters to one RPC (%j)', async (args, expected) => {
    const { rpc, supabase } = client();
    await executeMcpListLeads(supabase, args);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('mcp_list_leads', expect.objectContaining(expected));
  });
  it('preserves empty chats and pagination metadata', async () => {
    const { rpc, supabase } = client([lead], 51);
    expect(await executeMcpListLeads(supabase, { page: 2, page_size: 50 })).toEqual({ success: true, page: 2, page_size: 50, total: 51, leads: [lead] });
    expect(rpc).toHaveBeenCalledWith('mcp_list_leads', expect.objectContaining({ p_page: 2, p_page_size: 50, p_arquivado: null, p_order_by: 'created_at', p_ascending: false }));
  });
  it.each([{ origem_id: 'bad' }, { status_id: 'bad' }, { responsavel_id: 'bad' }, { page_size: 0 }, { page_size: 101 }, { page_size: '50' }, { page: 0 }, { status: 'Atendimento', status_id: id }, { created_at_de: '2026-02-30T00:00:00Z' }, { created_at_de: '2026-11-12T24:00:00Z' }, { created_at_de: '2026-11-12' }, { extra: true }, [], null])('rejects invalid input without querying (%j)', async (args) => {
    const { rpc, supabase } = client();
    expect(await executeMcpListLeads(supabase, args)).toMatchObject({ success: false, error_code: 'INVALID_INPUT' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('encodes a full 100-lead page losslessly within the shared limit', async () => {
    const data = Array.from({ length: 100 }, (_, i) => ({ ...lead, id: id.slice(0, -3) + String(i).padStart(3, '0'), nome_completo: 'Nome '.repeat(12) + i, chat_id: id.slice(0, -4) + '1' + String(i).padStart(3, '0'), autonomous_attendance_status: 'active', ultimo_contato: lead.created_at, proximo_retorno: lead.created_at, last_inbound_at: lead.created_at, last_message_direction: 'inbound', inbound_message_count: i, outbound_message_count: i + 1 }));
    const { supabase } = client(data as unknown as typeof lead[]);
    const output = toMcpToolResult(await executeMcpListLeads(supabase, { page_size: 100 }));
    expect(output.content[0].text.length).toBeLessThanOrEqual(40000);
    const decoded = JSON.parse(output.content[0].text);
    expect(decoded.encoding).toBe('columns');
    expect(decoded.leads.map((row: unknown[]) => Object.fromEntries(decoded.columns.map((key: string, i: number) => [key, key in decoded.dictionaries ? decoded.dictionaries[key][Number(row[i])] : row[i]])))).toEqual(data);
  });
});
