import { useEffect, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";

import {
  Alert, Badge, Button, Card, EmptyState, LoadingState, RecordListSkeleton, SectionHeader, Text,
} from "../../../../design-system";
import { aiConfigService } from "../aiConfigService";
import { AI_FEATURE_LABELS } from "../aiConfigTypes";

const dateFormatter = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});

type Run = NonNullable<Awaited<ReturnType<typeof aiConfigService.fetchRecentRuns>>["data"]>[number];

export default function AiExecutionHistory({ names }: { names: ReadonlyMap<string, string> }) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{ request: number; runs: Run[] | null } | null>(null);
  const loading = result?.request !== request;

  useEffect(() => {
    const controller = new AbortController();
    void aiConfigService.fetchRecentRuns(controller.signal)
      .then(({ data, error }) => {
        if (!controller.signal.aborted) setResult({ request, runs: error ? null : data ?? [] });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ request, runs: null });
      });
    return () => controller.abort();
  }, [request]);

  const refresh = () => setRequest((current) => current + 1);
  const runs = result?.runs;

  return (
    <Card>
      <SectionHeader
        title="Execuções recentes"
        description="Últimas 30 chamadas registradas pela IA."
        descriptionPlacement="visible"
        action={<Button variant="secondary" onClick={refresh} loading={loading}><RefreshCw aria-hidden="true" />Atualizar histórico</Button>}
      />
      <div className="mt-4">
        {loading ? <LoadingState label="Carregando execuções" placeholder={<RecordListSkeleton />} />
          : !runs ? <Alert tone="danger" title="Não foi possível consultar as execuções.">Use Atualizar histórico para tentar novamente.</Alert>
            : runs.length === 0 ? <EmptyState icon={<Activity aria-hidden="true" />} title="Nenhuma execução registrada" description="As chamadas registradas pela IA aparecerão aqui." />
              : <ul className="kds-automation-execution-list" aria-label="Execuções de IA">
                {runs.map((run) => (
                  <li key={run.id}>
                    <div className="min-w-0">
                      <Text className="font-semibold">{names.get(run.feature_key) ?? Object.entries(AI_FEATURE_LABELS).find(([key]) => key === run.feature_key)?.[1] ?? "Recurso de IA"}</Text>
                      <Text tone="muted">{run.final_model ?? "Modelo não registrado"}</Text>
                    </div>
                    <Text as="span" tone="muted"><time dateTime={run.created_at}>{dateFormatter.format(new Date(run.created_at))}</time></Text>
                    <Badge tone={run.success ? "success" : "danger"}>{run.success ? "Concluída" : "Com falha"}</Badge>
                  </li>
                ))}
              </ul>}
      </div>
    </Card>
  );
}
