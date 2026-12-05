import { useState } from 'react';
import {
  Alert, Badge, Button, Card, DisclosureTrigger, Field, Input, LoadingState,
  RecordFieldsSkeleton, SectionHeader, Select, Text,
} from '../../../../design-system';
import { correctMetaFunnel, setMetaCapiPaused, withdrawMetaCapiConsent } from '../data/metaAdsApi';
import type { MetaFunnelEventKind, MetaFunnelFilters, MetaFunnelReport } from '../domain/metaAds';
import { useMetaFunnel } from '../hooks/useMetaFunnel';

const day = (value: Date) => value.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const date = (value: string) => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const count = new Intl.NumberFormat('pt-BR');
const percentage = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
const unavailable = 'Indisponível';
const block: Record<string, string> = {
  TRANSMISSION_DISABLED: 'O envio comercial está desabilitado no servidor.',
  COMPLIANCE_UNCONFIRMED: 'A conformidade do compartilhamento está pendente.',
  AUTHORIZATION_MISSING: 'A autorização global de envio está pendente.',
  AUTHORIZATION_INACTIVE: 'A autorização global expirou ou foi revogada.',
  GLOBALLY_PAUSED: 'O envio comercial está pausado.',
  DATASET_MISMATCH: 'A fonte de eventos ou a conta de anúncios diverge da autorização.',
  TOKEN_MISSING: 'A credencial de envio está ausente.',
  DATASET_MISSING: 'A fonte de eventos está ausente ou inválida.',
  CAMPAIGN_SCOPE_REQUIRED: 'A autorização precisa identificar a campanha que pode receber eventos.',
  FORM_SCOPE_REQUIRED: 'A autorização precisa identificar o formulário com o aviso de privacidade aprovado.',
  CONSENT_NOTICE_REQUIRED: 'O formulário ainda precisa ter um aviso de privacidade e uma opção de consentimento registrados.',
  INITIAL_LEAD_NOT_APPROVED: 'O evento de entrada ainda não está autorizado.',
  EVENT_MAPPING_MISMATCH: 'Os eventos configurados divergem dos autorizados.',
  EVENT_MAPPING_INVALID: 'Os dois nomes de evento precisam estar configurados e ser distintos.',
  GRAPH_NOT_CONFIGURED: 'A versão da API Meta precisa ser configurada.',
};
const commercial: Record<string, string> = {
  qualified: 'Qualificado', qualified_without_date: 'Qualificado · data pendente',
  awaiting: 'Aguardando qualificação', disqualified: 'Desqualificado', duplicate: 'Duplicado',
  unattributed: 'Origem sem atribuição comercial', corrected: 'Qualificação corrigida',
};
const reconciliation: Record<string, string> = {
  NOT_PAID: 'O formulário tem origem orgânica ou não confirmada.',
  EXISTING_CONTACT: 'O formulário encontrou um contato existente e falta um vínculo comprovado com a negociação.',
  INCOMPLETE_ATTRIBUTION: 'Faltam identificadores válidos da origem publicitária.',
  RECEIPT_MISMATCH: 'O formulário recebido e sua atribuição comercial estão divergentes.',
  CONTRACT_MISSING: 'O CRM registrou a conversão e ainda precisa de um contrato vinculado.',
  CONTRACT_AMBIGUOUS: 'Há mais de um contrato possível. Confira o vínculo da contratação.',
  CONTRACT_ALREADY_ATTRIBUTED: 'O contrato já consta em outra atribuição.',
  STAGE_HISTORY_MISSING: 'O CRM precisa do histórico da transição para determinar a data comercial.',
};
const events: Record<string, string> = {
  held: 'Retido', pending: 'Liberado · aguardando envio', processing: 'Em processamento',
  sent: 'Recebimento confirmado pela API Meta', dead: 'Interrompido',
};
const eventIssue: Record<string, string> = {
  EVENT_TIME_INVALID: 'A data original está fora da janela de envio.',
  COMMERCIAL_SIGNAL_REVOKED: 'O marco foi corrigido ou perdeu um vínculo obrigatório.',
  GRAPH_AUTH: 'A Meta recusou a credencial ou a permissão.',
  GRAPH_REJECTED: 'A Meta recusou o evento.',
  CAPI_NOT_ACKNOWLEDGED: 'A Meta respondeu e não confirmou o recebimento.',
};
const eventLabel: Record<MetaFunnelEventKind | 'initial_lead', string> = {
  initial_lead: 'Entrada do lead',
  qualified_lead: 'Qualificação', contract_completed: 'Conversão',
};
const insightsIssues: Record<string, string> = {
  INSIGHTS_TOKEN_MISSING: 'A credencial de leitura do investimento e dos formulários está pendente.',
  INSIGHTS_NO_DATA: 'A Meta não retornou métricas para o período e os filtros selecionados.',
  GRAPH_AUTH: 'A Meta recusou o acesso às métricas da conta de anúncios.',
};
const dimensions = [
  { field: 'campaign', id: 'campaign_id', name: 'campaign_name', label: 'Campanha', all: 'Todas as campanhas' },
  { field: 'adset', id: 'adset_id', name: 'adset_name', label: 'Conjunto', all: 'Todos os conjuntos' },
  { field: 'ad', id: 'ad_id', name: 'ad_name', label: 'Anúncio', all: 'Todos os anúncios' },
] as const;

function facts(report: MetaFunnelReport) {
  const insights = report.insights;
  const formatCost = (amount: number) => new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: insights?.currency ?? 'BRL',
  }).format(amount);
  const cost = (denominator: number) => insights && denominator ? formatCost(insights.spend / denominator) : unavailable;
  const share = (numerator: number) => report.paidReceived ? percentage.format(numerator / report.paidReceived) : unavailable;
  return [
    ['Investimento', insights ? formatCost(insights.spend) : unavailable],
    ['Leads captados pela Meta', insights ? count.format(insights.leads) : unavailable],
    ['Leads recebidos no CRM', count.format(report.crmLeads)],
    ['Leads qualificados', count.format(report.qualified)],
    ['Leads desqualificados', count.format(report.disqualified)],
    ['Aguardando qualificação', count.format(report.awaiting)],
    ['Leads convertidos', count.format(report.converted)],
    ['Taxa de qualificação', share(report.qualified)],
    ['Taxa de conversão', share(report.converted)],
    ['CPL', cost(insights?.leads ?? 0)],
    ['CPQL', cost(report.qualified)],
    ['CAC', cost(report.converted)],
    ['Pendências de reconciliação', count.format(report.reconciliationPending)],
  ];
}

export function MetaFunnelSummary() {
  const [filters, setFilters] = useState<MetaFunnelFilters>(() => ({
    from: day(new Date(Date.now() - 29 * 86_400_000)), to: day(new Date()),
  }));
  const [draft, setDraft] = useState(filters);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState('');
  const [withdrawal, setWithdrawal] = useState<{ id: string; name: string } | null>(null);
  const [withdrawalSuccess, setWithdrawalSuccess] = useState('');
  const [correction, setCorrection] = useState<{ id: string; kind: MetaFunnelEventKind; reason: string } | null>(null);
  const { report, error, pending } = useMetaFunnel(filters, revision);
  const mutate = async (operation: () => Promise<void>) => {
    setBusy(true);
    setMutationError('');
    setWithdrawalSuccess('');
    try {
      await operation();
      setCorrection(null);
      setWithdrawal(null);
      setRevision((current) => current + 1);
    } catch (failure) {
      setMutationError(failure instanceof Error ? failure.message : 'Não foi possível concluir a alteração.');
    } finally {
      setBusy(false);
    }
  };
  const paused = report?.capiBlockReason === 'GLOBALLY_PAUSED';
  return (
    <Card className="space-y-4" aria-label="Resultado comercial do Meta Ads">
      <SectionHeader title="Resultado comercial do Meta Ads" description="A qualificação começa em Proposta Enviada. Confira os resultados do funil e a entrega à Meta." descriptionPlacement="visible" />
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault();
        setCorrection(null);
        setWithdrawal(null);
        setFilters({ ...draft });
      }}>
        <Field label="De"><Input type="date" required value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></Field>
        <Field label="Até"><Input type="date" required min={draft.from} value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></Field>
        {dimensions.map(({ field, id, name, label, all }) => {
          const choices = new Map<string, string>();
          for (const item of report?.options ?? []) {
            const key = item[id];
            if (key) choices.set(key, item[name] || key);
          }
          return <Field key={field} label={label}><Select value={draft[field] ?? ''}
            onChange={(event) => setDraft({ ...draft, [field]: event.target.value || undefined })}>
            <option value="">{all}</option>
            {[...choices].map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </Select></Field>;
        })}
        <Button variant="secondary" type="submit" loading={pending}>Aplicar filtros</Button>
      </form>
      {pending && <LoadingState label="Consultando o funil comercial" placeholder={<RecordFieldsSkeleton />} />}
      {error && <Alert tone="danger">{error}</Alert>}
      {mutationError && <Alert tone="danger">{mutationError}</Alert>}
      {withdrawalSuccess && <Alert tone="success">{withdrawalSuccess}</Alert>}
      {report && !pending && <>
        {report.capiBlockReason
          ? <Alert tone="warning">{block[report.capiBlockReason] ?? 'O envio está bloqueado. Confira a configuração da integração.'}</Alert>
          : <Alert tone="info">A autorização global de envio está vigente.</Alert>}
        {(paused || report.capiBlockReason === null) && <Button variant="secondary" loading={busy}
          onClick={() => void mutate(() => setMetaCapiPaused(!paused))}>{paused ? 'Retomar envio global' : 'Pausar envio global'}</Button>}
        {report.insightsIssue && <Text tone="muted">{insightsIssues[report.insightsIssue] ?? 'As métricas da conta de anúncios estão indisponíveis.'}</Text>}
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {facts(report).map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}
        </dl>
        <Text tone="muted">As taxas usam os formulários pagos recebidos no CRM. O período segue a data do formulário. Perdido e Reativação contam como desqualificados quando o lead ainda não recebeu cotação. Após a cotação, ele permanece qualificado mesmo se a venda não fechar.</Text>
        <SectionHeader title="Eventos comerciais" />
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['Gerados', report.eventsGenerated], ['Liberados', report.eventsReleased],
            ['Retidos', report.eventsHeld], ['Pendentes', report.eventsPending],
            ['Enviados', report.eventsDispatched], ['Aceitos pela API', report.eventsAccepted],
            ['Com falha', report.eventsFailed],
          ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}
        </dl>
        <Text tone="muted">{report.lastAcceptedAt ? `Último recebimento confirmado pela API Meta em ${date(report.lastAcceptedAt)}.` : 'Ainda não há recebimento confirmado pela API Meta neste período.'}</Text>
        {report.rows.length > 0 && <details>
          <DisclosureTrigger>Consultar contatos e sinais</DisclosureTrigger>
          <ul className="space-y-3">
            {report.rows.map((row) => <li key={row.id} className="space-y-2">
              <Text className="font-semibold">{row.lead_name} · {row.ad_name || 'Anúncio sem nome'}</Text>
              <Badge tone={row.commercial_status === 'qualified' ? 'success' : 'neutral'}>{commercial[row.commercial_status] || 'Em conferência'}</Badge>
              {row.qualified_at && !row.qualification_corrected_at && <Text tone="muted">Qualificação em {date(row.qualified_at)}</Text>}
              {row.converted_at && !row.conversion_corrected_at && <Text tone="muted">Conversão em {date(row.converted_at)}</Text>}
              {row.conversion_corrected_at && <Text tone="muted">Conversão corrigida administrativamente.</Text>}
              {row.reconciliation_issue && <Text tone="muted">{reconciliation[row.reconciliation_issue] ?? 'Confira a origem e o histórico comercial.'}</Text>}
              {row.events.map((event) => <Text key={event.eventId} tone="muted">
                {eventLabel[event.kind]} · {events[event.status] ?? 'Em conferência'}
                {event.dispatchedAt && !event.acceptedAt ? ` · enviado em ${date(event.dispatchedAt)}` : ''}
                {event.acceptedAt ? ` · confirmado em ${date(event.acceptedAt)}` : ''}
                {event.error ? ` · ${eventIssue[event.error] ?? 'Confira a entrega no histórico da integração.'}` : ''}
              </Text>)}
              <div className="flex flex-wrap gap-2">
                {row.qualified_at && !row.qualification_corrected_at && <Button size="sm" variant="secondary"
                  onClick={() => setCorrection({ id: row.id, kind: 'qualified_lead', reason: '' })}>Corrigir qualificação</Button>}
                {row.converted_at && !row.conversion_corrected_at && <Button size="sm" variant="secondary"
                  onClick={() => setCorrection({ id: row.id, kind: 'contract_completed', reason: '' })}>Corrigir conversão</Button>}
                <Button size="sm" variant="secondary" disabled={busy}
                  onClick={() => setWithdrawal({ id: row.id, name: row.lead_name })}>Registrar revogação</Button>
              </div>
              {withdrawal?.id === row.id && <div className="space-y-2">
                <Text>Confirme o pedido de {withdrawal.name} para interromper os próximos envios à Meta. O atendimento continua normalmente.</Text>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" loading={busy} onClick={() => void mutate(async () => {
                    await withdrawMetaCapiConsent(withdrawal.id);
                    setWithdrawalSuccess(`Revogação registrada para ${withdrawal.name}.`);
                  })}>Confirmar revogação do consentimento</Button>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => setWithdrawal(null)}>Cancelar</Button>
                </div>
              </div>}
              {correction?.id === row.id && <form className="space-y-2" onSubmit={(event) => {
                event.preventDefault();
                void mutate(() => correctMetaFunnel(row.id, correction.kind, correction.reason.trim()));
              }}>
                <Field label={`Motivo da correção · ${eventLabel[correction.kind]}`}>
                  <Input required maxLength={300} value={correction.reason}
                    onChange={(event) => setCorrection({ ...correction, reason: event.target.value })} />
                </Field>
                <Text tone="muted">Use para corrigir erro de registro. Uma desistência preserva a qualificação histórica.</Text>
                <Button type="submit" loading={busy} disabled={!correction.reason.trim()}>Registrar correção</Button>
                <Button type="button" variant="secondary" onClick={() => setCorrection(null)}>Cancelar</Button>
              </form>}
            </li>)}
          </ul>
          {report.rows.length === 50 && <Text tone="muted">Exibindo os 50 formulários mais recentes dos filtros aplicados.</Text>}
        </details>}
      </>}
    </Card>
  );
}
