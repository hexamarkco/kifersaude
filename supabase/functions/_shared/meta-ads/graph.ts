import { MetaError, isRecord } from './domain.ts';

function createGraphRequest(version: string, token: string, fetcher: typeof fetch) {
  if (!/^v\d+\.0$/.test(version) || !token) throw new MetaError('GRAPH_NOT_CONFIGURED');
  return async (path: string, query: URLSearchParams, body?: Record<string, unknown>): Promise<unknown> => {
    const url = new URL(`https://graph.facebook.com/${version}/${path}`);
    url.search = query.toString();
    let response: Response;
    try {
      response = await fetcher(url, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000), redirect: 'error',
      });
    } catch { throw new MetaError('GRAPH_NETWORK', true); }
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new MetaError('GRAPH_INVALID_RESPONSE', true); }
    if (!response.ok || (isRecord(payload) && payload.error)) {
      const transient = isRecord(payload) && isRecord(payload.error) && payload.error.is_transient === true;
      const code = isRecord(payload) && isRecord(payload.error) ? payload.error.code : null;
      throw new MetaError(response.status === 401 || response.status === 403 || [10,190,200].includes(Number(code)) ? 'GRAPH_AUTH' : 'GRAPH_REJECTED',
        transient || [1,2,4,17,32,341,613,80004].includes(Number(code)) || [408, 429].includes(response.status) || response.status >= 500);
    }
    return payload;
  };
}

export function createGraphClient(version: string, token: string, fetcher: typeof fetch = fetch) {
  const request = createGraphRequest(version, token, fetcher);
  return (id: string, fieldsOrBody: string | Record<string, unknown>): Promise<unknown> => {
    if (!/^\d{1,32}$/.test(id)) throw new MetaError('INVALID_PROVIDER_ID');
    return typeof fieldsOrBody === 'string'
      ? request(id, new URLSearchParams({ fields: fieldsOrBody }))
      : request(`${id}/events`, new URLSearchParams(), fieldsOrBody);
  };
}

export type InsightsPeriod = { from: string; to: string; campaign?: string; adset?: string; ad?: string };
export async function readMetaInsights(version: string, token: string, account: string,
  period: InsightsPeriod, fetcher: typeof fetch = fetch) {
  if (!/^act_\d{1,32}$/.test(account)) throw new MetaError('INSIGHTS_ACCOUNT_MISSING');
  if (!token.trim()) throw new MetaError('INSIGHTS_TOKEN_MISSING');
  const request = createGraphRequest(version, token, fetcher);
  const filters = Object.entries({ campaign: period.campaign, adset: period.adset, ad: period.ad })
    .filter(([, value]) => value).map(([field, value]) => ({ field: `${field}.id`, operator: 'IN', value: [value] }));
  const response = await request(`${account}/insights`, new URLSearchParams({
    fields: 'spend,account_currency,actions',
    time_range: JSON.stringify({ since: period.from, until: period.to }),
    action_report_time: 'conversion',
    filtering: JSON.stringify(filters),
  }));
  if (!isRecord(response) || !Array.isArray(response.data) || response.data.length > 1) throw new MetaError('INSIGHTS_INVALID');
  const row: unknown = response.data[0];
  if (!isRecord(row)) return null;
  const actions: unknown[] = Array.isArray(row.actions) ? row.actions : [];
  // The total 'lead' action can include website or messaging conversions.
  const instantForm = actions.find((item) => isRecord(item) && item.action_type === 'onsite_conversion.lead_grouped');
  const spend = Number(row.spend ?? NaN);
  const leads = isRecord(instantForm) ? Number(instantForm.value ?? NaN) : 0;
  if (!Number.isFinite(spend) || spend < 0 || !Number.isSafeInteger(leads) || leads < 0 ||
    typeof row.account_currency !== 'string' || !/^[A-Z]{3}$/.test(row.account_currency)) throw new MetaError('INSIGHTS_INVALID');
  return { spend, leads, currency: row.account_currency };
}
