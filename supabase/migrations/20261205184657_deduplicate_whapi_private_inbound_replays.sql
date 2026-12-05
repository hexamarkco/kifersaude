-- Reconcile exact inbound replays delivered by WHAPI under a private chat ID.
CREATE OR REPLACE FUNCTION public.comm_whatsapp_persist_message(
  p_channel_id uuid,
  p_external_chat_id text,
  p_phone_number text,
  p_display_name text,
  p_push_name text,
  p_last_message_text text,
  p_last_message_direction text,
  p_last_message_at timestamptz,
  p_increment_unread boolean,
  p_external_message_id text,
  p_direction text,
  p_message_type text,
  p_delivery_status text,
  p_text_content text,
  p_created_by uuid,
  p_source text,
  p_sender_name text,
  p_sender_phone text,
  p_status_updated_at timestamptz,
  p_error_message text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_media_id text DEFAULT NULL,
  p_media_url text DEFAULT NULL,
  p_media_mime_type text DEFAULT NULL,
  p_media_file_name text DEFAULT NULL,
  p_media_size_bytes bigint DEFAULT NULL,
  p_media_duration_seconds integer DEFAULT NULL,
  p_media_caption text DEFAULT NULL
)
RETURNS TABLE(
  chat_id uuid,
  message_id uuid,
  inserted boolean,
  unread_count integer,
  summary_updated boolean
)
language plpgsql security definer set search_path = '' as $$
declare
  v_message_id text := p_external_message_id;
  v_provider text;
  v_native text;
  v_whapi_key text;
  v_chat_id uuid;
  v_matches text[];
  v_status public.comm_whatsapp_pending_message_statuses;
  v_media_id text := p_media_id;
  v_metadata jsonb := p_metadata;
begin
  if p_external_message_id ~ '^(zapi|uazapi):[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$' then
    v_provider := split_part(p_external_message_id, ':', 1);
    v_native := split_part(p_external_message_id, ':', 3);
  elsif p_external_message_id ~ '^[A-Za-z0-9._]{4,30}-[A-Za-z0-9._]{4,30}(-[A-Za-z0-9._]{2,30}){0,2}$' then
    v_provider := 'whapi';
    v_whapi_key := split_part(p_external_message_id, '-', 1);
    if length(v_whapi_key) in (14, 15, 22) then
      v_native := upper(encode(decode(translate(v_whapi_key, '._', '+/')
        || repeat('=', (4 - length(v_whapi_key) % 4) % 4), 'base64'), 'hex'));
    end if;
  end if;

  if v_provider is not null then
    if v_native ~ '^([0-9A-Fa-f]{20}|[0-9A-Fa-f]{22}|[0-9A-Fa-f]{32})$' then
      v_whapi_key := translate(rtrim(encode(decode(v_native, 'hex'), 'base64'), '='), '+/', '._');
    else
      v_whapi_key := null;
    end if;

    if v_native is not null then
      perform pg_advisory_xact_lock(hashtextextended('whatsapp-native-message:' || p_channel_id::text || ':' ||
        case when v_whapi_key is not null then upper(v_native) else v_native end, 0));
    end if;
    v_message_id := public.whatsapp_transport_resolve_message_alias(p_channel_id, p_external_message_id);

    if v_message_id = p_external_message_id and v_native is not null and not exists (
      select 1 from public.comm_whatsapp_messages m
      where m.channel_id = p_channel_id and m.external_message_id = p_external_message_id
    ) then
      v_chat_id := public.comm_whatsapp_resolve_canonical_chat_uuid(p_channel_id, p_external_chat_id);
      -- Native IDs are unique within the conversation and direction. The WHAPI
      -- component uses unpadded base64 with "." and "_" in place of "+" and "/".
      -- Limit WHAPI matches to the same time neighborhood and leave ambiguous matches alone.
      select array_agg(candidate.external_message_id) into v_matches
      from (
        select m.external_message_id from public.comm_whatsapp_messages m
        where m.channel_id = p_channel_id and m.chat_id = v_chat_id and m.direction = p_direction
          and m.external_message_id ~ '^(zapi|uazapi):'
          and (
            (v_provider <> 'whapi' and split_part(m.external_message_id, ':', 3) = v_native)
            or (v_provider = 'whapi' and m.message_at between p_last_message_at - interval '1 minute'
              and p_last_message_at + interval '1 minute'
              and upper(split_part(m.external_message_id, ':', 3)) = v_native
              and split_part(p_external_message_id, '-', 1) = v_whapi_key)
          )
        union all
        select m.external_message_id from public.comm_whatsapp_messages m
        where v_provider <> 'whapi' and v_whapi_key is not null
          and m.channel_id = p_channel_id and m.chat_id = v_chat_id and m.direction = p_direction
          and m.message_at between p_last_message_at - interval '1 minute' and p_last_message_at + interval '1 minute'
          and m.external_message_id ~ '^[A-Za-z0-9._]{4,30}-[A-Za-z0-9._]{4,30}(-[A-Za-z0-9._]{2,30}){0,2}$'
          and split_part(m.external_message_id, '-', 1) = v_whapi_key
      ) candidate;
      -- Reuse the original phone chat's message only when WHAPI supplies its
      -- inbound sender explicitly. This match applies to one message.
      if v_matches is null and v_provider = 'whapi' and p_direction = 'inbound'
        and p_external_chat_id ~ '^[0-9]{7,15}@lid$'
        and v_whapi_key = split_part(p_external_message_id, '-', 1)
        and (p_metadata->>'from') ~ '^[1-9][0-9]{7,14}(@(s\.whatsapp\.net|c\.us))?$'
        and split_part(p_metadata->>'from', '@', 1) <> split_part(p_external_chat_id, '@', 1)
        and (v_chat_id is null or exists (
          select 1 from public.comm_whatsapp_chats lid
          where lid.id = v_chat_id and lid.channel_id = p_channel_id
            and lid.external_chat_id = p_external_chat_id and nullif(lid.phone_digits, '') is null
            and lid.lead_id is null and not lid.identity_conflict
        ))
      then
        select array_agg(candidate.external_message_id) into v_matches
        from (
          select m.external_message_id
          from public.comm_whatsapp_messages m
          join public.comm_whatsapp_chats chat on chat.id = m.chat_id and chat.channel_id = m.channel_id
          join public.comm_whatsapp_channels channel on channel.id = m.channel_id
          where m.channel_id = p_channel_id and m.direction = 'inbound'
            and m.message_at = p_last_message_at
            and m.external_message_id ~ '^(zapi|uazapi):'
            and upper(split_part(m.external_message_id, ':', 3)) = v_native
            and m.message_type = p_message_type and m.text_content is not distinct from p_text_content
            and chat.external_chat_id = split_part(p_metadata->>'from', '@', 1) || '@s.whatsapp.net'
            and chat.phone_digits = split_part(p_metadata->>'from', '@', 1)
            and chat.phone_digits is distinct from channel.phone_number
            and not chat.is_group and not chat.identity_conflict
            and chat.deleted_at is null and chat.merged_into_chat_id is null
          limit 2
        ) candidate;
      end if;
      if cardinality(v_matches) = 1 and
        (case when v_matches[1] ~ '^(zapi|uazapi):' then split_part(v_matches[1], ':', 1) else 'whapi' end) <> v_provider then
        v_message_id := v_matches[1];
        insert into public.whatsapp_transport_message_aliases values (p_channel_id, p_external_message_id, v_message_id);
      end if;
    end if;

    if v_message_id <> p_external_message_id then
      select coalesce(m.media_id, v_media_id) into v_media_id from public.comm_whatsapp_messages m
        where m.channel_id = p_channel_id and m.external_message_id = v_message_id;
      v_metadata := jsonb_set(coalesce(p_metadata, '{}'::jsonb), '{provider}', to_jsonb(
        case when v_message_id ~ '^(zapi|uazapi):' then split_part(v_message_id, ':', 1) else 'whapi' end));
    end if;
  end if;
  return query select * from public.comm_whatsapp_persist_message_existing(
    p_channel_id, p_external_chat_id, p_phone_number, p_display_name,
    p_push_name, p_last_message_text, p_last_message_direction, p_last_message_at,
    p_increment_unread, v_message_id, p_direction, p_message_type,
    p_delivery_status, p_text_content, p_created_by, p_source,
    p_sender_name, p_sender_phone, p_status_updated_at, p_error_message,
    v_metadata, v_media_id, p_media_url, p_media_mime_type,
    p_media_file_name, p_media_size_bytes, p_media_duration_seconds, p_media_caption
  );
  if v_message_id <> p_external_message_id then
    delete from public.comm_whatsapp_pending_message_statuses
      where channel_id = p_channel_id and external_message_id = p_external_message_id returning * into v_status;
    if found then
      perform public.comm_whatsapp_update_message_status(p_channel_id, v_message_id, v_status.delivery_status,
        v_status.status_updated_at, v_status.error_message);
    end if;
  end if;
end;
$$;
