import { Activity, AlertCircle, Inbox, Send } from 'lucide-react';
import { Heading, KpiCard, LoadingState, RecordFieldsSkeleton, Text } from '../../../../design-system';
import { useState } from 'react';
import { Alert, Button, Card, Field, Select, Input, SectionHeader } from '../../../../design-system';
import { metaConnectionLabel } from '../domain/metaAds';
import { useMetaAds } from '../hooks/useMetaAds';
import { MetaCommercialReview } from './MetaCommercialReview';

const date = (value: string | null) => value ? new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'Ainda não registrado';
const outcome: Record<string, string> = {
  started: 'Processamento iniciado', success: 'Concluído', retry: 'Nova tentativa agendada',
  dead: 'Precisa de correção', requeued: 'Recolocado na fila',
  validation_passed: 'Teste validado · nenhum contato ou mensagem criado',
};
const failure: Record<string, string> = {
  GRAPH_AUTH: 'Acesso à Meta recusado. Peça ao administrador para verificar a credencial.',
  MISSING_CONTACT_FIELDS: 'O formulário não trouxe nome e telefone válidos.',
  ORIGIN_MISMATCH: 'A origem recebida não corresponde à página e ao formulário configurados.',
  AMBIGUOUS_CONTACT: 'Há mais de um contato com o mesmo telefone. Confira os cadastros antes de tentar novamente.',
  LEAD_DEFAULTS_MISSING: 'Configure origem, responsável e status inicial para receber leads.',
  GRAPH_REJECTED: 'A Meta recusou a consulta. Confira as permissões do aplicativo e do formulário.',
  EVENT_TIME_INVALID: 'O sinal ficou fora do prazo de envio. A data original deve ser preservada.',
  QUALIFICATION_REVOKED: 'Uma nova avaliação retirou a qualificação deste lead.',
  COMMERCIAL_SIGNAL_REVOKED: 'O vínculo ou a avaliação comercial mudou. Confira o registro antes de continuar.',
};

export default function MetaAdsPanel() {
  const state = useMetaAds();
  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const [formId, setFormId] = useState('');
  const [commercialField, setCommercialField] = useState('');
  const [expectedField, setExpectedField] = useState<string | null>(null);
  const snapshot = state.snapshot;
  const forms = snapshot ? Object.entries({ ...snapshot.settings.forms, ...(snapshot.settings.formId ? { [snapshot.settings.formId]: snapshot.settings.commercialField } : {}) }) : [];
  const attribution = snapshot?.attributions.find((item) => item.id === selected);
  return <section className="space-y-4">
    <SectionHeader title="Recebimento de leads" description="Acompanhe formulários e avaliações comerciais." descriptionPlacement="visible"
      action={<Button variant="secondary" onClick={() => void state.refresh()} loading={state.loading}>Atualizar recebimentos</Button>} />
    {state.loading && !snapshot && <LoadingState label="Carregando Meta Ads" placeholder={<RecordFieldsSkeleton />} />}
    {state.error && <Alert tone="danger">{state.error}</Alert>}
    {state.message && <Alert>{state.message}</Alert>}
    {snapshot && <>
      <section className="kds-workspace-record-metrics" aria-label="Resumo do Meta Ads">
        <KpiCard title="Recebimentos" value={snapshot.received} trend={`${snapshot.pending} aguardando processamento`} icon={<Inbox aria-hidden="true" />} />
        <KpiCard title="Leads importados" value={snapshot.imported} trend={`Última importação · ${date(snapshot.lastImportedAt)}`} icon={<Activity aria-hidden="true" />} />
        <KpiCard title="Falhas de recebimento" value={snapshot.failed} data-tone="warning" icon={<AlertCircle aria-hidden="true" />} />
        <KpiCard title="Sinais na fila de envio" value={snapshot.eventsPending} trend={`${snapshot.eventsHeld} aguardando liberação · ${snapshot.eventsFailed} com falha`} icon={<Send aria-hidden="true" />} />
      </section>
      <Card>
        <Heading level={3} className="font-[var(--font-display)] text-lg">{metaConnectionLabel(snapshot)}</Heading>
        <Text className="mt-2 text-sm">Formulários configurados: {forms.length}</Text>
        <Text className="text-sm text-[var(--text-muted)]">A configuração do formulário não comprova a assinatura da página. O primeiro recebimento confirma o caminho até o CRM.</Text>
        <Text className="mt-4">Último recebimento · {date(snapshot.lastReceivedAt)}</Text>
      </Card>
      <Card>
        <Heading level={3} className="font-[var(--font-display)] text-lg">Mapeamento dos formulários Meta</Heading>
        <Text className="mt-2 text-sm">Autorize o ID do formulário e a chave exata da pergunta comercial. Nome completo e telefone usam as chaves padrão da Meta.</Text>
        <div className="mt-3 space-y-2">
          {forms.map(([id, field]) => <div key={id} className="flex flex-wrap items-center justify-between gap-2">
            <div><Text className="text-sm">{id}</Text><Text className="text-xs text-[var(--text-muted)]">{field || 'Sem pergunta comercial'}</Text></div>
            <Button variant="secondary" onClick={() => { setFormId(id); setCommercialField(field); setExpectedField(field); }}>Editar</Button>
          </div>)}
        </div>
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void state.saveForm(formId.trim(), commercialField.trim(), expectedField); }}>
          <Field label="ID do formulário"><Input value={formId} onChange={(e) => { setFormId(e.target.value); setExpectedField(null); }} maxLength={32} disabled={expectedField !== null} /></Field>
          <Field label="Chave da pergunta comercial"><Input value={commercialField} onChange={(e) => setCommercialField(e.target.value)} maxLength={200} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={state.saving} disabled={!/^\d{1,32}$/.test(formId.trim()) || !commercialField.trim() || state.saving}>Salvar mapeamento</Button>
            <Button type="button" variant="secondary" onClick={() => { setFormId(''); setCommercialField(''); setExpectedField(null); }}>Novo formulário</Button>
          </div>
        </form>
        <Text className="mt-2 text-xs text-[var(--text-muted)]">Salvar não comprova a entrega do webhook. Valide o recebimento antes de iniciar uma campanha.</Text>
      </Card>
      <Alert tone="warning" title={snapshot.capiEnabled ? 'Envio comercial liberado no servidor' : 'Envio à Meta desabilitado'}>
        {snapshot.capiEnabled ? 'Somente sinais liberados individualmente podem ser enviados.' : 'As avaliações ficam registradas no CRM. O envio exige revisão das restrições de dados de saúde, aprovação da configuração e autorização explícita.'}
      </Alert>
      <Card>
        <Heading level={3} className="font-[var(--font-display)] text-lg">Leads dos anúncios: origem e resultado</Heading>
        <Text className="mt-2 text-sm text-[var(--text-muted)]">Confira de qual anúncio veio o contato e registre a modalidade, a qualificação e o fechamento da negociação.</Text>
        <form className="my-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); state.search(search); setSelected(''); }}>
          <Field label="Buscar lead por nome ou identificação da Meta"><Input value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} /></Field>
          <Button variant="secondary" type="submit" loading={state.loading}>Buscar</Button>
        </form>
        {snapshot.attributions.length === 0 ? <Text className="mt-2 text-sm">{snapshot.imported===0 ? 'Nenhum lead da Meta foi importado. Após configurar e ativar o recebimento, acompanhe o primeiro formulário enviado.' : 'Nenhum lead encontrado nesta busca. Confira o nome ou a identificação informada.'}</Text> : <>
          <Field label="Lead recebido pela Meta"><Select value={selected} onChange={(e) => setSelected(e.target.value)}>
            <option value="">Selecione um lead para conferir</option>
            {snapshot.attributions.map((item) => <option key={item.id} value={item.id}>{item.lead_name} · {date(item.received_at)}</option>)}
          </Select></Field>
          {attribution && <div className="mt-4 space-y-4">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt>Campanha</dt><dd>{attribution.campaign_name || attribution.campaign_id || 'Não informada pela Meta'}</dd></div>
              <div><dt>Conjunto</dt><dd>{attribution.adset_name || attribution.adset_id || 'Não informado pela Meta'}</dd></div>
              <div><dt>Anúncio</dt><dd>{attribution.ad_name || attribution.ad_id || 'Não informado pela Meta'}</dd></div>
              <div><dt>Preenchimento na Meta</dt><dd>{date(attribution.meta_created_at)}</dd></div>
              <div><dt>Formulário</dt><dd>{attribution.form_id}</dd></div>
              <div><dt>Resposta comercial do formulário</dt><dd>{attribution.commercial_answer || 'Não recebida ou campo ainda não mapeado'}</dd></div>
              <div><dt>Cadastro no CRM</dt><dd>{attribution.matched_existing ? 'Contato existente preservado' : 'Novo contato'}</dd></div>
              <div><dt>Origem do formulário</dt><dd>{attribution.traffic_type === 'paid' ? 'Anúncio identificado' : attribution.traffic_type === 'organic' ? 'Preenchimento orgânico · sem sinal publicitário' : 'Origem ainda não confirmada · sem sinal publicitário'}</dd></div>
            </dl>
            <MetaCommercialReview key={`${attribution.id}:${attribution.latest_review?.reviewed_at ?? ''}`} attribution={attribution} saving={state.saving} save={state.review} />
          </div>}
        </>}
        <Text className="mt-3 text-xs text-[var(--text-muted)]">Exibindo até 50 entradas recentes. O histórico completo permanece armazenado.</Text>
      </Card>
      {snapshot.failed > 0 && <Card>
        <Heading level={3} className="font-[var(--font-display)] text-lg">Recebimentos que precisam de correção</Heading>
        {snapshot.receipts.filter((receipt) => receipt.status === 'dead').map((receipt) => <div key={receipt.leadgen_id} className="mt-3 space-y-2">
          <Text className="text-sm">{date(receipt.received_at)} · {failure[receipt.last_error_code ?? ''] || 'Confira a configuração e as permissões antes de tentar novamente.'}</Text>
          <Button variant="secondary" loading={state.saving} onClick={() => void state.requeue(receipt.leadgen_id)}>Tentar receber novamente</Button>
        </div>)}
      </Card>}
      {snapshot.eventsFailed > 0 && <Card>
        <Heading level={3} className="font-[var(--font-display)] text-lg">Sinais comerciais com falha</Heading>
        {snapshot.events.filter((event) => event.status === 'dead').map((event) => <div key={event.event_id} className="mt-3 space-y-2">
          <Text className="text-sm">{date(event.occurred_at)} · {event.kind === 'qualified_lead' ? 'Qualificação' : 'Contratação'} · {failure[event.last_error_code ?? ''] || 'Confira as permissões e a configuração antes de liberar este sinal.'}</Text>
          <Button variant="secondary" loading={state.saving} onClick={() => void state.requeueEvent(event.event_id)}>Reter para revisão do envio</Button>
        </div>)}
        <Text className="mt-3 text-sm text-[var(--text-muted)]">A revisão mantém a data original e não envia o sinal. Sinais expirados ou invalidados pela avaliação comercial não podem ser reenviados.</Text>
      </Card>}
      <Card>
        <Heading level={3} className="font-[var(--font-display)] text-lg">Histórico da integração</Heading>
        {snapshot.history.length === 0 ? <Text className="text-sm">Nenhuma tentativa registrada.</Text> : <ul className="mt-3 space-y-2 text-sm">
          {snapshot.history.map((item, index) => <li key={`${item.created_at}:${index}`}>
            {date(item.created_at)} · {item.direction === 'inbound' ? 'Recebimento' : 'Sinal comercial'} · {outcome[item.outcome] || 'Aguardando verificação'}
            {item.error_code && <Text className="text-[var(--text-muted)]">{failure[item.error_code] || 'Falha de processamento. Verifique a configuração ou aguarde a próxima tentativa.'}</Text>}
          </li>)}
        </ul>}
        {snapshot.history.length>=50 && !state.historyEnd && <Button className="mt-3" variant="secondary" loading={state.historyLoading} onClick={() => void state.loadHistory()}>Carregar histórico anterior</Button>}
        <details className="mt-4 text-xs text-[var(--text-muted)]">
          <summary>Informações para suporte</summary>
          <Text className="mt-2 break-all">Recebimento: {snapshot.webhookUrl}</Text>
          <Text>Página: {snapshot.settings.pageId} · Formulários: {forms.map(([id]) => id).join(', ')}</Text>
          {attribution && <Text>Lead Meta: {attribution.leadgen_id} · CRM: {attribution.lead_id} · Anúncio: {attribution.ad_id || 'Ausente'}</Text>}
          {snapshot.history.filter((item) => item.error_code).slice(0,20).map((item) => <Text key={item.id}>{item.entity_id} · tentativa {item.attempt} · {item.error_code}</Text>)}
          <Text>As credenciais são configuradas exclusivamente no servidor.</Text>
        </details>
      </Card>
    </>}
  </section>;
}
