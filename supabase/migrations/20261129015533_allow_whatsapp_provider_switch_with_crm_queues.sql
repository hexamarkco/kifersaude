-- Os trabalhos na fila usam o provedor ativo quando o envio começa.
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
  lock table public.comm_whatsapp_send_requests,
    public.comm_whatsapp_campaign_step_dispatches, public.comm_whatsapp_scheduled_messages,
    public.comm_whatsapp_scheduled_sequence_steps, public.ai_autonomous_reply_jobs,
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
  -- O parâmetro legado registra o aceite de manter tentativas anteriores retidas.
  if not p_transfer_pending and (
    exists (select 1 from public.whatsapp_transport_attempts
      where finished_at is null and (uncertain or operation_key is not null))
    or exists (select 1 from public.comm_whatsapp_send_requests where status = 'sending')
    or exists (select 1 from public.comm_whatsapp_campaign_step_dispatches where status = 'uncertain')) then
    raise exception 'Há envios anteriores sem confirmação. Revise as tentativas ou confirme a troca com esses envios retidos.';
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

revoke execute on function public.whatsapp_transport_switch(integer, text, uuid, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.whatsapp_transport_switch(integer, text, uuid, text, text, boolean)
  to service_role;
