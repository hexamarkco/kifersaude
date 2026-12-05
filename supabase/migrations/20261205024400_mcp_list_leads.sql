-- Read-only, service-role-only RPC behind the existing MCP administrator check.
CREATE FUNCTION public.mcp_list_leads(
  p_origem_id uuid, p_status text, p_status_id uuid, p_responsavel_id uuid,
  p_created_at_de timestamptz, p_created_at_ate timestamptz, p_arquivado boolean,
  p_order_by text, p_ascending boolean, p_page bigint, p_page_size integer
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
WITH filtered AS MATERIALIZED (
  SELECT l.id, l.nome_completo, l.telefone, l.status, l.status_id, l.origem_id,
         l.responsavel_id, l.created_at, l.ultimo_contato, l.proximo_retorno, l.arquivado
  FROM public.leads l
  WHERE (p_origem_id IS NULL OR l.origem_id = p_origem_id)
    AND (p_status_id IS NULL OR l.status_id = p_status_id)
    AND (p_status IS NULL OR l.status = p_status)
    AND (p_responsavel_id IS NULL OR l.responsavel_id = p_responsavel_id)
    AND (p_created_at_de IS NULL OR l.created_at >= p_created_at_de)
    AND (p_created_at_ate IS NULL OR l.created_at <= p_created_at_ate)
    AND (p_arquivado IS NULL OR l.arquivado = p_arquivado)
), page_leads AS MATERIALIZED (
  SELECT f.*, row_number() OVER (ORDER BY
    CASE WHEN p_order_by = 'created_at' AND p_ascending THEN f.created_at END ASC NULLS LAST,
    CASE WHEN p_order_by = 'created_at' AND NOT p_ascending THEN f.created_at END DESC NULLS LAST,
    CASE WHEN p_order_by = 'ultimo_contato' AND p_ascending THEN f.ultimo_contato END ASC NULLS LAST,
    CASE WHEN p_order_by = 'ultimo_contato' AND NOT p_ascending THEN f.ultimo_contato END DESC NULLS LAST,
    CASE WHEN p_order_by = 'nome_completo' AND p_ascending THEN f.nome_completo END ASC NULLS LAST,
    CASE WHEN p_order_by = 'nome_completo' AND NOT p_ascending THEN f.nome_completo END DESC NULLS LAST,
    f.id) AS ordinal
  FROM filtered f
  ORDER BY ordinal
  LIMIT p_page_size OFFSET ((p_page - 1) * p_page_size)
), selected_chats AS MATERIALIZED (
  SELECT l.*, c.id AS chat_id, c.autonomous_attendance_status
  FROM page_leads l
  LEFT JOIN LATERAL (
    SELECT c.id, c.autonomous_attendance_status
    FROM public.comm_whatsapp_chats c
    WHERE c.lead_id = l.id
    ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC NULLS LAST, c.id DESC
    LIMIT 1
  ) c ON true
), message_stats AS (
  SELECT m.chat_id,
    count(*) FILTER (WHERE m.direction = 'inbound') AS inbound_message_count,
    count(*) FILTER (WHERE m.direction = 'outbound') AS outbound_message_count,
    max(m.message_at) FILTER (WHERE m.direction = 'inbound') AS last_inbound_at,
    (array_agg(m.direction ORDER BY m.message_at DESC NULLS LAST, m.created_at DESC NULLS LAST, m.id DESC))[1] AS last_message_direction
  FROM public.comm_whatsapp_messages m
  JOIN selected_chats c ON c.chat_id = m.chat_id
  GROUP BY m.chat_id
), result AS (
  SELECT c.*, o.nome AS origem,
    coalesce(m.inbound_message_count, 0) AS inbound_message_count,
    coalesce(m.outbound_message_count, 0) AS outbound_message_count,
    m.last_inbound_at, m.last_message_direction
  FROM selected_chats c
  LEFT JOIN public.lead_origens o ON o.id = c.origem_id
  LEFT JOIN message_stats m ON m.chat_id = c.chat_id
)
SELECT jsonb_build_object(
  'total', (SELECT count(*) FROM filtered),
  'leads', coalesce(jsonb_agg(to_jsonb(r) - 'ordinal' ORDER BY r.ordinal), '[]'::jsonb)
)
FROM result r;
$$;

REVOKE ALL ON FUNCTION public.mcp_list_leads(uuid, text, uuid, uuid, timestamptz, timestamptz, boolean, text, boolean, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_list_leads(uuid, text, uuid, uuid, timestamptz, timestamptz, boolean, text, boolean, bigint, integer) TO service_role;
