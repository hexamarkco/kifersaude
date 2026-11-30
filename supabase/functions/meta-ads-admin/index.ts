import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { authorizeDashboardUser } from '../_shared/dashboard-auth.ts';
import { isRecord, MetaError } from '../_shared/meta-ads/domain.ts';
import { capiGateArgs, getCapiBlockReason, readCapiApproval } from '../_shared/meta-ads/capi.ts';
import { readMetaInsights } from '../_shared/meta-ads/graph.ts';
import { createMetaRepository } from '../_shared/meta-ads/repository.ts';
import { createAdminHandler } from './handler.ts';

declare const Deno: { env: { get(key: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };
const env = (key: string) => Deno.env.get(key) ?? '';
const supabaseAdmin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } });
const repo = createMetaRepository(supabaseAdmin, env('META_GRAPH_VERSION'));
const approval = readCapiApproval(env);
const args = capiGateArgs(approval);
const blockReason = () => getCapiBlockReason(approval, env('META_GRAPH_VERSION'), () => repo.rpc('meta_capi_gate', args));
Deno.serve(createAdminHandler({
  authorize: async (req) => {
    const auth = await authorizeDashboardUser({ req,supabaseAdmin,supabaseUrl: env('SUPABASE_URL'),supabaseAnonKey: env('SUPABASE_ANON_KEY') });
    if (!auth.authorized) return { status: auth.status };
    return auth.user.role === 'admin' ? { actor: auth.user.userId } : { status: 403 };
  },
  rpc: repo.rpc,
  pauseCapi: (actor, paused) => repo.rpc('meta_capi_set_pause', {
    p_actor: actor,p_reference: approval.authorizationReference,p_paused: paused,
  }),
  funnelReport: async (actor, period) => {
    const [report, capiBlockReason] = await Promise.all([
      repo.rpc<unknown>('meta_funnel_report', {
        p_actor: actor,p_from: period.from,p_to: period.to,
        p_campaign: period.campaign,p_adset: period.adset,p_ad: period.ad,
      }),
      blockReason(),
    ]);
    if (!isRecord(report)) throw new Error('Invalid funnel report');
    const account = typeof report.adAccountId === 'string' ? report.adAccountId : '';
    let insights = null;
    let insightsIssue = null;
    try {
      insights = await readMetaInsights(env('META_GRAPH_VERSION'), env('META_ADS_INSIGHTS_ACCESS_TOKEN'), account, period);
      if (!insights) insightsIssue = 'INSIGHTS_NO_DATA';
    } catch (error) {
      insightsIssue = error instanceof MetaError ? error.code : 'INSIGHTS_UNAVAILABLE';
    }
    return { ...report, capiBlockReason, insights, insightsIssue };
  },
  snapshot: async (actor, search) => {
    const snapshot = await repo.rpc<unknown>('meta_ads_snapshot', { p_actor: actor,p_search: search });
    if (!isRecord(snapshot)) throw new Error('Invalid snapshot');
    return {
      ...snapshot,
      serverConfigured: Boolean(env('META_APP_SECRET') && env('META_WEBHOOK_VERIFY_TOKEN') && env('META_PAGE_ACCESS_TOKEN') && /^v\d+\.0$/.test(env('META_GRAPH_VERSION'))),
      capiEnabled: await blockReason() === null,
      webhookUrl: `${env('SUPABASE_URL')}/functions/v1/meta-lead-webhook`,
    };
  },
}));
