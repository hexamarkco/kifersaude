BEGIN;

CREATE FUNCTION public.comm_whatsapp_record_call(
  p_channel_id uuid,
  p_external_id text,
  p_chat_jid text,
  p_phone text,
  p_display_name text,
  p_call_direction text,
  p_state text,
  p_priority integer,
  p_occurred_at timestamptz,
  p_started_at timestamptz,
  p_video boolean,
  p_duration_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_existing public.comm_whatsapp_messages%ROWTYPE;
  v_call jsonb;
  v_text text;
BEGIN
  -- Serialize phases of the same call, including the first insert.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'comm-whatsapp-call:' || p_channel_id::text || ':' || p_external_id, 0
  ));

  SELECT * INTO v_existing
  FROM public.comm_whatsapp_messages
  WHERE channel_id = p_channel_id AND external_message_id = p_external_id;

  v_call := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'direction', p_call_direction,
    'state', p_state,
    'priority', p_priority,
    'event_at', p_occurred_at,
    'video', p_video,
    'duration_seconds', p_duration_seconds
  ));

  IF v_existing.id IS NOT NULL THEN
    IF v_existing.message_type <> 'call'
      OR v_existing.direction <> 'system'
      OR (v_existing.metadata->'call'->>'priority')::integer >= p_priority
      OR (p_call_direction IS NOT NULL AND v_existing.metadata->'call'->>'direction' <> p_call_direction)
      OR (p_chat_jid IS NOT NULL AND public.comm_whatsapp_resolve_canonical_chat_uuid(p_channel_id, p_chat_jid)
        IS DISTINCT FROM public.comm_whatsapp_resolve_chat_uuid(v_existing.chat_id))
    THEN
      RETURN false;
    END IF;

    UPDATE public.comm_whatsapp_messages
    SET metadata = pg_catalog.jsonb_set(metadata, '{call}', (metadata->'call') || v_call),
        message_at = COALESCE(p_started_at, message_at),
        status_updated_at = GREATEST(p_occurred_at, status_updated_at)
    WHERE id = v_existing.id;
    RETURN true;
  END IF;

  -- Some final events contain only a call ID. They can update a routed call.
  IF p_chat_jid IS NULL OR p_call_direction IS NULL THEN
    RETURN false;
  END IF;

  v_text := CASE p_call_direction WHEN 'outbound' THEN 'Ligação realizada' ELSE 'Ligação recebida' END;
  RETURN (
    SELECT result.inserted
    FROM public.comm_whatsapp_persist_message(
      p_channel_id => p_channel_id,
      p_external_chat_id => p_chat_jid,
      p_phone_number => p_phone,
      p_display_name => p_display_name,
      p_push_name => NULL,
      p_last_message_text => NULL,
      p_last_message_direction => 'system',
      p_last_message_at => COALESCE(p_started_at, p_occurred_at),
      p_increment_unread => false,
      p_external_message_id => p_external_id,
      p_direction => 'system',
      p_message_type => 'call',
      p_delivery_status => 'received',
      p_text_content => v_text,
      p_created_by => NULL,
      p_source => NULL,
      p_sender_name => NULL,
      p_sender_phone => NULL,
      p_status_updated_at => p_occurred_at,
      p_error_message => NULL,
      p_metadata => pg_catalog.jsonb_build_object('call', v_call)
    ) AS result
  );
END;
$$;

REVOKE ALL ON FUNCTION public.comm_whatsapp_record_call(uuid, text, text, text, text, text, text, integer, timestamptz, timestamptz, boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.comm_whatsapp_record_call(uuid, text, text, text, text, text, text, integer, timestamptz, timestamptz, boolean, integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
