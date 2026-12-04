// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const migration = readFileSync('supabase/migrations/20261204212005_record_whatsapp_call_events.sql', 'utf8');
const channelId = '11111111-1111-1111-1111-111111111111';
const chatId = '22222222-2222-2222-2222-222222222222';
const jid = '5511977777777@s.whatsapp.net';
const callId = 'call:uazapi:test-instance:call-1';
const startedAt = '2026-12-04T13:00:00Z';
const offeredAt = '2026-12-04T13:00:02Z';

test('atualiza uma única ligação na conversa e mantém o resultado final diante de reentregas', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table comm_whatsapp_messages (
        id uuid primary key default gen_random_uuid(), chat_id uuid, channel_id uuid, external_message_id text,
        direction text, message_type text, text_content text, metadata jsonb, message_at timestamptz,
        status_updated_at timestamptz, unique (channel_id, external_message_id)
      );
      create function comm_whatsapp_resolve_canonical_chat_uuid(uuid, text) returns uuid language sql as $$
        select case when $2 = '${jid}' then '${chatId}'::uuid else null end
      $$;
      create function comm_whatsapp_resolve_chat_uuid(uuid) returns uuid language sql as $$ select $1 $$;
      create function comm_whatsapp_persist_message(
        p_channel_id uuid, p_external_chat_id text, p_phone_number text, p_display_name text, p_push_name text,
        p_last_message_text text, p_last_message_direction text, p_last_message_at timestamptz,
        p_increment_unread boolean, p_external_message_id text, p_direction text, p_message_type text,
        p_delivery_status text, p_text_content text, p_created_by uuid, p_source text, p_sender_name text,
        p_sender_phone text, p_status_updated_at timestamptz, p_error_message text, p_metadata jsonb
      ) returns table(inserted boolean) language plpgsql set search_path = public as $$
      begin
        if p_direction <> 'system' or p_increment_unread then
          raise exception 'Uma ligação não é mensagem do cliente';
        end if;
        insert into comm_whatsapp_messages (
          chat_id, channel_id, external_message_id, direction, message_type, text_content, metadata, message_at, status_updated_at
        ) values (
          comm_whatsapp_resolve_canonical_chat_uuid(p_channel_id, p_external_chat_id),
          p_channel_id, p_external_message_id, p_direction, p_message_type, p_text_content, p_metadata,
          p_last_message_at, p_status_updated_at
        );
        return query select true;
      end;
      $$;
      ${migration}
    `);
    const recordCall = (state: string, priority: number, chatJid: string | null, id = callId, direction = 'inbound') =>
      db.query<{ recorded: boolean }>(
        'select comm_whatsapp_record_call($1,$2,$3,null,null,$4,$5,$6,$7,$8,$9,$10) as recorded',
        [channelId, id, chatJid, direction, state, priority, offeredAt,
          priority === 5 ? startedAt : null, priority === 2 ? true : null, state === 'answered' ? 42 : null],
      ).then(({ rows }) => rows[0].recorded);

    await expect(recordCall('ringing', 2, jid)).resolves.toBe(true);
    await expect(recordCall('answered', 5, '5511966666666@s.whatsapp.net')).resolves.toBe(false);
    await expect(recordCall('answered', 5, null)).resolves.toBe(true);
    await expect(recordCall('ringing', 2, jid)).resolves.toBe(false);
    await expect(recordCall('answered', 5, null)).resolves.toBe(false);
    await expect(recordCall('answered', 5, null, 'call:uazapi:test-instance:unknown')).resolves.toBe(false);
    await expect(recordCall('missed', 5, jid, callId + '-outbound', 'outbound')).resolves.toBe(true);
    await expect(recordCall('ringing', 2, jid, callId + '-outbound', 'outbound')).resolves.toBe(false);

    const { rows } = await db.query('select direction, text_content, metadata, message_at, chat_id from comm_whatsapp_messages order by external_message_id');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      direction: 'system', text_content: 'Ligação recebida', chat_id: chatId, message_at: new Date(startedAt),
      metadata: { call: { direction: 'inbound', state: 'answered', video: true, duration_seconds: 42 } },
    });
    expect(rows[1]).toMatchObject({
      direction: 'system', text_content: 'Ligação realizada', metadata: { call: { state: 'missed' } },
    });
    const access = await db.query(`
      select has_function_privilege('authenticated', oid, 'execute') as authenticated,
             has_function_privilege('anon', oid, 'execute') as anon,
             has_function_privilege('service_role', oid, 'execute') as service_role
      from pg_proc where proname = 'comm_whatsapp_record_call'
    `);
    expect(access.rows).toEqual([{ authenticated: false, anon: false, service_role: true }]);
  } finally {
    await db.close();
  }
});
