-- Honor explicit withdrawal during an active autonomous turn using the canonical permission policy.
-- Only the service worker may invoke this function; it verifies the original inbound and current job.
BEGIN;

CREATE OR REPLACE FUNCTION public.record_autonomous_commercial_opt_out(
  p_chat_id uuid, p_job_id uuid, p_source_message_id uuid, p_endpoint text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_chat public.comm_whatsapp_chats%ROWTYPE;
  v_message public.comm_whatsapp_messages%ROWTYPE;
  v_endpoint text;
  v_normalized text;
  v_policy public.contact_permission_policies%ROWTYPE;
  v_lead_id uuid;
  v_ambiguous boolean;
  v_evidence jsonb;
  v_now timestamptz := clock_timestamp();
BEGIN
  -- Respect the canonical conversation lock and existing turn freshness contract.
  IF public.comm_whatsapp_lock_canonical_chat_uuid(p_chat_id) IS DISTINCT FROM p_chat_id
    OR NOT COALESCE(public.ai_autonomous_turn_is_current(p_chat_id, p_job_id, p_source_message_id), false) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_chat FROM public.comm_whatsapp_chats
    WHERE id = p_chat_id AND deleted_at IS NULL AND merged_into_chat_id IS NULL
      AND autonomous_attendance_status = 'active';
  IF NOT FOUND THEN RETURN false; END IF;
  v_endpoint := regexp_replace(COALESCE(v_chat.phone_number, ''), '[^0-9]', '', 'g');
  IF v_endpoint !~ '^[0-9]{10,15}$'
    OR v_endpoint IS DISTINCT FROM regexp_replace(COALESCE(p_endpoint, ''), '[^0-9]', '', 'g') THEN
    RETURN false;
  END IF;
  SELECT * INTO v_message FROM public.comm_whatsapp_messages
    WHERE id = p_source_message_id AND chat_id = p_chat_id AND direction = 'inbound'
      AND message_type = 'text' AND COALESCE(delivery_status, '') NOT IN ('deleted','failed');
  IF NOT FOUND THEN RETURN false; END IF;
  -- Same narrow, anchored commands as isExplicitAttendanceExit; no substring opt-outs.
  v_normalized := btrim(regexp_replace(btrim(regexp_replace(lower(translate(COALESCE(v_message.text_content, ''),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
    'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')), '[[:space:]]+', ' ', 'g')), '[.!?]+$', ''));
  IF v_normalized !~ '^(sair|parar|stop|descadastrar|quero sair da lista|me retire da lista|me tire da lista|nao (quero|desejo) (mais )?receber (mais )?mensagens|nao me (mande|envie) mais mensagens|pare de me (mandar|enviar) mensagens|nao me chame mais|nao entre mais em contato)(,? por favor)?$' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp|' || v_endpoint || '|commercial', 0));
  SELECT * INTO v_policy FROM public.contact_permission_policies
    WHERE channel = 'whatsapp' AND endpoint_normalized = v_endpoint AND purpose_scope = 'commercial'
    FOR UPDATE;
  IF FOUND THEN
    -- Existing block is already effective; do not duplicate events or overwrite human decisions.
    IF v_policy.state = 'blocked' THEN RETURN true; END IF;
    IF v_policy.decision_at >= COALESCE(v_message.message_at, v_message.created_at) THEN RETURN false; END IF;
  END IF;
  SELECT match.lead_id, match.lead_match_ambiguous INTO v_lead_id, v_ambiguous
    FROM public._resolve_contact_permission_lead('whatsapp', v_endpoint, NULL) AS match;
  v_evidence := jsonb_build_object('source_chat_id', p_chat_id, 'source_message_id', p_source_message_id,
    'source_job_id', p_job_id, 'lead_id_at_decision', v_lead_id, 'lead_match_ambiguous', COALESCE(v_ambiguous,false));
  INSERT INTO public.contact_permission_policies AS policy (
    channel, endpoint_normalized, purpose_scope, lead_id, lead_match_ambiguous,
    state, source, reason, actor_user_id, evidence, decision_at, updated_at
  ) VALUES ('whatsapp', v_endpoint, 'commercial', v_lead_id, COALESCE(v_ambiguous,false),
    'blocked', 'inbound_keyword', 'Pedido explícito de saída no atendimento autônomo', NULL, v_evidence, v_now, v_now)
  ON CONFLICT (channel, endpoint_normalized, purpose_scope) DO UPDATE SET
    lead_id = EXCLUDED.lead_id, lead_match_ambiguous = EXCLUDED.lead_match_ambiguous,
    state = EXCLUDED.state, source = EXCLUDED.source, reason = EXCLUDED.reason,
    actor_user_id = NULL, evidence = EXCLUDED.evidence, decision_at = EXCLUDED.decision_at,
    updated_at = GREATEST(EXCLUDED.updated_at, policy.updated_at + interval '1 microsecond')
  WHERE policy.state <> 'blocked' AND policy.decision_at < COALESCE(v_message.message_at, v_message.created_at)
  RETURNING * INTO v_policy;
  IF NOT FOUND THEN
    RETURN EXISTS (SELECT 1 FROM public.contact_permission_policies
      WHERE channel = 'whatsapp' AND endpoint_normalized = v_endpoint AND purpose_scope = 'commercial' AND state = 'blocked');
  END IF;
  INSERT INTO public.contact_permission_events (
    policy_id, channel, endpoint_normalized, purpose_scope, lead_id, lead_match_ambiguous,
    state, source, reason, actor_user_id, evidence, event_type, occurred_at
  ) VALUES (v_policy.id, v_policy.channel, v_policy.endpoint_normalized, v_policy.purpose_scope,
    v_policy.lead_id, v_policy.lead_match_ambiguous, v_policy.state, v_policy.source, v_policy.reason,
    NULL, v_policy.evidence, 'autonomous_inbound_opt_out', v_now);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_autonomous_commercial_opt_out(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_autonomous_commercial_opt_out(uuid, uuid, uuid, text) TO service_role;
COMMIT;
