-- Keep the active provider and historical identifiers on first deployment.
alter table public.whatsapp_transport_state
  drop constraint whatsapp_transport_state_provider_check,
  add constraint whatsapp_transport_state_provider_check check (provider in ('whapi', 'zapi', 'uazapi'));

alter table public.whatsapp_transport_attempts
  drop constraint whatsapp_transport_attempts_provider_check,
  add constraint whatsapp_transport_attempts_provider_check check (provider in ('whapi', 'zapi', 'uazapi')),
  add column instance_id text;

alter table public.whatsapp_transport_diagnostics
  drop constraint whatsapp_transport_diagnostics_provider_check,
  add constraint whatsapp_transport_diagnostics_provider_check check (provider in ('whapi', 'zapi', 'uazapi')),
  add column webhook_verified boolean,
  add column recovery_revision integer,
  add column outage_started_at timestamptz,
  add column recovered_connection_at timestamptz,
  add column recovery_status text check (recovery_status in ('offline', 'recovering', 'available_history_imported')),
  add column recovery_offset integer not null default 0 check (recovery_offset >= 0),
  add column recovery_failures integer not null default 0,
  add column recovery_retry_at timestamptz,
  add column recovery_lease_until timestamptz,
  add column recovery_lease_id uuid,
  add column last_recovery_at timestamptz;

create or replace function public.whatsapp_transport_begin(
  p_revision integer, p_provider text, p_operation_key text default null
) returns jsonb language plpgsql set search_path = '' as $$
declare
  current_state public.whatsapp_transport_state;
  attempt public.whatsapp_transport_attempts;
begin
  select * into strict current_state from public.whatsapp_transport_state where singleton for update;
  if current_state.revision <> p_revision or current_state.provider <> p_provider then
    return jsonb_build_object('state', 'changed');
  end if;
  if p_operation_key is not null then
    select * into attempt from public.whatsapp_transport_attempts where operation_key = p_operation_key;
    if found then
      if attempt.provider <> p_provider or attempt.result is null or
        (attempt.instance_id is not null and attempt.instance_id is distinct from current_state.instance_id) then
        return jsonb_build_object('state', 'uncertain');
      end if;
      return jsonb_build_object('state', 'recorded', 'result', attempt.result);
    end if;
  end if;
  if p_provider = 'uazapi' and p_operation_key is not null and exists (
    select 1 from public.whatsapp_transport_diagnostics where provider = p_provider
      and instance_id = current_state.instance_id and recovery_revision = p_revision
      and recovery_status in ('offline', 'recovering')
  ) then
    return jsonb_build_object('state', 'recovering');
  end if;
  insert into public.whatsapp_transport_attempts (provider, operation_key, instance_id)
    values (p_provider, p_operation_key, current_state.instance_id) returning * into attempt;
  return jsonb_build_object('state', 'started', 'id', attempt.id);
end;
$$;

create or replace function public.whatsapp_transport_switch(
  p_revision integer, p_provider text, p_actor_id uuid, p_phone text,
  p_instance_id text default null, p_transfer_pending boolean default false
) returns integer language plpgsql set search_path = '' as $$
declare
  current_state public.whatsapp_transport_state;
begin
  select * into strict current_state from public.whatsapp_transport_state where singleton for update;
  if current_state.revision <> p_revision then
    raise exception 'O provedor mudou. Atualize a tela e verifique novamente.';
  end if;
  if current_state.provider = p_provider then
    return current_state.revision;
  end if;
  if p_provider in ('zapi', 'uazapi') and (p_instance_id is null or p_instance_id !~ '^[A-Za-z0-9_.-]{1,128}$') then
    raise exception 'A instância de destino precisa ser confirmada.';
  end if;
  lock table public.comm_whatsapp_send_requests, public.comm_whatsapp_campaigns,
    public.comm_whatsapp_campaign_step_dispatches, public.comm_whatsapp_scheduled_messages,
    public.comm_whatsapp_scheduled_sequences, public.comm_whatsapp_scheduled_sequence_steps, public.ai_autonomous_reply_jobs,
    public.auto_contact_flow_jobs in share mode nowait;
  if not exists (
    select 1 from public.comm_whatsapp_channels
    where slug = 'primary' and phone_number = p_phone
  ) then
    raise exception 'O número confirmado precisa ser o mesmo do canal principal.';
  end if;
  if exists (select 1 from public.whatsapp_transport_attempts where finished_at is null and not uncertain
        and started_at > now() - interval '5 minutes')
    or exists (select 1 from public.comm_whatsapp_send_requests where status = 'sending'
        and updated_at > now() - interval '5 minutes')
    or exists (select 1 from public.comm_whatsapp_campaign_step_dispatches where status = 'sending')
    or exists (select 1 from public.comm_whatsapp_scheduled_messages where status = 'sending')
    or exists (select 1 from public.comm_whatsapp_scheduled_sequence_steps where status = 'processing')
    or exists (select 1 from public.ai_autonomous_reply_jobs where status = 'processing')
    or exists (select 1 from public.auto_contact_flow_jobs where status = 'processing') then
    raise exception 'Há envios ou automações em andamento. Aguarde a conclusão da tentativa antes de trocar.';
  end if;
  if not p_transfer_pending and (
    exists (select 1 from public.whatsapp_transport_attempts where finished_at is null and (uncertain or operation_key is not null))
    or exists (select 1 from public.comm_whatsapp_send_requests where status = 'sending')
    or exists (select 1 from public.comm_whatsapp_campaigns where status in ('queued', 'scheduled', 'running', 'paused'))
    or exists (select 1 from public.comm_whatsapp_campaign_step_dispatches where status = 'uncertain')
    or exists (select 1 from public.comm_whatsapp_scheduled_messages where status = 'scheduled'
        or (status = 'failed' and next_retry_at is not null))
    or exists (select 1 from public.comm_whatsapp_scheduled_sequences where status in ('scheduled', 'running', 'paused'))
    or exists (select 1 from public.ai_autonomous_reply_jobs where status = 'pending')
    or exists (select 1 from public.auto_contact_flow_jobs where status in ('pending', 'scheduled'))) then
    raise exception 'Há envios, campanhas ou automações pendentes. Conclua ou revise as filas antes da troca.';
  end if;
  -- Preserve legacy reservations that may predate the dispatch ledger.
  insert into public.whatsapp_transport_attempts (provider, operation_key, uncertain)
    select current_state.provider, 'inbox:' || channel_id || ':' || client_request_id, true
    from public.comm_whatsapp_send_requests where status = 'sending'
    on conflict (operation_key) do nothing;
  update public.whatsapp_transport_state
    set provider = p_provider, instance_id = p_instance_id, revision = current_state.revision + 1, changed_at = now()
    where singleton;
  if p_provider = 'uazapi' then
    update public.whatsapp_transport_diagnostics set
      recovery_revision = current_state.revision + 1, outage_started_at = null, recovered_connection_at = null,
      recovery_status = null, recovery_offset = 0, recovery_failures = 0, recovery_retry_at = null,
      recovery_lease_id = null, recovery_lease_until = null, last_recovery_at = null
    where provider = p_provider and instance_id = p_instance_id;
  end if;
  insert into public.whatsapp_transport_switches (revision, previous_provider, provider, actor_id, phone, instance_id, transfer_pending)
    values (current_state.revision + 1, current_state.provider, p_provider, p_actor_id, p_phone, p_instance_id, p_transfer_pending);
  return current_state.revision + 1;
end;
$$;


create function public.whatsapp_transport_note_uazapi_outage(p_revision integer, p_observed_at timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  current_state public.whatsapp_transport_state;
begin
  select * into strict current_state from public.whatsapp_transport_state where singleton for update;
  if current_state.provider <> 'uazapi' or current_state.revision <> p_revision then
    return;
  end if;
  update public.whatsapp_transport_diagnostics
  set connected = false, checked_at = p_observed_at,
    outage_started_at = case when recovery_status in ('offline', 'recovering')
      then coalesce(outage_started_at, p_observed_at) else p_observed_at end,
    recovery_status = 'offline', recovery_offset = 0, recovered_connection_at = null,
    recovery_retry_at = null, recovery_lease_id = null, recovery_lease_until = null,
    error = 'Envios pausados até confirmar a reconexão.'
  where provider = 'uazapi' and instance_id = current_state.instance_id and recovery_revision = p_revision
    and (checked_at is null or checked_at <= p_observed_at);
end;
$$;
revoke execute on function public.whatsapp_transport_note_uazapi_outage(integer, timestamptz) from public, anon, authenticated;
grant execute on function public.whatsapp_transport_note_uazapi_outage(integer, timestamptz) to service_role;

create function public.whatsapp_transport_request_uazapi_history(p_revision integer)
returns void language plpgsql set search_path = '' as $$
declare
  current_state public.whatsapp_transport_state;
begin
  select * into strict current_state from public.whatsapp_transport_state where singleton for update;
  if current_state.provider <> 'uazapi' or current_state.revision <> p_revision then
    raise exception 'O provedor mudou.';
  end if;
  update public.whatsapp_transport_diagnostics
  set recovery_status = 'recovering', outage_started_at = now() - interval '24 hours',
    recovered_connection_at = now(), recovery_offset = 0, recovery_failures = 0, recovery_retry_at = null,
    recovery_lease_id = null, recovery_lease_until = null
  where provider = 'uazapi' and instance_id = current_state.instance_id and recovery_revision = p_revision
    and (recovery_status is null or recovery_status = 'available_history_imported');
end;
$$;
revoke execute on function public.whatsapp_transport_request_uazapi_history(integer) from public, anon, authenticated;
grant execute on function public.whatsapp_transport_request_uazapi_history(integer) to service_role;
