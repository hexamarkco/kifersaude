import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { isAuthorizedMetaWorker } from './auth.ts';
import { createMetaRepository } from '../_shared/meta-ads/repository.ts';
import { createGraphClient } from '../_shared/meta-ads/graph.ts';
import { MetaError, readGraphCapiConsent, type CapiConsentNotice, type Receipt, type Conversion } from '../_shared/meta-ads/domain.ts';
import { capiGateArgs, checkCapiCredential, confirmCapiReceipt, getCapiBlockReason, readCapiApproval } from '../_shared/meta-ads/capi.ts';
import { isValidationLeadId, runMetaWorker } from '../_shared/meta-ads/worker.ts';

declare const Deno: { env: { get(key: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };
const env = (key: string) => Deno.env.get(key) ?? '';
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
const repo = createMetaRepository(createClient(env('SUPABASE_URL'), serviceKey,
  { auth: { persistSession: false, autoRefreshToken: false } }), env('META_GRAPH_VERSION'));
const approval = readCapiApproval(env);
const gateArgs = capiGateArgs(approval);
Deno.serve(async (req) => {
  if (!isAuthorizedMetaWorker(req, serviceKey, env('META_WORKER_SECRET'))) return Response.json({ error: 'Não autorizado' }, { status: 401 });
  if (req.method === 'GET') {
    const version = env('META_GRAPH_VERSION');
    const credential = await checkCapiCredential(approval, version,
      (id) => createGraphClient(version, approval.token)(id, 'id'));
    return Response.json({
      enabled: approval.enabled, complianceApproved: approval.complianceApproved,
      authorizationConfigured: Boolean(approval.authorizationReference.trim()),
      datasetId: /^\d{1,32}$/.test(approval.datasetId) ? approval.datasetId : null,
      credential,
    }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  try {
    const result = await runMetaWorker({
      config: repo.config, approval,
      prepareOutbound: async () => {
        await repo.rpc('meta_capi_queue_initial_leads');
        await repo.rpc('meta_funnel_reconcile');
        await repo.rpc('meta_ads_reconcile');
        return getCapiBlockReason(approval, env('META_GRAPH_VERSION'), () => repo.rpc('meta_capi_gate', gateArgs));
      },
      claimInbound: () => repo.rpc<Receipt | null>('meta_ads_claim', { p_direction: 'inbound' }),
      claimOutbound: () => repo.rpc<Conversion | null>('meta_capi_claim', gateArgs),
      retrieve: (id) => createGraphClient(env('META_GRAPH_VERSION'), env('META_PAGE_ACCESS_TOKEN'))(id,
        'id,created_time,form_id,is_organic,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,field_data'),
      importLead: async (receipt, lead) => {
        const validationOnly = isValidationLeadId(receipt.leadgen_id,
          [env('META_VALIDATION_LEAD_ID'),env('META_VALIDATION_LEAD_IDS')].join(','));
        const receiptArgs = { p_id: receipt.leadgen_id, p_lock: receipt.lock_token };
        if (validationOnly) {
          await repo.rpc('meta_ads_validate_test_import', { ...receiptArgs, p_lead: lead });
          return 'validated_test';
        }
        const notice = await repo.rpc<CapiConsentNotice | null>('meta_capi_consent_notice', receiptArgs);
        let consent: CapiConsentNotice | null = null;
        if (notice) {
          try {
            const graph = createGraphClient(env('META_GRAPH_VERSION'), env('META_PAGE_ACCESS_TOKEN'));
            const response = await graph(receipt.leadgen_id, 'id,custom_disclaimer_responses');
            consent = readGraphCapiConsent(response, receipt.leadgen_id, notice);
          } catch {
            // A failure to read optional consent must not stop the quote request.
          }
        }
        await repo.rpc('meta_ads_import_with_capi_consent', { ...receiptArgs, p_lead: lead, p_consent: consent });
      },
      validateOutbound: async (event) => {
        const issue = await repo.rpc<string | null>('meta_capi_validate', {
          ...gateArgs, p_id: event.event_id, p_lock: event.lock_token,
        });
        if (issue && issue !== 'COMMERCIAL_SIGNAL_REVOKED') throw new MetaError(issue, true);
        return issue === null;
      },
      send: async (dataset, payload, event) => {
        const response = await createGraphClient(env('META_GRAPH_VERSION'), approval.token)(dataset, { data: [payload] });
        if (!await repo.rpc<boolean>('meta_capi_record_dispatch', { p_id: event.event_id, p_lock: event.lock_token })) {
          throw new MetaError('LEASE_LOST');
        }
        confirmCapiReceipt(response);
      },
      finish: async (direction, id, lock, error, retrySeconds) => {
        const updated = await repo.rpc<boolean>('meta_ads_finish', { p_direction: direction,p_id: id,p_lock: lock,p_error: error,p_retry_seconds: retrySeconds });
        if (!updated) throw new MetaError('LEASE_LOST');
      },
    });
    return Response.json(result);
  } catch { return Response.json({ error: 'Processamento indisponível; a fila será retomada.' }, { status: 503 }); }
});
