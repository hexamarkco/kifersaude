import { useState } from 'react';
import { Activity, AlertCircle, ArrowUpRight, Inbox, Plus, RefreshCcw, Search, Send } from 'lucide-react';
import {
  Alert, Badge, Button, Card, DialogTitle, DisclosureTrigger, Drawer, DrawerBody, DrawerFooter,
  DrawerHeader, EmptyState, Field, Input, KpiCard, LoadingState, Pagination, RecordListSkeleton, SectionHeader, Text,
} from '../../../../design-system';
import { metaConnectionLabel } from '../domain/metaAds';
import { useMetaAds } from '../hooks/useMetaAds';
import { MetaFunnelSummary } from './MetaFunnelSummary';

const leadsPerPage = 8;

const date = (value: string | null) => value ? new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'Ainda não registrado';
const outcome: Record<string, string> = {
  started: 'Processamento iniciado', success: 'Concluído', retry: 'Nova tentativa agendada',
  dead: 'Precisa de correção', requeued: 'Recolocado na fila',
  validation_passed: 'Teste validado · nenhum contato ou mensagem criado',
};
const eventLabel: Record<string, string> = {
  initial_lead: 'Entrada do lead', qualified_lead: 'Qualificação', contract_completed: 'Contratação',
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
  const [leadPage, setLeadPage] = useState(1);
  const [showFullHistory, setShowFullHistory] = useState(false);
  const [composer, setComposer] = useState<{ id: string; field: string; original: string | null } | null>(null);
  const { snapshot } = state;
  const forms = snapshot ? Object.entries({
    ...snapshot.settings.forms,
    ...(snapshot.settings.formId ? { [snapshot.settings.formId]: snapshot.settings.commercialField } : {}),
  }) : [];
  const leadCount = snapshot?.attributions.length ?? 0;
  const leadPages = Math.max(1, Math.ceil(leadCount / leadsPerPage));
  const safeLeadPage = Math.min(leadPage, leadPages);
  const leadOffset = (safeLeadPage - 1) * leadsPerPage;
  const attribution = snapshot?.attributions.find((item) => item.id === selected);
  const failedReceipts = snapshot?.receipts.filter((item) => item.status === 'dead') ?? [];
  const failedEvents = snapshot?.events.filter((item) => item.status === 'dead') ?? [];

  return (
    <section className="kds-integration-page" aria-label="Operação do Meta Ads">
      {state.error && !attribution && !composer && <Alert tone="danger"
        action={<Button variant="secondary" onClick={() => void state.refresh()} loading={state.loading}>Atualizar recebimentos</Button>}
      >{state.error}</Alert>}
      {state.message && !attribution && !composer && <Alert tone="success">{state.message}</Alert>}
      {state.loading && !snapshot && <LoadingState label="Carregando Meta Ads" placeholder={<RecordListSkeleton />} />}
      {snapshot && <>
        <Card className="kds-integration-status">
          <SectionHeader
            title={metaConnectionLabel(snapshot)}
            description={`Último recebimento · ${date(snapshot.lastReceivedAt)}`}
            descriptionPlacement="visible"
            action={(
              <div className="kds-integration-actions">
                <Badge tone={snapshot.capiEnabled ? 'info' : 'neutral'}>
                  {snapshot.capiEnabled ? 'Envio comercial liberado no servidor' : 'Envio à Meta desabilitado'}
                </Badge>
                <Button variant="secondary" onClick={() => void state.refresh()} loading={state.loading}><RefreshCcw aria-hidden="true" />Atualizar recebimentos</Button>
              </div>
            )}
          />
        </Card>

        <section className="kds-integration-metrics" aria-label="Resumo do Meta Ads">
          <KpiCard title="Recebimentos" value={String(snapshot.received)} trend={`${snapshot.pending} aguardando processamento`} icon={<Inbox aria-hidden="true" />} />
          <KpiCard title="Leads importados" value={String(snapshot.imported)} trend={`Última importação · ${date(snapshot.lastImportedAt)}`} icon={<Activity aria-hidden="true" />} />
          <KpiCard title="Falhas de recebimento" value={String(snapshot.failed)} data-tone="warning" icon={<AlertCircle aria-hidden="true" />} />
          <KpiCard title="Sinais na fila de envio" value={String(snapshot.eventsPending)} trend={`${snapshot.eventsHeld} aguardando liberação · ${snapshot.eventsFailed} com falha`} icon={<Send aria-hidden="true" />} />
        </section>

        <div className="kds-integration-columns">
          <Card className="kds-integration-card">
            <SectionHeader title="Leads dos anúncios" description="Confira a origem dos contatos. O resultado comercial acompanha as etapas do CRM." descriptionPlacement="visible" />
            <form className="kds-integration-search" onSubmit={(event) => {
              event.preventDefault();
              setSelected('');
              setLeadPage(1);
              state.search(search);
            }}>
              <Field label="Buscar lead por nome ou identificação da Meta">
                <Input type="search" leftIcon={Search} value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} />
              </Field>
              <Button variant="secondary" type="submit" loading={state.loading}>Buscar</Button>
            </form>
            <div aria-busy={state.loading}>
              {snapshot.attributions.length === 0
                ? <EmptyState icon={<Inbox aria-hidden="true" />} title={snapshot.imported === 0 ? 'Nenhum lead da Meta foi importado' : 'Nenhum lead encontrado'}
                    description={snapshot.imported === 0 ? 'Os contatos aparecerão aqui quando o primeiro formulário chegar ao CRM.' : 'Confira o nome ou a identificação informada.'} />
                : <ul className="kds-integration-list" aria-label="Leads recebidos pela Meta">
                    {snapshot.attributions.slice(leadOffset, leadOffset + leadsPerPage).map((item) => (
                      <li key={item.id} className="kds-integration-row">
                        <div className="min-w-0">
                          <Text className="font-semibold">{item.lead_name}</Text>
                          <Text tone="muted">{item.campaign_name || item.ad_name || 'Campanha não identificada'} · {date(item.received_at)}</Text>
                        </div>
                        <Badge tone={item.traffic_type === 'paid' ? 'info' : 'neutral'}>
                          {item.traffic_type === 'paid' ? 'Anúncio' : item.traffic_type === 'organic' ? 'Orgânico' : 'Origem pendente'}
                        </Badge>
                        <Button variant="secondary" size="sm" aria-label={`Ver detalhes de ${item.lead_name}`} onClick={() => setSelected(item.id)}>
                          Ver detalhes <ArrowUpRight aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>}
            </div>
            {leadPages > 1 && <Pagination
              currentPage={safeLeadPage}
              totalPages={leadPages}
              onPageChange={setLeadPage}
              itemsPerPage={leadsPerPage}
              totalItems={leadCount}
            />}
            {leadCount === 50 && <Text tone="muted">Exibindo as 50 entradas mais recentes desta consulta.</Text>}
          </Card>

          <aside className="kds-integration-stack" aria-label="Configuração e pendências">
            <Card className="kds-integration-card">
              <SectionHeader title="Formulários Meta" description={`Formulários configurados: ${forms.length}`} descriptionPlacement="visible" />
              {forms.length === 0 ? <Text tone="muted">Nenhum formulário mapeado.</Text> : (
                <ul className="kds-integration-list">
                  {forms.map(([id, field]) => (
                    <li key={id} className="kds-integration-row">
                      <div className="min-w-0">
                        <Text className="font-semibold">{id}</Text>
                        <Text tone="muted">{field || 'Sem pergunta comercial'}</Text>
                      </div>
                      <Button variant="secondary" size="sm" aria-label={`Editar formulário ${id}`} onClick={() => setComposer({ id, field, original: field })}>Editar</Button>
                    </li>
                  ))}
                </ul>
              )}
              <Button variant="secondary" onClick={() => setComposer({ id: '', field: '', original: null })}><Plus aria-hidden="true" />Novo formulário</Button>
            </Card>

            <Card className="kds-integration-card">
              <SectionHeader title="Envio de sinais" description="Controle do retorno comercial à Meta." descriptionPlacement="visible" />
              <Text tone="muted">{snapshot.capiEnabled
                ? 'O envio segue a autorização da campanha e a janela de cada evento.'
                : 'O CRM continua registrando o avanço comercial. Consulte o motivo do bloqueio no resultado comercial.'}</Text>
              <dl className="kds-integration-facts">
                <div><dt>Aguardando liberação</dt><dd>{snapshot.eventsHeld}</dd></div>
                <div><dt>Com falha</dt><dd>{snapshot.eventsFailed}</dd></div>
              </dl>
            </Card>
          </aside>
        </div>

        <MetaFunnelSummary />

        {(snapshot.failed > 0 || snapshot.eventsFailed > 0) && (
          <Card className="kds-integration-card">
            <SectionHeader title="Pendências da integração" description="Confira falhas de recebimento e de sinais comerciais." descriptionPlacement="visible" />
            {failedReceipts.length + failedEvents.length === 0 && <Text tone="muted">As falhas contabilizadas não aparecem no recorte atual.</Text>}
            <ul className="kds-integration-list">
              {failedReceipts.map((receipt) => (
                <li key={receipt.leadgen_id} className="kds-integration-row">
                  <div>
                    <Text className="font-semibold">Recebimento · {date(receipt.received_at)}</Text>
                    <Text tone="muted">{failure[receipt.last_error_code ?? ''] || 'Confira a configuração e as permissões antes de tentar novamente.'}</Text>
                  </div>
                  <Button variant="secondary" size="sm" loading={state.saving} onClick={() => void state.requeue(receipt.leadgen_id)}>Tentar receber novamente</Button>
                </li>
              ))}
              {failedEvents.map((event) => (
                <li key={event.event_id} className="kds-integration-row">
                  <div>
                    <Text className="font-semibold">{eventLabel[event.kind] ?? 'Evento'} · {date(event.occurred_at)}</Text>
                    <Text tone="muted">{failure[event.last_error_code ?? ''] || 'Confira as permissões e a configuração antes de liberar este sinal.'}</Text>
                  </div>
                  <Button variant="secondary" size="sm" loading={state.saving} onClick={() => void state.requeueEvent(event.event_id)}>Reter para revisão do envio</Button>
                </li>
              ))}
            </ul>
            {failedEvents.length > 0 && <Text tone="muted">A revisão mantém a data original e não envia o sinal. Sinais expirados ou invalidados não podem ser reenviados.</Text>}
          </Card>
        )}

        <Card className="kds-integration-card">
          <SectionHeader title="Histórico da integração" />
          {snapshot.history.length === 0 ? <Text tone="muted">Nenhuma tentativa registrada.</Text> : (
            <ul className="kds-integration-list">
              {(showFullHistory ? snapshot.history : snapshot.history.slice(0, 6)).map((item) => (
                <li key={item.id} className="kds-integration-row">
                  <div>
                    <Text className="font-semibold">{item.direction === 'inbound' ? 'Recebimento' : 'Sinal comercial'}</Text>
                    <Text tone="muted">{date(item.created_at)}</Text>
                    {item.error_code && <Text tone="muted">{failure[item.error_code] || 'Falha de processamento. Verifique a configuração ou aguarde a próxima tentativa.'}</Text>}
                  </div>
                  <Badge tone={item.outcome === 'dead' ? 'danger' : item.outcome === 'success' ? 'success' : 'neutral'}>
                    {outcome[item.outcome] || 'Aguardando verificação'}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          {snapshot.history.length > 6 && <Button variant="secondary" aria-expanded={showFullHistory} onClick={() => setShowFullHistory((current) => !current)}>
            {showFullHistory ? 'Mostrar só as últimas tentativas' : `Ver mais ${snapshot.history.length - 6} tentativas`}
          </Button>}
          {showFullHistory && snapshot.history.length >= 50 && !state.historyEnd && <Button variant="secondary" loading={state.historyLoading} onClick={() => void state.loadHistory()}>Carregar histórico anterior</Button>}
          <details className="kds-integration-disclosure">
            <DisclosureTrigger>Informações para suporte</DisclosureTrigger>
            <div className="kds-integration-stack">
              <Text tone="muted">Recebimento: {snapshot.webhookUrl}</Text>
              <Text tone="muted">Página: {snapshot.settings.pageId} · Formulários: {forms.map(([id]) => id).join(', ')}</Text>
              {snapshot.history.filter((item) => item.error_code).slice(0, 20).map((item) => <Text key={item.id} tone="muted">{item.entity_id} · tentativa {item.attempt} · {item.error_code}</Text>)}
              <Text tone="muted">As credenciais são configuradas exclusivamente no servidor.</Text>
            </div>
          </details>
        </Card>
      </>}

      {composer && (
        <Drawer open side="right" size="md" className="kds-crm-dialog kds-integration-drawer" onOpenChange={(open) => !open && !state.saving && setComposer(null)}>
          <DrawerHeader onClose={() => !state.saving && setComposer(null)}>
            <DialogTitle>{composer.original === null ? 'Novo formulário' : 'Editar formulário'}</DialogTitle>
          </DrawerHeader>
          <DrawerBody>
            <form className="kds-integration-stack" id="meta-mapping-form" onSubmit={async (event) => {
              event.preventDefault();
              if (await state.saveForm(composer.id.trim(), composer.field.trim(), composer.original)) setComposer(null);
            }}>
              <Text tone="muted">Informe o ID do formulário e a chave exata da pergunta comercial. Nome e telefone usam as chaves padrão da Meta.</Text>
              {state.error && <Alert tone="danger">{state.error}</Alert>}
              <Field label="ID do formulário">
                <Input value={composer.id} onChange={(event) => setComposer({ ...composer, id: event.target.value })} maxLength={32} disabled={composer.original !== null || state.saving} />
              </Field>
              <Field label="Chave da pergunta comercial">
                <Input value={composer.field} onChange={(event) => setComposer({ ...composer, field: event.target.value })} maxLength={200} disabled={state.saving} />
              </Field>
              <Alert tone="info" title="Valide o primeiro recebimento">
                O primeiro formulário recebido confirma o caminho até o CRM.
              </Alert>
            </form>
          </DrawerBody>
          <DrawerFooter>
            <Button variant="secondary" disabled={state.saving} onClick={() => setComposer(null)}>Cancelar</Button>
            <Button type="submit" form="meta-mapping-form" loading={state.saving} disabled={!/^\d{1,32}$/.test(composer.id.trim()) || !composer.field.trim() || state.saving}>
              Salvar mapeamento
            </Button>
          </DrawerFooter>
        </Drawer>
      )}

      {attribution && (
        <Drawer open side="right" size="lg" className="kds-crm-dialog kds-integration-drawer" onOpenChange={(open) => !open && !state.saving && setSelected('')}>
          <DrawerHeader onClose={() => !state.saving && setSelected('')}>
            <DialogTitle>{attribution.lead_name}</DialogTitle>
          </DrawerHeader>
          <DrawerBody className="kds-integration-stack">
            {state.error && <Alert tone="danger">{state.error}</Alert>}
            {state.message && <Alert tone="success">{state.message}</Alert>}
            <Card className="kds-integration-card">
              <SectionHeader title="Origem do lead" />
              <dl className="kds-integration-facts">
                <div><dt>Campanha</dt><dd>{attribution.campaign_name || attribution.campaign_id || 'Não informada pela Meta'}</dd></div>
                <div><dt>Conjunto</dt><dd>{attribution.adset_name || attribution.adset_id || 'Não informado pela Meta'}</dd></div>
                <div><dt>Anúncio</dt><dd>{attribution.ad_name || attribution.ad_id || 'Não informado pela Meta'}</dd></div>
                <div><dt>Preenchimento na Meta</dt><dd>{date(attribution.meta_created_at)}</dd></div>
                <div><dt>Formulário</dt><dd>{attribution.form_id}</dd></div>
                <div><dt>Resposta comercial</dt><dd>{attribution.commercial_answer || 'Não recebida ou campo ainda não mapeado'}</dd></div>
                <div><dt>Cadastro no CRM</dt><dd>{attribution.matched_existing ? 'Contato existente preservado' : 'Novo contato'}</dd></div>
                <div><dt>Origem do formulário</dt><dd>{attribution.traffic_type === 'paid' ? 'Anúncio identificado' : attribution.traffic_type === 'organic' ? 'Preenchimento orgânico · sem sinal publicitário' : 'Origem não confirmada · sem sinal publicitário'}</dd></div>
              </dl>
              <details className="kds-integration-disclosure">
                <DisclosureTrigger>Identificação para suporte</DisclosureTrigger>
                <Text tone="muted">Lead Meta: {attribution.leadgen_id} · CRM: {attribution.lead_id} · Anúncio: {attribution.ad_id || 'Ausente'}</Text>
              </details>
            </Card>
          </DrawerBody>
        </Drawer>
      )}
    </section>
  );
}
