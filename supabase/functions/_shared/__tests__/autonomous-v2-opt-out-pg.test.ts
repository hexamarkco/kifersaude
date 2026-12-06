// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';

let db: PGlite;
const chat = '00000000-0000-0000-0000-000000000001';
const lead = '00000000-0000-0000-0000-000000000002';
const job = '00000000-0000-0000-0000-000000000003';
const inbound = '00000000-0000-0000-0000-000000000004';
const endpoint = '5500000000000';
const block = async (phone = endpoint, messageId = inbound, jobId = job) => (await db.query<{ ok: boolean }>(
  'select record_autonomous_commercial_opt_out($1,$2,$3,$4) as ok', [chat, jobId, messageId, phone])).rows[0].ok;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;' +
    'CREATE TABLE comm_whatsapp_chats(id uuid primary key, lead_id uuid, phone_number text, deleted_at timestamptz, merged_into_chat_id uuid, autonomous_attendance_status text);' +
    'CREATE TABLE comm_whatsapp_messages(id uuid primary key, chat_id uuid, direction text, message_type text, delivery_status text, text_content text, message_at timestamptz, created_at timestamptz);' +
    'CREATE TABLE contact_permission_policies(id uuid primary key default gen_random_uuid(), channel text, endpoint_normalized text, purpose_scope text, lead_id uuid, lead_match_ambiguous boolean, state text, source text, reason text, actor_user_id uuid, evidence jsonb, decision_at timestamptz, updated_at timestamptz, unique(channel,endpoint_normalized,purpose_scope));' +
    'CREATE TABLE contact_permission_events(id uuid primary key default gen_random_uuid(), policy_id uuid, channel text, endpoint_normalized text, purpose_scope text, lead_id uuid, lead_match_ambiguous boolean, state text, source text, reason text, actor_user_id uuid, evidence jsonb, event_type text, occurred_at timestamptz);' +
    'CREATE FUNCTION comm_whatsapp_lock_canonical_chat_uuid(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT $1 $$;' +
    "CREATE FUNCTION ai_autonomous_turn_is_current(uuid,uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $2 = '" + job + "'::uuid AND $3 = '" + inbound + "'::uuid $$;" +
    "CREATE FUNCTION _resolve_contact_permission_lead(text,text,uuid) RETURNS TABLE(lead_id uuid, lead_match_ambiguous boolean) LANGUAGE sql AS $$ SELECT '" + lead + "'::uuid,false $$;"
  );
  await db.exec(readFileSync('supabase/migrations/20261206172500_autonomous_explicit_commercial_opt_out.sql', 'utf8'));
}, 30000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec('TRUNCATE contact_permission_events, contact_permission_policies, comm_whatsapp_messages, comm_whatsapp_chats');
  await db.query('insert into comm_whatsapp_chats values($1,$2,$3,null,null,$4)', [chat, lead, endpoint, 'active']);
  await db.query("insert into comm_whatsapp_messages values($1,$2,'inbound','text','read','Sair',now()-interval '10 seconds',now()-interval '9 seconds')", [inbound,chat]);
});

test.each(['Sair','STOP','Não quero receber mais mensagens','Não me chame mais'])('explicit inbound %s blocks commercial scope once, preserves other scopes and records evidence', async text => {
  await db.query('update comm_whatsapp_messages set text_content=$1', [text]);
  expect(await block()).toBe(true);
  expect(await block()).toBe(true);
  expect((await db.query('select state,source,purpose_scope,evidence from contact_permission_policies')).rows).toEqual([
    { state: 'blocked', source: 'inbound_keyword', purpose_scope: 'commercial', evidence: {source_chat_id:chat,source_message_id:inbound,source_job_id:job,lead_id_at_decision:lead,lead_match_ambiguous:false} }
  ]);
  expect((await db.query('select event_type from contact_permission_events')).rows).toEqual([{event_type:'autonomous_inbound_opt_out'}]);
});
test.each(['Vou sair do meu plano','Não quero plano odontológico','Vou sair da empresa','Vou sair','Pode me mandar mensagens'])('does not block ambiguous statement %s', async text => {
  await db.query('update comm_whatsapp_messages set text_content=$1', [text]);
  expect(await block()).toBe(false);
  expect((await db.query('select * from contact_permission_policies')).rows).toEqual([]);
});
test('wrong endpoint, stale job, outbound or deleted message cannot block permission', async () => {
  expect(await block('5500000000001')).toBe(false);
  expect(await block(endpoint, inbound, chat)).toBe(false);
  await db.query("update comm_whatsapp_messages set direction='outbound'");
  expect(await block()).toBe(false);
  await db.query("update comm_whatsapp_messages set direction='inbound',delivery_status='deleted'");
  expect(await block()).toBe(false);
});
test('newer permission decision is preserved', async () => {
  await db.query("insert into contact_permission_policies(channel,endpoint_normalized,purpose_scope,state,source,decision_at,updated_at) values('whatsapp',$1,'commercial','allowed','manual',now(),now())", [endpoint]);
  expect(await block()).toBe(false);
  expect((await db.query('select state,source from contact_permission_policies')).rows).toEqual([{state:'allowed',source:'manual'}]);
});
test('only service_role can invoke mutation RPC', async () => {
  const rows = (await db.query("select has_function_privilege('anon','record_autonomous_commercial_opt_out(uuid,uuid,uuid,text)','EXECUTE') as anon, has_function_privilege('authenticated','record_autonomous_commercial_opt_out(uuid,uuid,uuid,text)','EXECUTE') as authenticated, has_function_privilege('service_role','record_autonomous_commercial_opt_out(uuid,uuid,uuid,text)','EXECUTE') as service_role")).rows;
  expect(rows).toEqual([{anon:false,authenticated:false,service_role:true}]);
});
