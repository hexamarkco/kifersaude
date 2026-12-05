// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createWebhookHandler } from '../../meta-lead-webhook/handler.ts';
import { runMetaWorker } from '../meta-ads/worker.ts';
import { capiGateArgs, confirmCapiReceipt } from '../meta-ads/capi.ts';
import { createGraphClient } from '../meta-ads/graph.ts';
import { buildConversion, type CapiApproval, type Conversion, type MetaConfig, type Receipt } from '../meta-ads/domain.ts';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const admin = id(1), observer = id(2), origin = id(3), responsible = id(4), status = id(5);
const metaLead = '999999999999999999', page = '111111111111111', form = '222222222222222';
const stages = {
  contact: '44844703-1152-4b04-8c3b-c54ec75f0564',
  attendance: '94b807b4-8914-4323-80c1-686f302b2e38',
  quote: '85251243-f0bf-4b03-a020-12eecdacf258',
  proposal: '3f83fc0a-40da-482d-a362-4a9af96a570d',
  decision: '92ca736c-5bc9-48af-bf01-589c836122e2',
  contracting: '97c1b01f-505f-43d0-8171-3fa970b7beb5',
  converted: 'e426dc42-d736-49b1-a8b5-a5c328283b34',
  reactivation: 'c6131bfc-9d6a-430e-af7c-44f5d6731186',
  lost: 'e6dfc1b0-720d-446a-8ed1-d773f781bbba',
  duplicate: 'bfcc30a9-f027-4a8f-ad15-627f1942a05a',
};
let db: PGlite;
const value = async <T>(sql: string, args: unknown[] = []) => (await db.query<{ value: T }>(sql,args)).rows[0]?.value;
const scalar = <T>(fn: string,args: unknown[] = []) => value<T>(`SELECT public.${fn}(${args.map((_,i) => `$${i+1}`).join(',')}) AS value`,args);
const count = (table: string) => value<number>(`SELECT count(*)::integer AS value FROM public.${table}`);
const paidOriginMigration = () => db.exec(readFileSync(resolve('supabase/migrations/20261113151151_fix_meta_paid_lead_origin.sql'),'utf8'));

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA private; CREATE TABLE private.lead_status_aliases(name_key text PRIMARY KEY,status_id uuid);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE public.user_profiles(id uuid PRIMARY KEY,role text);
    CREATE TABLE public.integration_settings(slug text PRIMARY KEY,settings jsonb,updated_at timestamptz DEFAULT now());
    CREATE TABLE public.lead_origens(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),nome text UNIQUE,ativo boolean);
    CREATE TABLE public.lead_responsaveis(id uuid PRIMARY KEY,label text,value text,ativo boolean);
    CREATE TABLE public.lead_status_config(id uuid PRIMARY KEY,nome text,ativo boolean,padrao boolean,ordem integer);
    CREATE TABLE public.leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),nome_completo text NOT NULL,telefone text NOT NULL,
      origem_id uuid NOT NULL REFERENCES public.lead_origens(id),responsavel_id uuid NOT NULL REFERENCES public.lead_responsaveis(id),
      status_id uuid NOT NULL REFERENCES public.lead_status_config(id),status text,data_criacao timestamptz,arquivado boolean,
      skip_automation boolean,observacoes text);
    CREATE TABLE public.lead_status_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      lead_id uuid NOT NULL REFERENCES public.leads(id),status_anterior text,status_novo text,created_at timestamptz DEFAULT now());
    CREATE TABLE public.contracts(id uuid PRIMARY KEY,lead_id uuid REFERENCES public.leads(id),codigo_contrato text,created_at timestamptz,status text);
    CREATE TABLE public.opportunities(id uuid PRIMARY KEY,name text,status text,archived boolean DEFAULT false);
    CREATE TABLE public.opportunity_leads(opportunity_id uuid REFERENCES public.opportunities(id),lead_id uuid REFERENCES public.leads(id),removed_at timestamptz);
    -- Isolate external communication. Count canonical lead_created insertions.
    CREATE TABLE public.test_flow_entries(lead_id uuid);
    CREATE FUNCTION public.test_lead_created() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NOT NEW.skip_automation THEN INSERT INTO public.test_flow_entries VALUES(NEW.id); END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_lead_created AFTER INSERT ON public.leads FOR EACH ROW EXECUTE FUNCTION public.test_lead_created();
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
  `);
  const old = readFileSync(resolve('supabase/migrations/20260910100000_add_comm_whatsapp_inbox_mvp.sql'),'utf8');
  const start = old.indexOf('CREATE OR REPLACE FUNCTION public.normalize_comm_whatsapp_phone(');
  await db.exec(old.slice(start,old.indexOf('$$;',start)+3));
  await db.query(`INSERT INTO public.integration_settings VALUES('facebook_ads_manager','{"pageAccessToken":"synthetic-old-secret","verifyToken":"synthetic-old-verify"}',now())`);
  await db.exec(readFileSync(resolve('supabase/migrations/20261024011732_meta_lead_ads_crm_pipeline.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261024022700_meta_lead_validation_probe.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261112230739_meta_commercial_review_modalities.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261118003000_meta_ads_snapshot_history_stable_order.sql'),'utf8'));
  expect(await value<string>(`SELECT settings->>'pageAccessToken' AS value FROM integration_settings`)).toBeNull();
  expect(await value<boolean>(`SELECT (settings->>'enabled')::boolean AS value FROM integration_settings`)).toBe(false);
  await db.exec(`REVOKE ALL ON public.opportunities,public.opportunity_leads FROM service_role;
    INSERT INTO auth.users VALUES('${admin}'),('${observer}');
    INSERT INTO public.user_profiles VALUES('${admin}','admin'),('${observer}','observer');
    INSERT INTO public.lead_origens VALUES('${origin}','tráfego pago',true);
    INSERT INTO public.lead_responsaveis VALUES('${responsible}','Luiza','Luiza',true);
    INSERT INTO public.lead_status_config VALUES('${status}','Novo',true,true,0);`);
  await db.exec(readFileSync(resolve('supabase/migrations/20261126141000_meta_ads_stable_default_ids.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261130044006_meta_ads_funnel_feedback.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261130130954_meta_ads_disqualification_report.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261130132404_meta_ads_preserve_qualification_outcome.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261201123846_meta_ads_initial_lead_event.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261205004708_scope_meta_capi_event_delivery.sql'),'utf8'));
  await db.exec(readFileSync(resolve('supabase/migrations/20261205010110_require_meta_capi_marketing_consent.sql'),'utf8'));
  for (const [name, stageId] of Object.entries(stages)) {
    await db.query('INSERT INTO lead_status_config VALUES($1,$2,true,false,10)', [stageId,name]);
    await db.query('INSERT INTO private.lead_status_aliases VALUES($1,$2)', [name,stageId]);
  }
},60000);
beforeEach(async () => {
  await db.exec(`TRUNCATE private.meta_capi_consent_notices,public.meta_integration_attempts,public.meta_conversion_events,public.meta_commercial_reviews,
    public.meta_lead_attributions,public.meta_lead_receipts,public.opportunity_leads,public.opportunities,public.contracts,
    public.leads,public.test_flow_entries,public.meta_capi_authorizations CASCADE;`);
  await db.query(`UPDATE integration_settings SET settings=jsonb_build_object('enabled',true,'pageId',$1::text,'formId',$2::text,
    'defaultOrigem','tráfego pago','defaultResponsavel','Luiza','unconfirmedOrigem','Meta — origem não confirmada')`,[page,form]);
});
afterAll(async () => { await db?.close(); });

const enqueue = async (leadgenId = metaLead, formId = form) => scalar<number>('meta_ads_enqueue',[JSON.stringify([{
  leadgen_id: leadgenId,page_id: page,form_id: formId,ad_id: '333333333333333',meta_created_at: new Date(Date.now()-86400000).toISOString(),
}])]);
type Claimed = { leadgen_id: string; lock_token: string; attempts: number };
const claim = () => scalar<Claimed | null>('meta_ads_claim',['inbound']);
const importClaim = (lease: Claimed,phone = '12025550100') => scalar<string>('meta_ads_import',[lease.leadgen_id,lease.lock_token,JSON.stringify({
  name: 'Synthetic Contact',phone,campaign_id: '444444444444444',adset_id: '555555555555555',commercial_answer: 'MEI, duas vidas',traffic_type: 'paid',
})]);
async function imported() {
  await enqueue(); const lease = (await claim())!; const leadId = await importClaim(lease);
  const attr = await value<string>('SELECT id::text AS value FROM meta_lead_attributions LIMIT 1');
  return { lease,leadId,attr };
}
const review = (attr: string,eligible = true,lives = 2,contract: string | null = null,completed = false,actor = admin,opportunity: string | null = null) =>
  scalar<string>('meta_ads_review',[actor,attr,eligible,lives,true,true,opportunity,contract,completed]);
const reviewV2 = (attr: string,modality = 'individual',eligible = true,lives = 1,closed = false,contract: string | null = null,completed = false,opportunity: string | null = null,actor = admin) =>
  scalar<string>('meta_ads_review_v2',[actor,attr,modality,eligible,lives,true,true,closed,opportunity,contract,completed]);

const changeStage = (leadId: string, stage: keyof typeof stages) =>
  db.query('UPDATE leads SET status_id=$1 WHERE id=$2', [stages[stage],leadId]);
const funnelKinds = async () => (await db.query<{ kind: string }>('SELECT kind FROM meta_conversion_events ORDER BY kind')).rows.map((row) => row.kind);
const reconcileFunnel = () => scalar<number>('meta_funnel_reconcile');
const consentNotice = { notice_version: 'pilot-v1', checkbox_key: 'optional_1' };
const registerConsentNotice = () => db.query(`INSERT INTO private.meta_capi_consent_notices(form_id,notice_version,checkbox_key,approved_by,active_from)
  VALUES($1,$2,$3,$4,now()-interval '2 days')`, [form,consentNotice.notice_version,consentNotice.checkbox_key,admin]);
async function funnelImport(index = 1, traffic = 'paid', phone = `1202555010${index}`, consent = false) {
  const leadgenId = `99999999999999${index}`;
  await enqueue(leadgenId);
  const lease = (await claim())!;
  const leadId = await scalar<string>('meta_ads_import_with_capi_consent',[lease.leadgen_id,lease.lock_token,JSON.stringify({
    name: 'Synthetic Funnel Contact',phone,campaign_id: '444444444444444',adset_id: '555555555555555',traffic_type: traffic,
  }), consent ? JSON.stringify(consentNotice) : null]);
  const attr = await value<string>('SELECT id::text AS value FROM meta_lead_attributions WHERE leadgen_id=$1',[leadgenId]);
  return { leadId, attr, leadgenId };
}

it('qualifies only after a proposal or a later stage and separates hiring, conversion, loss and reactivation', async () => {
  const { leadId } = await funnelImport();
  for (const stage of ['contact','attendance','quote','lost','reactivation','quote'] as const) {
    await changeStage(leadId,stage); await reconcileFunnel();
    expect(await funnelKinds()).toEqual([]);
  }
  for (const stage of ['proposal','decision','contracting','lost','reactivation','quote','contracting'] as const) {
    await changeStage(leadId,stage); await reconcileFunnel();
    expect(await funnelKinds()).toEqual(['qualified_lead']);
  }
  expect(await value<string>('SELECT stage_id AS value FROM meta_commercial_reviews WHERE funnel_kind=$1',['qualified_lead'])).toBe(stages.proposal);
  await changeStage(leadId,'converted'); await reconcileFunnel();
  expect(await funnelKinds()).toEqual(['qualified_lead']);
  expect(await value<string>("SELECT kind AS value FROM meta_conversion_events LIMIT 1")).toBe('qualified_lead');
  await db.query("INSERT INTO contracts VALUES($1,$2,'SYNTHETIC',clock_timestamp(),'example')",[id(10),leadId]);
  await reconcileFunnel();
  expect(await funnelKinds()).toEqual(['contract_completed','qualified_lead']);
});

it('disqualifies losses and reactivations only before a valid quotation', async () => {
  const lost = await funnelImport(1);
  const reactivation = await funnelImport(2);
  const quoted = await funnelImport(3);
  const report = async () => {
    const start = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const end = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return scalar('meta_funnel_report',[admin,start,end]);
  };

  await changeStage(lost.leadId!,'lost');
  await changeStage(reactivation.leadId!,'reactivation');
  await changeStage(quoted.leadId!,'proposal');
  await reconcileFunnel();
  await changeStage(quoted.leadId!,'reactivation');
  await reconcileFunnel();
  expect(await report()).toMatchObject({
    disqualified: 2, awaiting: 0, qualified: 1, qualifiedWithDate: 1, converted: 0, eventsGenerated: 1,
    rows: expect.arrayContaining([
      expect.objectContaining({ id: lost.attr, commercial_status: 'disqualified', qualified_at: null }),
      expect.objectContaining({ id: reactivation.attr, commercial_status: 'disqualified', qualified_at: null }),
      expect.objectContaining({ id: quoted.attr, commercial_status: 'qualified', qualified_at: expect.any(String) }),
    ]),
  });
  expect(await funnelKinds()).toEqual(['qualified_lead']);

  await changeStage(quoted.leadId!,'lost');
  await reconcileFunnel();
  expect(await report()).toMatchObject({ disqualified: 2, qualified: 1, converted: 0, eventsGenerated: 1 });

  await changeStage(quoted.leadId!,'proposal');
  await reconcileFunnel();
  expect(await report()).toMatchObject({ disqualified: 2, qualified: 1, eventsGenerated: 1 });
});

it('handles direct jumps and mixed bulk writes for seven forms without using plan modality', async () => {
  const leads = [];
  for (let index=1;index<=7;index++) leads.push(await funnelImport(index));
  await db.query('UPDATE leads SET status_id=$1 WHERE id=ANY($2::uuid[])',[stages.attendance,leads.map((item) => item.leadId)]);
  await db.query('BEGIN');
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[admin]);
  await db.query(`UPDATE leads SET status_id=CASE id WHEN $1 THEN $2::uuid WHEN $3 THEN $4::uuid
    WHEN $5 THEN $6::uuid ELSE $7::uuid END WHERE id=ANY($8::uuid[])`,
  [leads[0].leadId,stages.proposal,leads[1].leadId,stages.decision,leads[2].leadId,stages.contracting,stages.lost,leads.slice(0,4).map((item) => item.leadId)]);
  await db.query('COMMIT');
  await reconcileFunnel();
  expect(await funnelKinds()).toEqual(['qualified_lead','qualified_lead','qualified_lead']);
  expect(await value<number>('SELECT count(*)::integer AS value FROM meta_commercial_reviews WHERE actor_id=$1 AND lives IS NULL',[admin])).toBe(3);
  const report = await scalar('meta_funnel_report',[admin,'2020-01-01','2020-01-02']);
  expect(report).toMatchObject({ qualified: 0, eventsAccepted: 0 });
  await changeStage(leads[4].leadId!,'converted');
  await db.query("INSERT INTO contracts VALUES($1,$2,'SYNTHETIC',clock_timestamp(),'example')",[id(11),leads[4].leadId]);
  await reconcileFunnel();
  expect(await funnelKinds()).toEqual(['contract_completed','qualified_lead','qualified_lead','qualified_lead','qualified_lead']);
});

it('requires trusted historical time, preserves original attribution and excludes organic and unknown forms', async () => {
  const original = await funnelImport(1);
  const repeat = await funnelImport(2,'paid','12025550101');
  const organic = await funnelImport(3,'organic');
  const unknown = await funnelImport(4,'unknown');
  await db.query('UPDATE leads SET status_id=$1 WHERE id=ANY($2::uuid[])',[stages.proposal,[organic.leadId,unknown.leadId]]);
  await db.exec('BEGIN; ALTER TABLE leads DISABLE TRIGGER meta_capture_funnel_stage;');
  await changeStage(original.leadId!,'proposal');
  await db.exec('ALTER TABLE leads ENABLE TRIGGER meta_capture_funnel_stage; COMMIT;');
  await reconcileFunnel(); expect(await funnelKinds()).toEqual([]);
  await db.query("INSERT INTO lead_status_history(lead_id,status_anterior,status_novo,created_at) VALUES ($1,'quote','proposal',clock_timestamp())",[original.leadId]);
  expect(await scalar('meta_funnel_dry_run')).toMatchObject({
    eligible: 1, qualified: 1, converted: 0, inWindow: 1, outsideWindow: 0,
    attributionIssues: { EXISTING_CONTACT: 1, NOT_PAID: 2 },
  });
  expect(await funnelKinds()).toEqual([]);
  await reconcileFunnel(); await reconcileFunnel();
  expect(await funnelKinds()).toEqual(['qualified_lead']);
  expect(await value<string>('SELECT attribution_id AS value FROM meta_conversion_events')).toBe(original.attr);
  expect(await value<boolean>('SELECT matched_existing AS value FROM meta_lead_attributions WHERE id=$1',[repeat.attr])).toBe(true);
  expect(await value<boolean>('SELECT e.occurred_at=h.created_at AS value FROM meta_conversion_events e JOIN meta_commercial_reviews r ON r.id=e.review_id JOIN lead_status_history h ON h.id=r.history_id')).toBe(true);
  expect(await scalar('meta_funnel_correct',[admin,original.attr,'qualified_lead','Registro sintético incorreto'])).toBe(true);
  await changeStage(original.leadId!,'lost'); await changeStage(original.leadId!,'proposal'); await reconcileFunnel();
  expect(await value<string>('SELECT status AS value FROM meta_conversion_events')).toBe('dead');
});

it('claims only globally authorized events, retries the same ID and requires a positive Graph acknowledgment', async () => {
  await registerConsentNotice();
  const { leadId } = await funnelImport(1, 'paid', undefined, true);
  await changeStage(leadId!,'proposal'); await reconcileFunnel();
  const approval: CapiApproval = {
    enabled: true,complianceApproved: true,authorizationReference: 'synthetic-approval-v1',
    datasetId: '777777777777777',qualifiedEvent: 'QualifiedLead',contractEvent: 'ConvertedLead',token: 'synthetic-token',
  };
  const args = Object.values(capiGateArgs(approval));
  const claimDelivery = async () => (await scalar<Conversion | null>('meta_capi_claim',args)) ?? null;
  expect(await scalar('meta_capi_gate',args)).toBe('AUTHORIZATION_MISSING');
  expect(await claimDelivery()).toBeNull();
  expect(await value<string>('SELECT status AS value FROM meta_conversion_events')).toBe('held');
  await db.query("UPDATE integration_settings SET settings=settings || jsonb_build_object('adAccountId','act_111111111111111')");
  await db.query(`INSERT INTO meta_capi_authorizations(reference,dataset_id,qualified_event,contract_event,ad_account_id,campaign_id,form_id,approved_by,earliest_event_at,expires_at)
    VALUES($1,$2,$3,$4,'act_111111111111111','444444444444444',$5,$6,now()-interval '2 days',now()+interval '1 day')`,[...args,form,admin]);
  expect(await scalar('meta_capi_gate',[args[0],'444444444444444',args[2],args[3]])).toBe('DATASET_MISMATCH');
  expect(await scalar('meta_capi_gate',args)).toBe('INITIAL_LEAD_NOT_APPROVED');
  expect(await claimDelivery()).toBeNull();
  await db.query('UPDATE meta_capi_authorizations SET initial_lead_approved=true');
  expect(await scalar('meta_capi_set_pause',[admin,args[0],true])).toBe(true);
  expect(await claimDelivery()).toBeNull();
  expect(await scalar('meta_capi_set_pause',[admin,args[0],false])).toBe(true);
  const leases = await Promise.all([claimDelivery(),claimDelivery()]);
  expect(leases.filter(Boolean)).toHaveLength(1);
  const first = leases.find((event) => event !== null)!;
  expect(await scalar('meta_ads_finish',['outbound',first.event_id,first.lock_token,'GRAPH_NETWORK',30])).toBe(true);
  await db.query("UPDATE meta_conversion_events SET next_attempt_at=now()-interval '1 second'");
  const graphRequests: unknown[] = [];
  const fetcher: typeof fetch = async (_url, request) => {
    graphRequests.push(JSON.parse(String(request?.body)));
    return Response.json({ events_received: 1 });
  };
  const result = await runMetaWorker({
    config: async () => ({ enabled: false,pageId: page,formId: form,commercialField: '',graphVersion: 'v26.0' }),
    approval,claimInbound: async () => null,claimOutbound: claimDelivery,retrieve: async () => undefined,
    importLead: async () => {},
    prepareOutbound: async () => (await scalar<string | null>('meta_capi_gate',args)) ?? null,
    validateOutbound: async (event) => (await scalar('meta_capi_validate',[event.event_id,event.lock_token,...args])) === null,
    send: async (dataset,payload,event) => {
      const response = await createGraphClient('v26.0',approval.token,fetcher)(dataset,{data:[payload]});
      expect(await scalar('meta_capi_record_dispatch',[event.event_id,event.lock_token])).toBe(true);
      confirmCapiReceipt(response);
    },
    finish: async (direction,eventId,lock,error,retry) => {
      expect(await scalar('meta_ads_finish',[direction,eventId,lock,error,retry])).toBe(true);
    },
  });
  expect(result.sent).toBe(1);
  expect(() => confirmCapiReceipt({events_received:0})).toThrow('CAPI_NOT_ACKNOWLEDGED');
  expect(await value<boolean>('SELECT status=$1 AND sent_at>=dispatched_at AND attempts=2 AS value FROM meta_conversion_events',['sent'])).toBe(true);
  expect(graphRequests).toEqual([{data:[expect.objectContaining({ event_id:first.event_id,user_data:{lead_id:first.leadgen_id} })]}]);
});

it('queues one valid imported form per receipt and sends Lead first only with explicit authorization', async () => {
  await registerConsentNotice();
  const original = await funnelImport(1);
  await funnelImport(2,'paid','12025550101',true);
  await funnelImport(3,'organic');
  await funnelImport(4,'unknown');
  await db.query("UPDATE meta_lead_receipts SET imported_at=meta_created_at WHERE leadgen_id=$1",[original.leadgenId]);
  expect(await scalar('meta_capi_queue_initial_leads')).toBe(1);
  expect(await scalar('meta_capi_queue_initial_leads')).toBe(0);
  expect(await funnelKinds()).toEqual(['initial_lead']);
  expect(await value('SELECT review_id AS value FROM meta_conversion_events')).toBeNull();

  await db.query("UPDATE integration_settings SET settings=settings || jsonb_build_object('adAccountId','act_111111111111111')");
  const args = ['lead-approval-v1','777777777777777','QualifiedLead','ConvertedLead'];
  await db.query(`INSERT INTO meta_capi_authorizations(reference,dataset_id,qualified_event,contract_event,ad_account_id,campaign_id,form_id,approved_by,earliest_event_at,expires_at)
    VALUES($1,$2,$3,$4,'act_111111111111111','444444444444444',$5,$6,now()-interval '2 days',now()+interval '1 day')`,[...args,form,admin]);
  expect(await scalar('meta_capi_claim',args)).toBeNull();
  await db.query('UPDATE meta_capi_authorizations SET initial_lead_approved=true');
  const first = await scalar<Conversion>('meta_capi_claim',args);
  expect(first).toMatchObject({ kind:'initial_lead', event_name:'Lead' });
  const approval: CapiApproval = {
    enabled:true,complianceApproved:true,authorizationReference:args[0],datasetId:args[1],
    qualifiedEvent:args[2],contractEvent:args[3],token:'synthetic-token',
  };
  expect(buildConversion(first!,approval)).toMatchObject({
    event_name:'Lead',user_data:{ lead_id:first?.leadgen_id },
    custom_data:{ event_source:'crm',lead_event_source:'Kifer CRM' },
  });
  expect(first?.leadgen_id).not.toBe(original.leadgenId);
  expect(await scalar('meta_capi_validate',[first?.event_id,first?.lock_token,...args])).toBeNull();
  await db.query("UPDATE meta_lead_attributions SET campaign_id='555555555555555'");
  expect(await scalar('meta_capi_validate',[first?.event_id,first?.lock_token,...args])).toBe('COMMERCIAL_SIGNAL_REVOKED');
});

it('restricts delivery to an opted-in cohort, honors withdrawal after claim and keeps contracts internal', async () => {
  await registerConsentNotice();
  const current = await funnelImport(1, 'paid', undefined, true);
  const historical = await funnelImport(2, 'paid', undefined, true);
  const otherForm = await funnelImport(3, 'paid', undefined, true);
  const declined = await funnelImport(4);
  const skipped = await funnelImport(5, 'paid', undefined, true);
  await changeStage(current.leadId,'proposal');
  await changeStage(current.leadId,'converted');
  await db.query("INSERT INTO contracts VALUES($1,$2,'SYNTHETIC',clock_timestamp(),'example')",[id(10),current.leadId]);
  await changeStage(historical.leadId,'proposal');
  await changeStage(otherForm.leadId,'proposal');
  await changeStage(declined.leadId,'proposal');
  await changeStage(skipped.leadId,'decision');
  await reconcileFunnel();
  await db.query("UPDATE meta_lead_attributions SET meta_created_at=now()-interval '3 days' WHERE id=$1",[historical.attr]);
  await db.query("UPDATE meta_lead_attributions SET form_id='333333333333333' WHERE id=$1",[otherForm.attr]);

  await db.query("UPDATE integration_settings SET settings=settings || jsonb_build_object('adAccountId','act_111111111111111')");
  const args = ['scoped-approval','777777777777777','QualifiedLead','ConvertedLead'];
  await db.query(`INSERT INTO meta_capi_authorizations(reference,dataset_id,qualified_event,contract_event,
      ad_account_id,campaign_id,approved_by,earliest_event_at,expires_at,initial_lead_approved)
    VALUES($1,$2,$3,$4,'act_111111111111111','444444444444444',$5,now()-interval '2 days',now()+interval '1 day',true)`,[...args,admin]);
  expect(await scalar('meta_capi_gate',args)).toBe('FORM_SCOPE_REQUIRED');
  await db.query("UPDATE meta_capi_authorizations SET form_id='333333333333333'");
  expect(await scalar('meta_capi_gate',args)).toBe('CONSENT_NOTICE_REQUIRED');
  await db.query('UPDATE meta_capi_authorizations SET form_id=$1',[form]);
  const qualified = await scalar<Conversion>('meta_capi_claim',args);
  expect(qualified).toMatchObject({ kind:'qualified_lead', attribution_id:current.attr });
  expect(await scalar('meta_capi_validate',[qualified.event_id,qualified.lock_token,...args])).toBeNull();
  await expect(scalar('meta_capi_withdraw_consent',[observer,current.attr])).rejects.toThrow('FORBIDDEN');
  expect(await scalar('meta_capi_withdraw_consent',[admin,current.attr])).toBe(true);
  expect(await scalar('meta_capi_validate',[qualified.event_id,qualified.lock_token,...args])).toBe('COMMERCIAL_SIGNAL_REVOKED');
  expect(await value<number>("SELECT count(*)::integer AS value FROM meta_conversion_events WHERE status='held'")).toBe(5);
  expect(await scalar('meta_capi_claim',args)).toBeNull();

  await db.query('UPDATE meta_capi_authorizations SET contract_completed_approved=true');
  expect(await scalar('meta_capi_claim',args)).toBeNull();
  expect(await value<string>("SELECT status AS value FROM meta_conversion_events WHERE kind='contract_completed'")).toBe('held');
});

it('uses stable CRM origin and owner IDs after either display name is renamed', async () => {
  await db.query("UPDATE integration_settings SET settings = settings || jsonb_build_object('defaultOrigemId',$1::text,'defaultResponsavelId',$2::text)",[origin,responsible]);
  await db.query("UPDATE lead_origens SET nome='Meta Ads' WHERE id=$1",[origin]);
  await db.query("UPDATE lead_responsaveis SET label='Luiza Atualizada',value='Luiza Atualizada' WHERE id=$1",[responsible]);
  try {
    const { leadId } = await imported();
    expect(await value<string>('SELECT origem_id::text AS value FROM leads WHERE id=$1',[leadId])).toBe(origin);
    expect(await value<string>('SELECT responsavel_id::text AS value FROM leads WHERE id=$1',[leadId])).toBe(responsible);
    expect(await count('meta_lead_attributions')).toBe(1);
    expect(await db.query("SELECT status FROM meta_lead_receipts")).toMatchObject({rows:[{status:'imported'}]});
    await expect(db.query("UPDATE integration_settings SET settings = jsonb_set(settings,'{defaultOrigemId}',to_jsonb($1::text))",[id(999)])).rejects.toThrow('INVALID_META_DEFAULT_ORIGIN');
    await expect(db.query("UPDATE integration_settings SET settings = jsonb_set(settings,'{defaultResponsavelId}',to_jsonb($1::text))",[id(999)])).rejects.toThrow('INVALID_META_DEFAULT_RESPONSIBLE');
  } finally {
    await db.query("UPDATE lead_origens SET nome='tráfego pago' WHERE id=$1",[origin]);
    await db.query("UPDATE lead_responsaveis SET label='Luiza',value='Luiza' WHERE id=$1",[responsible]);
  }
});

it('atomically deduplicates notifications and imports through the canonical lead insertion', async () => {
  expect(await enqueue()).toBe(1); expect(await enqueue()).toBe(0);
  const lease = (await claim())!; expect(lease.attempts).toBe(1); expect(await claim()).toBeNull();
  const leadId = await importClaim(lease); expect(await importClaim(lease)).toBe(leadId);
  expect(await count('leads')).toBe(1); expect(await count('meta_lead_attributions')).toBe(1); expect(await count('test_flow_entries')).toBe(1);
  expect(await value<string>('SELECT status AS value FROM meta_lead_receipts')).toBe('imported');
  expect(await value<string>('SELECT campaign_id AS value FROM meta_lead_attributions')).toBe('444444444444444');
  expect(await count('meta_conversion_events')).toBe(0);
  await expect(enqueue('888888888888888','777777777777777')).rejects.toThrow('ORIGIN_MISMATCH');
});

it('preserves existing lead history and contact restrictions; ambiguity never creates another lead', async () => {
  const oldLead = id(10);
  await db.query(`INSERT INTO leads(id,nome_completo,telefone,origem_id,responsavel_id,status_id,status,skip_automation,observacoes)
    VALUES($1,'Existing Synthetic','+1 202 555 0100',$2,$3,$4,'Atendimento',true,'Existing history')`,[oldLead,origin,responsible,status]);
  const { leadId } = await imported(); expect(leadId).toBe(oldLead);
  expect(await value<string>('SELECT observacoes AS value FROM leads')).toBe('Existing history');
  expect(await value<boolean>('SELECT skip_automation AS value FROM leads')).toBe(true);
  expect(await count('test_flow_entries')).toBe(0);
  expect(await value<boolean>('SELECT matched_existing AS value FROM meta_lead_attributions')).toBe(true);
  await db.query(`INSERT INTO leads(id,nome_completo,telefone,origem_id,responsavel_id,status_id,skip_automation)
    VALUES($1,'Ambiguous Synthetic','+1 202 555 0100',$2,$3,$4,true)`,[id(11),origin,responsible,status]);
  await enqueue('888888888888888'); const lease = (await claim())!;
  await expect(importClaim(lease)).rejects.toThrow('AMBIGUOUS_CONTACT');
  expect(await count('leads')).toBe(2); expect(await count('meta_lead_attributions')).toBe(1);
});

it('repairs the paid Meta default and proven FBS imports while preserving other lead origins', async () => {
  await db.exec(`INSERT INTO lead_origens(nome,ativo) VALUES('FBS',true) ON CONFLICT (nome) DO NOTHING;
    UPDATE integration_settings SET settings=jsonb_set(settings,'{defaultOrigem}','"FBS"');`);
  const fbs = (await value<string>(`SELECT id AS value FROM lead_origens WHERE nome='FBS'`))!;
  const { leadId } = await imported();
  const leadOrigin = (lead: string) => value<string>(`SELECT o.nome AS value FROM leads l JOIN lead_origens o ON o.id=l.origem_id WHERE l.id=$1`,[lead]);
  expect(await leadOrigin(leadId)).toBe('FBS');

  const existing = id(40);
  await db.query(`INSERT INTO leads(id,nome_completo,telefone,origem_id,responsavel_id,status_id,skip_automation)
    VALUES($1,'Existing Synthetic','12025550101',$2,$3,$4,true)`,[existing,fbs,responsible,status]);
  await enqueue('888888888888881');
  await importClaim((await claim())!,'12025550101');

  // Even FBS records must stay untouched if their attribution is not paid.
  const nonPaid: string[] = [];
  for (const [index,traffic] of ['organic','unknown'].entries()) {
    await enqueue(`88888888888888${index+2}`);
    const lease = (await claim())!;
    nonPaid.push(await scalar<string>('meta_ads_import',[lease.leadgen_id,lease.lock_token,JSON.stringify({
      name:'Synthetic Contact',phone:`1202555010${index+2}`,traffic_type:traffic,
    })]));
  }
  await db.query(`UPDATE leads SET origem_id=$1 WHERE id=ANY($2::uuid[])`,[fbs,nonPaid]);

  await enqueue('888888888888884');
  const reassigned = await importClaim((await claim())!,'12025550104');
  await db.query('UPDATE leads SET origem_id=$1 WHERE id=$2',[origin,reassigned]);
  await db.query(`INSERT INTO leads(id,nome_completo,telefone,origem_id,responsavel_id,status_id,skip_automation)
    VALUES($1,'Manual Synthetic','12025550105',$2,$3,$4,true)`,[id(41),fbs,responsible,status]);
  const entries = await count('test_flow_entries');
  const before = (await db.query('SELECT * FROM leads ORDER BY id')).rows;
  const settings = await value<Record<string,unknown>>('SELECT settings AS value FROM integration_settings');

  await paidOriginMigration();
  await paidOriginMigration();
  expect(await leadOrigin(leadId)).toBe('Facebook / Instagram');
  for (const untouched of [existing,...nonPaid,id(41)]) expect(await leadOrigin(untouched)).toBe('FBS');
  expect(await leadOrigin(reassigned)).toBe('tráfego pago');
  const after = (await db.query('SELECT * FROM leads ORDER BY id')).rows;
  expect(after).toEqual(before.map(lead => lead.id === leadId ? {...lead,origem_id:after.find(row => row.id === leadId)!.origem_id} : lead));
  expect(await value('SELECT settings AS value FROM integration_settings')).toEqual({...settings,defaultOrigem:'Facebook / Instagram'});
  expect(await count('test_flow_entries')).toBe(entries);
  expect(await count('meta_conversion_events')).toBe(0);

  await enqueue('888888888888886');
  const next = await importClaim((await claim())!,'12025550106');
  expect(await leadOrigin(next)).toBe('Facebook / Instagram');
  expect(await count('test_flow_entries')).toBe(entries+1);
});

it('updates the legacy paid default but preserves an explicitly custom integration origin', async () => {
  await paidOriginMigration();
  expect(await value(`SELECT settings->>'defaultOrigem' AS value FROM integration_settings`)).toBe('Facebook / Instagram');
  await db.exec(`UPDATE integration_settings SET settings=jsonb_set(settings,'{defaultOrigem}','"Custom campaign"')`);
  await paidOriginMigration();
  expect(await value(`SELECT settings->>'defaultOrigem' AS value FROM integration_settings`)).toBe('Custom campaign');
});

it('recovers expired leases and fences stale workers without losing the attempt history', async () => {
  await enqueue(); const first = (await claim())!;
  await db.exec(`UPDATE meta_lead_receipts SET locked_until=now()-interval '1 minute'`);
  const second = (await claim())!; expect(second.lock_token).not.toBe(first.lock_token); expect(second.attempts).toBe(2);
  await expect(importClaim(first)).rejects.toThrow('LEASE_LOST');
  expect(await scalar<boolean>('meta_ads_finish',['inbound',metaLead,first.lock_token,'GRAPH_NETWORK',60])).toBe(false);
  expect(await scalar<boolean>('meta_ads_finish',['inbound',metaLead,second.lock_token,'GRAPH_NETWORK',60])).toBe(true);
  expect(await claim()).toBeNull();
  await db.exec(`UPDATE meta_lead_receipts SET next_attempt_at=now()-interval '1 second'`);
  const third = (await claim())!; expect(third.attempts).toBe(3); await importClaim(third);
  expect(await count('meta_integration_attempts')).toBe(5); expect(await count('leads')).toBe(1);
});

it('fails transactionally when CRM defaults are unavailable and never grants consent from a form submission', async () => {
  await enqueue(); const lease = (await claim())!;
  await db.exec(`UPDATE lead_status_config SET padrao=false`);
  try {
    await expect(importClaim(lease)).rejects.toThrow('LEAD_DEFAULTS_MISSING');
    expect(await count('leads')).toBe(0); expect(await count('meta_lead_attributions')).toBe(0);
  } finally { await db.exec(`UPDATE lead_status_config SET padrao=true`); }
  // This migration never writes contact_permission_policies or weakens the outbound send guard.
  await importClaim(lease); expect(await count('leads')).toBe(1);
});

it('requires explicit commercial evidence and an actual related contract, with separate idempotent held events', async () => {
  const { leadId,attr } = await imported();
  await db.query(`UPDATE leads SET status='Proposta Enviada' WHERE id=$1`,[leadId]);
  expect(await count('meta_conversion_events')).toBe(0);
  await review(attr,false); await review(attr,true,1); expect(await count('meta_conversion_events')).toBe(0);
  await expect(review(attr,true,2,null,false,observer)).rejects.toThrow('FORBIDDEN');
  await review(attr); await review(attr); expect(await count('meta_conversion_events')).toBe(1);
  expect(await value<string>('SELECT status AS value FROM meta_conversion_events')).toBe('held');
  expect(await scalar('meta_ads_claim',['outbound'])).toBeNull();
  await db.query(`INSERT INTO contracts VALUES($1,$2,'SYNTHETIC-OLD',now()-interval '10 days','Ativo'),
    ($3,$2,'SYNTHETIC-NEW',now(),'Em análise')`,[id(20),leadId,id(21)]);
  await expect(review(attr,true,2,id(20),true)).rejects.toThrow('CONTRACT_MISMATCH');
  await expect(review(attr,true,2,null,true)).rejects.toThrow();
  await review(attr,true,2,id(21),false); expect(await count('meta_conversion_events')).toBe(1);
  await review(attr,true,2,id(21),true); await review(attr,true,2,id(21),true);
  expect(await count('meta_conversion_events')).toBe(2);
  const snapshot = await scalar<{ attributions: { contracts: { id: string }[] }[] }>('meta_ads_snapshot',[admin]);
  expect(snapshot.attributions[0].contracts.map((c) => c.id)).toEqual([id(21)]);
  await expect(review(attr,true,2,null,false,admin,id(30))).rejects.toThrow('OPPORTUNITY_MISMATCH');
});

it('qualifies all three modalities with a single person when product eligibility is confirmed, preserving legacy decisions', async () => {
  const { attr } = await imported();
  const legacy = await review(attr,true,1);
  for (const modality of ['individual','business','collective_membership']) {
    const reviewId = await reviewV2(attr,modality);
    const saved = await value<{ qualified: boolean; eligible_business: boolean; eligibility_confirmed: boolean; contracting_modality: string; criteria_version: string }>(
      'SELECT to_jsonb(r) AS value FROM meta_commercial_reviews r WHERE id=$1',[reviewId]);
    expect(saved.qualified).toBe(true);
    expect(saved.eligible_business).toBe(modality === 'business');
    expect(saved.eligibility_confirmed).toBe(true);
    expect(saved.contracting_modality).toBe(modality);
    expect(saved.criteria_version).toBe('all-modalities-v2');
    const unqualified = await reviewV2(attr,modality,false);
    expect(await value<boolean>('SELECT qualified AS value FROM meta_commercial_reviews WHERE id=$1',[unqualified])).toBe(false);
  }
  const original = await value<{ qualified: boolean; criteria_version: string; contracting_modality: string | null }>(
    'SELECT to_jsonb(r) AS value FROM meta_commercial_reviews r WHERE id=$1',[legacy]);
  expect(original.qualified).toBe(false);
  expect(original.criteria_version).toBe('pme-mei-v1');
  expect(original.contracting_modality).toBeNull();
});

it('records a sale with contract entry pending without producing a contract conversion', async () => {
  const { attr } = await imported();
  const reviewId = await reviewV2(attr,'collective_membership',true,1,true);
  expect(await value<boolean>('SELECT sale_closed AND NOT contract_completed AND contract_id IS NULL AS value FROM meta_commercial_reviews WHERE id=$1',[reviewId])).toBe(true);
  expect(await value<number>("SELECT count(*)::integer AS value FROM meta_conversion_events WHERE kind='contract_completed'")).toBe(0);
  const snapshot = await scalar<{ attributions: { latest_review: { sale_closed: boolean; contract_completed: boolean; contracting_modality: string } }[] }>('meta_ads_snapshot',[admin]);
  expect(snapshot.attributions[0].latest_review.sale_closed).toBe(true);
  expect(snapshot.attributions[0].latest_review.contract_completed).toBe(false);
  expect(snapshot.attributions[0].latest_review.contracting_modality).toBe('collective_membership');
  await expect(reviewV2(attr,'individual',true,1,true,null,true)).rejects.toThrow('CONTRACT_CONFIRMATION_REQUIRED');
  expect(await count('meta_commercial_reviews')).toBe(1);
  expect(await scalar('meta_ads_claim',['outbound'])).toBeNull();
});

it('requires an explicitly selected shared negotiation for a beneficiary contract and revalidates membership before sending', async () => {
  const { leadId,attr } = await imported();
  const daughter = id(61), group = id(62), contract = id(63), unrelated = id(64);
  await db.query(`INSERT INTO leads(id,nome_completo,telefone,origem_id,responsavel_id,status_id,status,skip_automation)
    VALUES($1,'Synthetic Daughter','12025550102',$2,$3,$4,'Convertido',true)`,[daughter,origin,responsible,status]);
  await db.query(`INSERT INTO opportunities VALUES($1,'Synthetic family sale','won',false)`,[group]);
  await db.query(`INSERT INTO opportunity_leads VALUES($1,$2,NULL),($1,$3,NULL)`,[group,leadId,daughter]);
  await db.query(`INSERT INTO contracts VALUES($1,$2,'SYNTHETIC-DAUGHTER',now(),'Ativo'),($3,$2,'SYNTHETIC-OLD',now()-interval '10 days','Ativo')`,[contract,daughter,unrelated]);
  await expect(reviewV2(attr,'collective_membership',true,1,true,contract,true)).rejects.toThrow('CONTRACT_MISMATCH');
  await expect(reviewV2(attr,'collective_membership',true,1,true,unrelated,true,group)).rejects.toThrow('CONTRACT_MISMATCH');
  const snapshot = await scalar<{ attributions: { contracts: { id: string; lead_id: string; opportunity_ids: string[] }[] }[] }>('meta_ads_snapshot',[admin]);
  expect(snapshot.attributions[0].contracts).toHaveLength(1);
  expect(snapshot.attributions[0].contracts[0].lead_id).toBe(daughter);
  expect(snapshot.attributions[0].contracts[0].opportunity_ids).toEqual([group]);
  await reviewV2(attr,'collective_membership',true,1,true,contract,true,group);
  await reviewV2(attr,'collective_membership',true,1,true,contract,true,group);
  expect(await value<number>("SELECT count(*)::integer AS value FROM meta_conversion_events WHERE kind='contract_completed'")).toBe(1);
  expect(await value<string>('SELECT lead_id::text AS value FROM contracts WHERE id=$1',[contract])).toBe(daughter);
  const eventId = await value<string>("SELECT event_id::text AS value FROM meta_conversion_events WHERE kind='contract_completed'");
  await scalar('meta_ads_release',[[eventId],'666666666666666','QualifiedLead','ConvertedLead','approval']);
  const event = await scalar<{ event_id: string; lock_token: string }>('meta_ads_claim',['outbound']);
  expect(await scalar('meta_ads_validate_event',[event.event_id,event.lock_token])).toBe(true);
  await db.query('UPDATE opportunity_leads SET removed_at=now() WHERE lead_id=$1',[daughter]);
  expect(await scalar('meta_ads_validate_event',[event.event_id,event.lock_token])).toBe(false);
  const after = await scalar<{ attributions: { contracts: unknown[] }[] }>('meta_ads_snapshot',[admin]);
  expect(after.attributions[0].contracts).toHaveLength(0);
});

it('rejects unknown modalities, invalid evidence and unauthorized actors without recording a review', async () => {
  const { attr } = await imported();
  await expect(reviewV2(attr,'other')).rejects.toThrow('INVALID_REVIEW');
  await expect(reviewV2(attr,'individual',true,0)).rejects.toThrow('INVALID_REVIEW');
  await expect(reviewV2(attr,'individual',true,100001)).rejects.toThrow('INVALID_REVIEW');
  await expect(reviewV2(attr,'individual',true,1,false,null,false,null,observer)).rejects.toThrow('FORBIDDEN');
  await expect(reviewV2(attr,'individual',true,1,false,id(90),true)).rejects.toThrow('CONTRACT_CONFIRMATION_REQUIRED');
  expect(await count('meta_commercial_reviews')).toBe(0);
  await db.exec('SET ROLE authenticated');
  await expect(reviewV2(attr)).rejects.toThrow('permission denied');
  await db.exec('RESET ROLE');
});

it('freezes approval/destination and validates the current commercial signal before transmission', async () => {
  const { attr } = await imported(); await review(attr);
  const eventId = await value<string>('SELECT event_id::text AS value FROM meta_conversion_events');
  await expect(scalar('meta_ads_release',[[eventId],null,'QualifiedLead','ConvertedLead','approval'])).rejects.toThrow('APPROVAL_REQUIRED');
  expect(await scalar<number>('meta_ads_release',[[eventId],'666666666666666','QualifiedLead','ConvertedLead','approval'])).toBe(1);
  expect(await scalar<number>('meta_ads_release',[[eventId],'777777777777777','ChangedEvent','ConvertedLead','other'])).toBe(0);
  const event = await scalar<{ event_id: string; lock_token: string; event_name: string }>('meta_ads_claim',['outbound']);
  expect(event.event_name).toBe('QualifiedLead');
  expect(await scalar<boolean>('meta_ads_validate_event',[event.event_id,event.lock_token])).toBe(true);
  await review(attr,false);
  expect(await scalar<boolean>('meta_ads_validate_event',[event.event_id,event.lock_token])).toBe(false);
});

it('denies direct client table/RPC access and rejects credentials in integration settings', async () => {
  await expect(db.query(`UPDATE integration_settings SET settings=settings || '{"pageAccessToken":"example-meta-secret"}'`)).rejects.toThrow('Edge Secrets');
  await expect(scalar('meta_ads_snapshot',[observer])).rejects.toThrow('FORBIDDEN');
  for (const role of ['anon','authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await expect(db.query('SELECT * FROM public.meta_lead_attributions')).rejects.toThrow('permission denied');
      await expect(scalar('meta_ads_snapshot',[admin])).rejects.toThrow('permission denied');
      await expect(scalar('meta_ads_claim',['inbound'])).rejects.toThrow('permission denied');
      await expect(scalar('meta_ads_review_v2',[admin,id(99),'individual',true,1,true,true,false,null,null,false])).rejects.toThrow('permission denied');
      await expect(scalar('meta_ads_contract_is_related',[id(99),new Date().toISOString(),id(98),null])).rejects.toThrow('permission denied');
    } finally { await db.exec('RESET ROLE'); }
  }
  await db.exec('SET ROLE service_role');
  try {
    expect(await enqueue()).toBe(1); await importClaim((await claim())!);
    const snapshot = await scalar<{ imported: number }>('meta_ads_snapshot',[admin]); expect(snapshot.imported).toBe(1);
    await expect(scalar('meta_ads_contract_is_related',[id(99),new Date().toISOString(),id(98),null])).rejects.toThrow('permission denied');
  } finally { await db.exec('RESET ROLE'); }
});

it('runs the local webhook → durable queue → mocked Graph → canonical CRM path end to end without CAPI', async () => {
  const config: MetaConfig = { enabled: true,pageId: page,formId: form,graphVersion: 'v25.0',commercialField: 'business' };
  const handler = createWebhookHandler({ config: async () => config,secret: 'example-meta-secret',verifyToken: 'example-verify-token',
    enqueue: async (receipts) => { await scalar('meta_ads_enqueue',[JSON.stringify(receipts)]); },
  });
  const body=JSON.stringify({ object: 'page',entry: [{ id: page,changes: [{ field: 'leadgen',value: {
    page_id: page,form_id: form,ad_id: '333333333333333',leadgen_id: metaLead,created_time: Math.floor(Date.now()/1000)-60,
  } }] }] });
  const signature=`sha256=${createHmac('sha256','example-meta-secret').update(body).digest('hex')}`;
  for (let i=0;i<2;i++) expect((await handler(new Request('https://local.invalid',{ method: 'POST',body,headers: { 'x-hub-signature-256': signature } }))).status).toBe(200);
  let retrieved=0;
  const result=await runMetaWorker({
    config: async () => config,
    approval: { enabled: false,complianceApproved: false,authorizationReference: '',datasetId: '',qualifiedEvent: '',contractEvent: '',token: '' },
    claimInbound: () => scalar<Receipt | null>('meta_ads_claim',['inbound']),
    claimOutbound: async () => { throw new Error('CAPI MUST NOT BE CLAIMED'); },
    retrieve: async () => { retrieved++; return { id: metaLead,form_id: form,ad_id: '333333333333333',is_organic: false,
      field_data: [{ name: 'full_name',values: ['Synthetic E2E'] },{ name: 'phone_number',values: ['+1 202 555 0100'] },{ name: 'business',values: ['MEI'] }] }; },
    importLead: async (receipt,lead) => { await scalar('meta_ads_import',[receipt.leadgen_id,receipt.lock_token,JSON.stringify(lead)]); },
    validateOutbound: async () => { throw new Error('CAPI MUST NOT BE VALIDATED'); },
    send: async () => { throw new Error('NO EXTERNAL TRAFFIC'); },
    finish: async () => { throw new Error('UNEXPECTED IMPORT FAILURE'); },
  });
  expect(result.imported).toBe(1); expect(retrieved).toBe(1); expect(await count('leads')).toBe(1);
  expect(await value<string>('SELECT commercial_answer AS value FROM meta_lead_attributions')).toBe('MEI');
  expect(await count('test_flow_entries')).toBe(1);
  const attr=await value<string>('SELECT id::text AS value FROM meta_lead_attributions'); await review(attr);
  expect(await value<string>('SELECT status AS value FROM meta_conversion_events')).toBe('held');
});

it('retains organic/unknown entries separately and never prepares advertising signals for them', async () => {
  await enqueue(); const lease=(await claim())!;
  await scalar('meta_ads_import',[metaLead,lease.lock_token,JSON.stringify({ name: 'Organic Synthetic',phone: '12025550100',traffic_type: 'organic' })]);
  const attr=await value<string>('SELECT id::text AS value FROM meta_lead_attributions'); await review(attr);
  expect(await count('meta_conversion_events')).toBe(0);
  expect(await value<string>('SELECT o.nome AS value FROM leads l JOIN lead_origens o ON o.id=l.origem_id')).toBe('Meta — origem não confirmada');
});

it('reconciliation preserves conversion identity and time, requires release again, and forbids switching datasets', async () => {
  const { attr }=await imported(); await review(attr);
  const eventId=await value<string>('SELECT event_id::text AS value FROM meta_conversion_events');
  await scalar('meta_ads_release',[[eventId],'666666666666666','QualifiedLead','ConvertedLead','approval']);
  const event=await scalar<{ event_id: string;lock_token: string;occurred_at: string }>('meta_ads_claim',['outbound']);
  await scalar('meta_ads_finish',['outbound',eventId,event.lock_token,'GRAPH_AUTH',null]);
  expect(await scalar('meta_ads_requeue_event',[admin,eventId])).toBe(true);
  expect(await scalar('meta_ads_claim',['outbound'])).toBeNull();
  expect(await scalar('meta_ads_release',[[eventId],'777777777777777','QualifiedLead','ConvertedLead','approval'])).toBe(0);
  expect(await scalar('meta_ads_release',[[eventId],'666666666666666','QualifiedLead','ConvertedLead','approval'])).toBe(1);
  const retry=await scalar<{ event_id: string;occurred_at: string }>('meta_ads_claim',['outbound']);
  expect(retry.event_id).toBe(eventId); expect(retry.occurred_at).toBe(event.occurred_at);
});

it('expires held events without fabricating fresh timestamps or changing their identity', async () => {
  const { attr }=await imported(); await review(attr);
  await db.exec(`UPDATE meta_conversion_events SET occurred_at=now()-interval '8 days'`);
  const before=await value<string>('SELECT occurred_at::text AS value FROM meta_conversion_events');
  expect(await scalar('meta_ads_reconcile')).toBe(1);
  expect(await value<string>('SELECT status AS value FROM meta_conversion_events')).toBe('dead');
  expect(await value<string>('SELECT occurred_at::text AS value FROM meta_conversion_events')).toBe(before);
  const eventId=await value<string>('SELECT event_id::text AS value FROM meta_conversion_events');
  expect(await scalar('meta_ads_requeue_event',[admin,eventId])).toBe(false);
});

it('searches attribution by contact or exact Meta ID and paginates the complete sanitized history', async () => {
  await imported();
  const found=await scalar<{ attributions: { leadgen_id: string }[] }>('meta_ads_snapshot',[admin,'Synthetic']);
  expect(found.attributions[0].leadgen_id).toBe(metaLead);
  const missing=await scalar<{ attributions: unknown[] }>('meta_ads_snapshot',[admin,'not-a-contact']);
  expect(missing.attributions).toEqual([]);
  await db.exec(`TRUNCATE meta_integration_attempts;
    INSERT INTO meta_integration_attempts(direction,entity_id,attempt,outcome)
    SELECT 'inbound','999999999999999999',n,'started' FROM generate_series(1,55) n;`);
  const snapshot=await scalar<{ history: { id: string }[] }>('meta_ads_snapshot',[admin,metaLead]);
  expect(snapshot.history).toHaveLength(50);
  expect(snapshot.history.map(entry => Number(entry.id))).toEqual([...snapshot.history.map(entry => Number(entry.id))].sort((a,b) => b-a));
  const older=await scalar<{ id: string }[]>('meta_ads_history',[admin,snapshot.history.at(-1)!.id]);
  expect(older).toHaveLength(5);
  expect(new Set([...snapshot.history,...older].map((entry) => entry.id)).size).toBe(55);
  await expect(scalar('meta_ads_history',[observer,snapshot.history.at(-1)!.id])).rejects.toThrow('FORBIDDEN');
});

it('executes the canonical CRM import for an official test but rolls back records and automation atomically', async () => {
  await enqueue(); const lease=(await claim())!;
  const lead=JSON.stringify({name:'KIFER TESTE DE INTEGRACAO',phone:'12025550100',commercial_answer:'Synthetic choice',traffic_type:'organic'});
  const result=await scalar<{canonical_import_validated:boolean;crm_record_persisted:boolean}>('meta_ads_validate_test_import',[metaLead,lease.lock_token,lead]);
  expect(result.canonical_import_validated).toBe(true);expect(result.crm_record_persisted).toBe(false);
  expect(await count('leads')).toBe(0);expect(await count('test_flow_entries')).toBe(0);
  expect(await count('meta_lead_attributions')).toBe(0);expect(await count('meta_conversion_events')).toBe(0);
  expect(await value<string>('SELECT status AS value FROM meta_lead_receipts')).toBe('validation_passed');
  expect(await claim()).toBeNull();
});

it('never accepts a real or arbitrary contact in the validation-only transaction', async () => {
  await enqueue();const lease=(await claim())!;
  await expect(scalar('meta_ads_validate_test_import',[metaLead,lease.lock_token,JSON.stringify({name:'Other Contact',phone:'12025550100',commercial_answer:'Synthetic'})])).rejects.toThrow('INVALID_VALIDATION_CONTACT');
  expect(await count('leads')).toBe(0);
});
