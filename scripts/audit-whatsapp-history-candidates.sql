-- Read-only candidate review. Run in the authorized Supabase SQL editor.
-- Never use a matching name, sender hint or text overlap as automatic merge proof.
-- IDs/counts only: do not export message contents, phone numbers or contact names.
with unresolved as (
  select c.id,c.channel_id,c.external_chat_id,c.identity_conflict,c.lead_id
  from public.comm_whatsapp_chats c
  where c.deleted_at is null and c.merged_into_chat_id is null and not c.is_group
    and c.external_chat_id like '%@lid'
    and not exists (
      select 1 from public.comm_whatsapp_chat_identifiers i
      where i.channel_id=c.channel_id and i.chat_id=c.id
        and i.identifier_kind='wa_id' and i.is_verified
    )
), phone_chats as (
  select c.id,c.channel_id,c.external_chat_id,c.phone_digits,c.identity_conflict,c.lead_id
  from public.comm_whatsapp_chats c
  where c.deleted_at is null and c.merged_into_chat_id is null and not c.is_group
    and c.external_chat_id like '%@s.whatsapp.net' and coalesce(c.phone_digits,'')<>''
), signals as (
  select u.id,count(*) as total,
    count(*) filter(where m.metadata->>'chat_id' ~ '^[0-9]{10,15}@s\.whatsapp\.net$') as explicit_messages,
    count(distinct m.metadata->>'chat_id') as distinct_meta,min(m.metadata->>'chat_id') as meta_id,
    count(*) filter(where m.direction='inbound') as inbound,
    count(*) filter(where m.direction='inbound' and m.sender_phone ~ '^\+?[0-9]{10,15}$') as inbound_phone_count,
    count(distinct regexp_replace(m.sender_phone,'[^0-9]','','g')) filter(where m.direction='inbound' and m.sender_phone ~ '^\+?[0-9]{10,15}$') as distinct_senders,
    min(regexp_replace(m.sender_phone,'[^0-9]','','g')) filter(where m.direction='inbound' and m.sender_phone ~ '^\+?[0-9]{10,15}$') as sender
  from unresolved u join public.comm_whatsapp_messages m on m.chat_id=u.id group by u.id
), direct_signals as (
  select u.id,p.id as candidate,'sender_hint'::text as method,0::bigint as inbound_matches,0::bigint as outbound_matches,0::bigint as timestamps
  from unresolved u join signals s on s.id=u.id join phone_chats p on p.channel_id=u.channel_id and p.phone_digits=s.sender
  join public.comm_whatsapp_channels ch on ch.id=u.channel_id
  where s.distinct_senders=1 and not (public.comm_whatsapp_phone_lookup_keys(p.phone_digits) && public.comm_whatsapp_phone_lookup_keys(ch.phone_number))
  union all
  select u.id,p.id,'explicit_phone_history',s.inbound,0,0
  from unresolved u join signals s on s.id=u.id join phone_chats p on p.channel_id=u.channel_id and p.external_chat_id=s.meta_id
  join public.comm_whatsapp_channels ch on ch.id=u.channel_id
  where s.total=s.explicit_messages and s.distinct_meta=1 and s.inbound>=1
    and s.inbound=s.inbound_phone_count and s.distinct_senders=1 and s.sender=p.phone_digits
    and not (public.comm_whatsapp_phone_lookup_keys(p.phone_digits) && public.comm_whatsapp_phone_lookup_keys(ch.phone_number))
), text_matches as (
  select u.id,p.id as candidate,'exact_text_history'::text as method,
    count(distinct (a.direction,a.message_at,a.text_content)) filter(where a.direction='inbound') as inbound_matches,
    count(distinct (a.direction,a.message_at,a.text_content)) filter(where a.direction='outbound') as outbound_matches,
    count(distinct a.message_at) as timestamps
  from unresolved u join public.comm_whatsapp_messages a on a.chat_id=u.id and a.message_type='text' and length(btrim(a.text_content))>=15
  join public.comm_whatsapp_messages b on b.channel_id=a.channel_id and b.message_at=a.message_at and b.direction=a.direction and b.message_type=a.message_type and b.text_content=a.text_content
  join phone_chats p on p.id=b.chat_id and p.channel_id=u.channel_id
  join public.comm_whatsapp_channels ch on ch.id=u.channel_id
  where not (public.comm_whatsapp_phone_lookup_keys(p.phone_digits) && public.comm_whatsapp_phone_lookup_keys(ch.phone_number))
  group by u.id,p.id
), candidates as (
  select * from direct_signals union all select * from text_matches
), pairs as (
  select id,candidate, array_agg(distinct method order by method) as methods,
    max(inbound_matches) as inbound_matches,max(outbound_matches) as outbound_matches,max(timestamps) as timestamps
  from candidates group by id,candidate
), review as (
  select u.id as source_chat_id,p.candidate as target_chat_id,coalesce(s.total,0) as source_messages,
    p.methods,p.inbound_matches,p.outbound_matches,p.timestamps,
    count(p.candidate) over(partition by u.id) as candidate_count,
    u.identity_conflict or coalesce(t.identity_conflict,false) or
      (u.lead_id is not null and t.lead_id is not null and u.lead_id<>t.lead_id) as conflict
  from unresolved u left join signals s on s.id=u.id left join pairs p on p.id=u.id left join phone_chats t on t.id=p.candidate
)
select *,case
  when conflict or candidate_count>1 then 'ambiguous_or_conflict'
  when target_chat_id is null then 'no_candidate'
  when 'explicit_phone_history'=any(methods) then 'explicit_history_review'
  when inbound_matches>=3 and outbound_matches>=1 and timestamps>=4 then 'strong_text_history_review'
  when 'sender_hint'=any(methods) then 'sender_hint_only_review'
  else 'weak_text_history_review'
end as review_status
from review order by source_chat_id,target_chat_id;
