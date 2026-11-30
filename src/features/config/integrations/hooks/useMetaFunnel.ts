import { useEffect, useState } from 'react';
import { loadMetaFunnel } from '../data/metaAdsApi';
import type { MetaFunnelFilters, MetaFunnelReport } from '../domain/metaAds';

export function useMetaFunnel(filters: MetaFunnelFilters, revision: number) {
  const [result, setResult] = useState<{ report: MetaFunnelReport | null; error: string | null }>({ report: null, error: null });
  const [pending, setPending] = useState(true);
  useEffect(() => {
    let active = true;
    setPending(true);
    void loadMetaFunnel(filters).then(
      (report) => { if (active) setResult({ report, error: null }); },
      (error: unknown) => {
        if (active) setResult({ report: null, error: error instanceof Error ? error.message : 'Consulta indisponível.' });
      },
    ).finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [filters, revision]);
  return { ...result, pending };
}
