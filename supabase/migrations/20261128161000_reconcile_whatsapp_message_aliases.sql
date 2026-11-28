-- The external IDs remain stable for existing messages. Deduplication across
-- Uazapi and Z-API requires a native WhatsApp ID, direction, and canonical chat.
-- WHAPI Cloud presents an opaque composite ID and is deliberately excluded.
create table public.whatsapp_transport_message_aliases (
  channel_id uuid not null references public.comm_whatsapp_channels(id),
  alias_id text not null,
  canonical_external_id text not null,
  primary key (channel_id, alias_id)
);
alter table public.whatsapp_transport_message_aliases enable row level security;
revoke all on public.whatsapp_transport_message_aliases from public, anon, authenticated;
grant select, insert on public.whatsapp_transport_message_aliases to service_role;

create index whatsapp_transport_native_message_lookup on public.comm_whatsapp_messages
  (channel_id, chat_id, direction, split_part(external_message_id, ':', 3))
  where external_message_id ~ '^(zapi|uazapi):';

create function public.whatsapp_transport_resolve_message_alias(p_channel_id uuid, p_external_id text)
returns text language sql stable set search_path = '' as $$
  select coalesce((
    select canonical_external_id from public.whatsapp_transport_message_aliases
    where channel_id = p_channel_id and alias_id = p_external_id
  ), p_external_id);
$$;
revoke execute on function public.whatsapp_transport_resolve_message_alias(uuid, text) from public, anon, authenticated;
grant execute on function public.whatsapp_transport_resolve_message_alias(uuid, text) to service_role;

alter function public.comm_whatsapp_persist_message(uuid, text, text, text, text, text, text, timestamptz, boolean, text, text, text, text, text, uuid, text, text, text, timestamptz, text, jsonb, text, text, text, text, bigint, integer, text) rename to comm_whatsapp_persist_message_existing;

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
  v_chat_id uuid;
  v_matches text[];
  v_status public.comm_whatsapp_pending_message_statuses;
  v_media_id text := p_media_id;
  v_metadata jsonb := p_metadata;
begin
  if p_external_message_id ~ '^(zapi|uazapi):[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$' then
    v_provider := split_part(p_external_message_id, ':', 1);
    v_native := split_part(p_external_message_id, ':', 3);
    perform pg_advisory_xact_lock(hashtextextended('whatsapp-native-message:' || p_channel_id::text || ':' || v_native, 0));
    v_message_id := public.whatsapp_transport_resolve_message_alias(p_channel_id, p_external_message_id);
    if v_message_id = p_external_message_id then
      v_chat_id := public.comm_whatsapp_resolve_canonical_chat_uuid(p_channel_id, p_external_chat_id);
      select array_agg(m.external_message_id) into v_matches from public.comm_whatsapp_messages m
      where m.channel_id = p_channel_id and m.chat_id = v_chat_id and m.direction = p_direction
        and m.external_message_id ~ '^(zapi|uazapi):'
        and split_part(m.external_message_id, ':', 3) = v_native;
      if cardinality(v_matches) = 1 and split_part(v_matches[1], ':', 1) <> v_provider then
        v_message_id := v_matches[1];
        insert into public.whatsapp_transport_message_aliases values (p_channel_id, p_external_message_id, v_message_id);
      end if;
    end if;
    if v_message_id <> p_external_message_id then
      select coalesce(m.media_id, v_media_id) into v_media_id from public.comm_whatsapp_messages m
        where m.channel_id = p_channel_id and m.external_message_id = v_message_id;
      v_metadata := jsonb_set(coalesce(p_metadata, '{}'::jsonb), '{provider}', to_jsonb(split_part(v_message_id, ':', 1)));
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
revoke execute on function public.comm_whatsapp_persist_message(uuid, text, text, text, text, text, text, timestamptz, boolean, text, text, text, text, text, uuid, text, text, text, timestamptz, text, jsonb, text, text, text, text, bigint, integer, text) from public, anon, authenticated;
grant execute on function public.comm_whatsapp_persist_message(uuid, text, text, text, text, text, text, timestamptz, boolean, text, text, text, text, text, uuid, text, text, text, timestamptz, text, jsonb, text, text, text, text, bigint, integer, text) to service_role;
revoke execute on function public.comm_whatsapp_persist_message_existing(uuid, text, text, text, text, text, text, timestamptz, boolean, text, text, text, text, text, uuid, text, text, text, timestamptz, text, jsonb, text, text, text, text, bigint, integer, text) from public, anon, authenticated, service_role;
