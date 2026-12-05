// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

const migration = (name: string) => readFileSync('supabase/migrations/' + name, 'utf8');
const baseline = migration('20261103122551_whatsapp_provider_dispatch.sql');
const additions = migration('20261128160000_add_uazapi_transport.sql');
const aliases = migration('20261128161000_reconcile_whatsapp_message_aliases.sql');
const whapiAliases = migration('20261204205620_reconcile_whapi_message_identifiers.sql');
const whapiPrivateReplays = migration('20261205184657_deduplicate_whapi_private_inbound_replays.sql');
const queueIndependentSwitch = migration('20261129015533_allow_whatsapp_provider_switch_with_crm_queues.sql');
const operator = '11111111-1111-1111-1111-111111111111';
const channel = '22222222-2222-2222-2222-222222222222';
const instance = 'uazapi-fixture';
const phone = '5511888888888';

test('mantém filas do CRM ao trocar de provedor e protege tentativas em andamento ou sem confirmação', async () => {
  const db = new PGlite();
  try {
    await db.exec([
      'create role anon; create role authenticated; create role service_role;',
      'create table comm_whatsapp_channels (id uuid primary key, slug text, phone_number text);',
      "insert into comm_whatsapp_channels values ('" + channel + "','primary','" + phone + "');",
      'create table comm_whatsapp_send_requests (channel_id uuid, client_request_id text, status text, updated_at timestamptz);',
      'create table comm_whatsapp_scheduled_messages (status text, next_retry_at timestamptz);',
      ...['comm_whatsapp_campaigns', 'comm_whatsapp_campaign_step_dispatches', 'comm_whatsapp_scheduled_sequences',
        'comm_whatsapp_scheduled_sequence_steps', 'ai_autonomous_reply_jobs', 'auto_contact_flow_jobs']
        .map((table) => 'create table ' + table + ' (status text);'),
      baseline, additions, queueIndependentSwitch,
    ].join('\n'));

    const readState = () => db.query('select provider, revision from whatsapp_transport_state').then((r) => r.rows[0]);
    const transition = (provider: string, revision: number, instanceId: string | null, pending: boolean) =>
      db.query('select whatsapp_transport_switch($1, $2, $3, $4, $5, $6)', [revision, provider, operator, phone, instanceId, pending]);
    const reserve = (revision: number, provider: string, key: string) =>
      db.query<{ result: { state: string } }>('select whatsapp_transport_begin($1,$2,$3) as result', [revision, provider, key])
        .then((result) => result.rows[0]?.result.state);

    expect(await readState()).toEqual({ provider: 'whapi', revision: 0 });
    const queuedStatuses = {
      comm_whatsapp_campaigns: ['paused', 'queued', 'running', 'scheduled'],
      comm_whatsapp_scheduled_sequences: ['paused', 'running', 'scheduled'],
      comm_whatsapp_scheduled_sequence_steps: ['pending'],
      ai_autonomous_reply_jobs: ['pending'],
      auto_contact_flow_jobs: ['pending', 'scheduled'],
    };
    for (const [table, statuses] of Object.entries(queuedStatuses)) {
      for (const status of statuses) await db.query('insert into ' + table + ' values ($1)', [status]);
    }
    await db.exec("insert into comm_whatsapp_scheduled_messages values ('scheduled', null), ('failed', now())");
    await db.query("insert into whatsapp_transport_diagnostics(provider, instance_id) values ('uazapi', $1)", [instance]);
    await db.exec("insert into comm_whatsapp_campaign_step_dispatches values ('sending')");
    await expect(transition('uazapi', 0, instance, false)).rejects.toThrow('em andamento');
    await db.exec("update comm_whatsapp_campaign_step_dispatches set status = 'uncertain'");
    await expect(transition('uazapi', 0, instance, false)).rejects.toThrow('envios anteriores sem confirmação');
    await db.exec("update comm_whatsapp_campaign_step_dispatches set status = 'sent'");
    await transition('uazapi', 0, instance, false);
    expect(await readState()).toEqual({ provider: 'uazapi', revision: 1 });
    expect(await reserve(0, 'whapi', 'scheduled:fixture')).toBe('changed');
    expect(await reserve(1, 'uazapi', 'scheduled:fixture')).toBe('started');

    await expect(transition('whapi', 1, null, true)).rejects.toThrow('em andamento');
    await db.exec("update whatsapp_transport_attempts set uncertain = true where operation_key = 'scheduled:fixture'");
    await expect(transition('whapi', 1, null, false)).rejects.toThrow('envios anteriores sem confirmação');
    await db.query("insert into comm_whatsapp_send_requests values ($1, 'legacy', 'sending', now() - interval '10 minutes')", [channel]);
    await transition('whapi', 1, null, true);
    expect(await reserve(2, 'whapi', 'scheduled:fixture')).toBe('uncertain');
    expect(await reserve(2, 'whapi', 'inbox:' + channel + ':legacy')).toBe('uncertain');
    for (const [table, statuses] of Object.entries(queuedStatuses)) {
      expect((await db.query('select status from ' + table + ' order by status')).rows)
        .toEqual(statuses.map((status) => ({ status })));
    }
    expect((await db.query('select status, next_retry_at is not null as retry from comm_whatsapp_scheduled_messages order by status')).rows)
      .toEqual([{ status: 'failed', retry: true }, { status: 'scheduled', retry: false }]);
    expect((await db.query('select transfer_pending from whatsapp_transport_switches order by revision')).rows)
      .toEqual([{ transfer_pending: false }, { transfer_pending: true }]);

    await transition('uazapi', 2, instance, true);
    await db.exec('select whatsapp_transport_note_uazapi_outage(3, now())');
    expect(await reserve(3, 'uazapi', 'recover-first')).toBe('recovering');
    await db.exec("update whatsapp_transport_diagnostics set recovery_status = 'available_history_imported' where provider='uazapi'");
    expect(await reserve(3, 'uazapi', 'recover-first')).toBe('started');
    await db.exec('set role authenticated');
    await expect(transition('whapi', 3, null, true)).rejects.toThrow('permission denied');
    await expect(db.exec('select whatsapp_transport_note_uazapi_outage(3, now())')).rejects.toThrow('permission denied');
  } finally {
    await db.close();
  }
}, 30_000);

test('reconcilia ID nativo somente na mesma conversa canônica e preserva mensagens distintas com texto igual', async () => {
  const db = new PGlite();
  try {
    const persistDeclaration = aliases.slice(aliases.indexOf('CREATE OR REPLACE FUNCTION public.comm_whatsapp_persist_message('),
      aliases.indexOf("language plpgsql security definer set search_path = ''"));
    await db.exec([
      'create role anon; create role authenticated; create role service_role;',
      'create table comm_whatsapp_channels (id uuid primary key);',
      "insert into comm_whatsapp_channels values ('" + channel + "');",
      'create table comm_whatsapp_messages (id uuid primary key default gen_random_uuid(), channel_id uuid, chat_id uuid, direction text, external_message_id text, media_id text, message_at timestamptz, unique (channel_id, external_message_id));',
      'create table comm_whatsapp_pending_message_statuses (channel_id uuid, external_message_id text, delivery_status text, status_updated_at timestamptz, error_message text);',
      'create function comm_whatsapp_resolve_canonical_chat_uuid(uuid, text) returns uuid language sql as $$ select $2::uuid $$;',
      'create function comm_whatsapp_update_message_status(uuid,text,text,timestamptz,text) returns boolean language sql as $$ select true $$;',
      persistDeclaration + [
        'language sql as $$',
        'insert into public.comm_whatsapp_messages(channel_id, chat_id, direction, external_message_id, media_id, message_at)',
        'values (p_channel_id, p_external_chat_id::uuid, p_direction, p_external_message_id, p_media_id, p_last_message_at)',
        'on conflict (channel_id, external_message_id) do update set media_id = excluded.media_id',
        'returning chat_id, id, true, 0, true;',
        '$$;',
      ].join('\n'),
      aliases, whapiAliases,
    ].join('\n'));

    const firstChat = '33333333-3333-3333-3333-333333333333';
    const anotherChat = '44444444-4444-4444-4444-444444444444';
    const persist = (chat: string, id: string) => db.query(
      "select * from public.comm_whatsapp_persist_message($1,$2,null,null,null,'repetido','inbound',now(),false,$3,'inbound','text','received','repetido',null,null,null,null,now(),null)",
      [channel, chat, id],
    );
    await persist(firstChat, 'zapi:old:shared-native-id');
    await persist(firstChat, 'uazapi:new:shared-native-id');
    await persist(firstChat, 'uazapi:new:distinct-native-id');
    await persist(anotherChat, 'uazapi:other:shared-native-id');
    expect((await db.query('select external_message_id from comm_whatsapp_messages order by 1')).rows).toEqual([
      { external_message_id: 'uazapi:new:distinct-native-id' },
      { external_message_id: 'uazapi:other:shared-native-id' },
      { external_message_id: 'zapi:old:shared-native-id' },
    ]);
    expect((await db.query("select public.whatsapp_transport_resolve_message_alias($1,'uazapi:new:shared-native-id') as id", [channel])).rows)
      .toEqual([{ id: 'zapi:old:shared-native-id' }]);

    const nativeId = 'FBEFFF0123456789ABCD';
    const whapiKey = '..__ASNFZ4mrzQ';
    const firstWhapiId = whapiKey + '-oneRecipient';
    const secondWhapiId = whapiKey + '-anotherRecipient';
    await persist(firstChat, 'uazapi:new:' + nativeId);
    await persist(firstChat, firstWhapiId);
    await persist(firstChat, firstWhapiId);
    await persist(anotherChat, secondWhapiId);
    await persist(anotherChat, 'zapi:new:' + nativeId);
    expect((await db.query('select alias_id, canonical_external_id from whatsapp_transport_message_aliases where alias_id = any($1::text[]) order by alias_id',
      [[firstWhapiId, 'zapi:new:' + nativeId]])).rows).toEqual([
      { alias_id: firstWhapiId, canonical_external_id: 'uazapi:new:' + nativeId },
      { alias_id: 'zapi:new:' + nativeId, canonical_external_id: secondWhapiId },
    ]);
    expect((await db.query('select count(*)::integer as count from comm_whatsapp_messages')).rows).toEqual([{ count: 5 }]);
  } finally {
    await db.close();
  }
}, 30_000);

test('reaproveita somente a mensagem recebida cujo remetente e ID nativo confirmam o chat com telefone', async () => {
  const db = new PGlite();
  try {
    const persistDeclaration = aliases.slice(aliases.indexOf('CREATE OR REPLACE FUNCTION public.comm_whatsapp_persist_message('),
      aliases.indexOf("language plpgsql security definer set search_path = ''"));
    await db.exec([
      'create role anon; create role authenticated; create role service_role;',
      'create table comm_whatsapp_channels (id uuid primary key, phone_number text);',
      'create table comm_whatsapp_chats (id uuid primary key default gen_random_uuid(), channel_id uuid, external_chat_id text, phone_digits text, is_group boolean default false, identity_conflict boolean default false, lead_id uuid, deleted_at timestamptz, merged_into_chat_id uuid, unique(channel_id, external_chat_id));',
      'create table comm_whatsapp_messages (id uuid primary key default gen_random_uuid(), channel_id uuid, chat_id uuid, direction text, external_message_id text, media_id text, message_at timestamptz, message_type text, text_content text, unique(channel_id, external_message_id));',
      'create table comm_whatsapp_pending_message_statuses (channel_id uuid, external_message_id text, delivery_status text, status_updated_at timestamptz, error_message text);',
      'create function comm_whatsapp_resolve_canonical_chat_uuid(uuid, text) returns uuid language sql as $$ select id from public.comm_whatsapp_chats where channel_id = $1 and external_chat_id = $2 $$;',
      'create function comm_whatsapp_update_message_status(uuid,text,text,timestamptz,text) returns boolean language sql as $$ select true $$;',
      persistDeclaration + `
        language plpgsql as $$
        declare owner uuid;
        begin
          select m.chat_id into owner from public.comm_whatsapp_messages m
          where m.channel_id = p_channel_id and m.external_message_id = p_external_message_id;
          if found then
            return query select owner, m.id, false, 0, false from public.comm_whatsapp_messages m
            where m.channel_id = p_channel_id and m.external_message_id = p_external_message_id;
            return;
          end if;
          insert into public.comm_whatsapp_chats(channel_id, external_chat_id, phone_digits)
          values (p_channel_id, p_external_chat_id, p_phone_number)
          on conflict (channel_id, external_chat_id) do update set phone_digits = excluded.phone_digits
          returning id into owner;
          return query
          insert into public.comm_whatsapp_messages as m(channel_id, chat_id, direction, external_message_id, media_id, message_at, message_type, text_content)
          values (p_channel_id, owner, p_direction, p_external_message_id, p_media_id, p_last_message_at, p_message_type, p_text_content)
          returning m.chat_id, m.id, true, 0, true;
        end;
        $$;
      `,
      aliases, whapiAliases, whapiPrivateReplays,
    ].join('\n'));
    await db.query("insert into comm_whatsapp_channels values ($1, '5521000000000')", [channel]);
    await db.query(`insert into comm_whatsapp_chats(channel_id, external_chat_id, phone_digits)
      values ($1, $2, $3), ($1, '5541999900000@s.whatsapp.net', '5541999900000'), ($1, '76543210987654@lid', null)`,
    [channel, phone + '@s.whatsapp.net', phone]);

    const messageAt = '2026-12-04T18:00:00Z';
    const nativeId = 'FBEFFF0123456789ABCD';
    const whapiKey = '..__ASNFZ4mrzQ';
    const originalId = 'uazapi:fixture:' + nativeId;
    const phoneJid = phone + '@s.whatsapp.net';
    const persist = (chat: string, id: string, sender: string, options: {
      at?: string; direction?: string; type?: string; body?: string;
    } = {}) => db.query<{ chat_id: string; message_id: string; inserted: boolean }>(`
      select chat_id, message_id, inserted from public.comm_whatsapp_persist_message(
        $1,$2,$3,null,null,$4,$5,$6,true,$7,$5,$8,'received',$4,null,null,null,null,$6,null,$9::jsonb)
    `, [channel, chat, chat.endsWith('@lid') ? null : chat.split('@')[0], options.body ?? 'Mensagem',
      options.direction ?? 'inbound', options.at ?? messageAt, id, options.type ?? 'text', JSON.stringify({ from: sender })])
      .then((result) => result.rows[0]);

    const original = await persist(phoneJid, originalId, phone);
    await persist('5541999900000@s.whatsapp.net', 'uazapi:fixture-other:' + nativeId, '5541999900000', { body: 'Outra mensagem' });
    const replayId = whapiKey + '-validEcho';
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await persist('12345678901234@lid', replayId, phone)).toEqual({ ...original, inserted: false });
    }
    expect(await persist('76543210987654@lid', whapiKey + '-knownPrivate', phoneJid))
      .toEqual({ ...original, inserted: false });
    expect((await db.query("select count(*)::int as count from comm_whatsapp_chats where external_chat_id like '%@lid'")).rows)
      .toEqual([{ count: 1 }]);

    const separateMessages = [
      { chat: '12345678901231@lid', id: 'wrongPhone', sender: '5541999900000' },
      { chat: '12345678901232@lid', id: 'unknownSender', sender: '12345678901232@lid' },
      { chat: '12345678901233@lid', id: 'samePrivateDigits', sender: '12345678901233' },
      { chat: '12345678901235@lid', id: 'otherDirection', sender: phone, options: { direction: 'outbound' } },
      { chat: '12345678901236@lid', id: 'otherTime', sender: phone, options: { at: '2026-12-04T18:00:01Z' } },
      { chat: '12345678901237@lid', id: 'otherType', sender: phone, options: { type: 'voice' } },
    ];
    for (const { chat, id, sender, options } of separateMessages) {
      const row = await persist(chat, whapiKey + '-' + id, sender, options);
      expect(row.inserted).toBe(true);
      expect(row.chat_id).not.toBe(original.chat_id);
    }
    // Conflicting private routes and ambiguous originals remain distinct.
    await db.query("update comm_whatsapp_chats set identity_conflict = true where external_chat_id = '76543210987654@lid'");
    expect((await persist('76543210987654@lid', whapiKey + '-conflicting', phone)).inserted).toBe(true);
    await db.query(`insert into comm_whatsapp_messages(channel_id, chat_id, direction, external_message_id, message_at, message_type, text_content)
      values ($1, $2, 'inbound', $3, $4, 'text', 'Mensagem')`, [channel, original.chat_id, 'zapi:fixture:' + nativeId, messageAt]);
    expect((await persist('12345678901238@lid', whapiKey + '-ambiguous', phone)).inserted).toBe(true);
    expect((await db.query('select alias_id, canonical_external_id from whatsapp_transport_message_aliases order by alias_id')).rows)
      .toEqual([
        { alias_id: whapiKey + '-knownPrivate', canonical_external_id: originalId },
        { alias_id: replayId, canonical_external_id: originalId },
      ]);
    expect((await db.query(`select has_function_privilege('authenticated',
      'public.comm_whatsapp_persist_message(uuid,text,text,text,text,text,text,timestamptz,boolean,text,text,text,text,text,uuid,text,text,text,timestamptz,text,jsonb,text,text,text,text,bigint,integer,text)',
      'execute') as allowed`)).rows).toEqual([{ allowed: false }]);
  } finally {
    await db.close();
  }
}, 30_000);
