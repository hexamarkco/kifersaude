import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Copy, RefreshCcw, Save } from "lucide-react";
import {
  Alert, Badge, Button, Card, DialogTitle, DisclosureTrigger, Drawer, DrawerBody,
  DrawerFooter, DrawerHeader, Field, IconButton, Image, Input, PanelAdaptiveLoadingFrame, SectionHeader,
  Switch, Text, TextLink, WhatsAppApiSkeleton,
} from "../../../../design-system";

import { configService } from "../../data/configService";
import {
  AUTO_CONTACT_INTEGRATION_SLUG,
  normalizeAutoContactSettings,
  type AutoContactSettings,
} from "../../../../lib/autoContactService";
import type { IntegrationSetting } from "../../domain/types";
import { toast } from "../../../../lib/toast";
import { formatConnectionStatusLabel, WhatsAppProviderOperationsPanel } from '../../../communication/whatsapp';
import {
  loadWhatsAppChannelState,
  type ChannelAdminState,
  type WhatsAppProvider,
  type WhatsAppAdminAction,
  type WhatsAppAdminOptions,
} from "../data/integrationsApi";

const providers = ["whapi", "zapi", "uazapi"] as const;
const providerNames = { whapi: "WHAPI Cloud", zapi: "Z-API", uazapi: "Uazapi" } as const;

type MessageState = { type: "success" | "error"; text: string } | null;
const formatDiagnosticDate = (value: string) => new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "medium",
}).format(new Date(value));

export default function WhatsAppApiSettingsPanel() {
  const [autoContactIntegration, setAutoContactIntegration] =
    useState<IntegrationSetting | null>(null);
  const [autoContactSettings, setAutoContactSettings] =
    useState<AutoContactSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshingHealth, setRefreshingHealth] = useState(false);
  const [changingProvider, setChangingProvider] = useState(false);
  const [transferPending, setTransferPending] = useState(false);
  const [transport, setTransport] = useState<ChannelAdminState["transport"]>();
  const [managingConnection, setManagingConnection] = useState(false);
  const [pairing, setPairing] = useState<ChannelAdminState["pairing"]>();
  const [disconnectConfirmation, setDisconnectConfirmation] = useState(false);
  const [selection, setSelection] = useState<WhatsAppProvider>();
  const selectedProvider = selection;
  const provider = selectedProvider ? transport?.providers[selectedProvider] : undefined;

  const setStatusMessage = (message: MessageState) => {
    if (!message) return;
    if (message.type === "success") toast.success(message.text);
    else toast.error(message.text);
  };

  const [enabled, setEnabled] = useState(false);
  const [tokenConfigured, setTokenConfigured] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookAuthentication, setWebhookAuthentication] =
    useState<"header" | "legacy_query">("legacy_query");
  const [webhookHeaderName, setWebhookHeaderName] = useState("");
  const [channelStatus, setChannelStatus] = useState("unknown");
  const [channelPhone, setChannelPhone] = useState("");
  const [lastHealthCheck, setLastHealthCheck] = useState<string | null>(null);
  const [webhookDiagnostics, setWebhookDiagnostics] = useState<
    NonNullable<ChannelAdminState["config"]["webhookDiagnostics"]>
  >({});
  const settingsLoadRequestIdRef = useRef(0);
  const channelStateRequestIdRef = useRef(0);

  const loadChannelState = useCallback(async (
    action: WhatsAppAdminAction,
    options?: WhatsAppAdminOptions,
  ) => {
    const requestId = ++channelStateRequestIdRef.current;
    const payload = await loadWhatsAppChannelState(action, options);
    if (requestId !== channelStateRequestIdRef.current) return false;

    setTransport(payload.transport);
    setPairing(payload.pairing);
    setTokenConfigured(payload.config?.tokenConfigured === true);
    setWebhookUrl(payload.config?.webhookUrl?.trim() || "");
    setWebhookAuthentication(
      payload.config?.webhookAuthentication === "header"
        ? "header"
        : "legacy_query",
    );
    setWebhookHeaderName(payload.config?.webhookHeaderName?.trim() || "");
    setWebhookDiagnostics(payload.config?.webhookDiagnostics ?? {});
    setChannelStatus(payload.channel?.connection_status?.trim() || "unknown");
    setChannelPhone(payload.channel?.phone_number?.trim() || "");
    setLastHealthCheck(payload.channel?.last_health_check_at ?? null);
    return true;
  }, []);

  const loadSettings = useCallback(async () => {
    const requestId = ++settingsLoadRequestIdRef.current;
    setLoading(true);
    setLoadError(false);
    setStatusMessage(null);

    try {
      const [integration] = await Promise.all([
        configService.getIntegrationSetting(AUTO_CONTACT_INTEGRATION_SLUG),
        loadChannelState("getConfig"),
      ]);
      if (requestId !== settingsLoadRequestIdRef.current) return;
      const normalized = normalizeAutoContactSettings(integration?.settings);

      setAutoContactIntegration(integration);
      setAutoContactSettings(normalized);

      setEnabled(normalized.enabled);
    } catch (error) {
      if (requestId !== settingsLoadRequestIdRef.current) return;
      setLoadError(true);
      console.error("[WhatsAppApiSettings] Error loading settings:", error);
      setStatusMessage({
        type: "error",
        text: "Erro ao carregar configurações.",
      });
    } finally {
      if (requestId === settingsLoadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [loadChannelState]);

  useEffect(() => {
    void loadSettings();
    return () => {
      settingsLoadRequestIdRef.current += 1;
      channelStateRequestIdRef.current += 1;
    };
  }, [loadSettings]);

  const handleSave = async () => {
    if (!autoContactIntegration) {
      setStatusMessage({
        type: "error",
        text: "Integração de automação não configurada.",
      });
      return;
    }

    setSaving(true);
    setStatusMessage(null);

    const currentMessageTemplates = autoContactSettings?.messageTemplates || [];
    const fallbackSettings = normalizeAutoContactSettings(
      autoContactIntegration.settings,
    );
    const currentFlows = autoContactSettings?.flows || fallbackSettings.flows;
    const currentScheduling =
      autoContactSettings?.scheduling || fallbackSettings.scheduling;
    const currentMonitoring =
      autoContactSettings?.monitoring || fallbackSettings.monitoring;
    const currentLogging =
      autoContactSettings?.logging || fallbackSettings.logging;
    const currentAutoSend =
      autoContactSettings?.autoSend ?? fallbackSettings.autoSend;

    const newSettings = {
      enabled,
      autoSend: currentAutoSend,
      messageTemplates: currentMessageTemplates,
      flows: currentFlows,
      scheduling: currentScheduling,
      monitoring: currentMonitoring,
      logging: currentLogging,
    };

    try {
      const { data, error } = await configService.updateIntegrationSetting(autoContactIntegration.id, { settings: newSettings });
      if (error) throw error;

      const updatedIntegration = data ?? autoContactIntegration;
      const normalized = data ? normalizeAutoContactSettings(data.settings) : normalizeAutoContactSettings(newSettings);
      setAutoContactIntegration(updatedIntegration);
      setAutoContactSettings(normalized);
      setEnabled(normalized.enabled);
      setStatusMessage({ type: "success", text: "Configuração salva com sucesso." });
      try {
        await loadChannelState("getConfig");
      } catch {
        toast.error("Configuração salva. Atualize a conexão para consultar o canal.");
      }
    } catch {
      setStatusMessage({ type: "error", text: "Erro ao salvar a configuração. Tente novamente." });
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshHealth = async () => {
    setRefreshingHealth(true);

    try {
      const applied = await loadChannelState("refreshHealth");
      if (applied) {
        toast.info("Verificação concluída. Confira o estado da conexão.");
      }
    } catch (error) {
      console.error("[WhatsAppApiSettings] Error refreshing health:", error);
      toast.error("Não foi possível atualizar a saúde do canal.");
    } finally {
      setRefreshingHealth(false);
    }
  };

  const handleVerifyProvider = async () => {
    if (!selectedProvider) return;
    setRefreshingHealth(true);
    try {
      await loadChannelState("refreshHealth", { provider: selectedProvider });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível verificar a conexão.");
    } finally {
      setRefreshingHealth(false);
    }
  };

  const handleSwitchProvider = async () => {
    if (!transport || !selectedProvider) return;
    setChangingProvider(true);
    try {
      await loadChannelState("switchProvider", { provider: selectedProvider, revision: transport.revision, transferPending });
      setTransferPending(false);
      toast.success(`${providerNames[selectedProvider]} é o provedor ativo.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível trocar o provedor.");
    } finally {
      setChangingProvider(false);
    }
  };

  const handleUazapiAction = async (
    action: "connectUazapi" | "disconnectUazapi" | "recoverHistory",
    pairWithChannelPhone = false,
  ) => {
    if (!transport) return;
    setManagingConnection(true);
    setDisconnectConfirmation(false);
    try {
      await loadChannelState(action, { revision: transport.revision, pairWithChannelPhone });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível concluir a ação.");
    } finally {
      setManagingConnection(false);
    }
  };

  const handleCopyWebhook = async () => {
    if (!webhookUrl) return;

    try {
      let copied = false;

      if (navigator.clipboard?.writeText && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(webhookUrl);
          copied = true;
        } catch {
          // Safari pode bloquear a API mesmo em contexto seguro; use o fallback abaixo.
        }
      }

      if (!copied) {
        const fallbackInput = document.createElement("textarea");
        fallbackInput.value = webhookUrl;
        fallbackInput.setAttribute("readonly", "");
        fallbackInput.style.position = "fixed";
        fallbackInput.style.opacity = "0";
        fallbackInput.style.pointerEvents = "none";
        document.body.appendChild(fallbackInput);
        fallbackInput.select();

        copied = document.execCommand("copy");
        fallbackInput.remove();

        if (!copied) throw new Error("Clipboard fallback failed");
      }

      toast.success("Endereço da conexão copiado.");
    } catch {
      toast.error("Não foi possível copiar o endereço da conexão agora.");
    }
  };

  if (!autoContactIntegration && !loading) {
    return loadError ? (
      <Alert tone="danger" title="Não foi possível carregar o WhatsApp."
        action={<Button variant="secondary" onClick={() => void loadSettings()}>Tentar novamente</Button>}
      >
        Tente carregar novamente para verificar o estado da conexão.
      </Alert>
    ) : (
      <Alert tone="warning" title="Canal de automação ainda não configurado.">
        Peça ao responsável pelo sistema para concluir a configuração do WhatsApp.
      </Alert>
    );
  }

  const activeProvider = transport?.activeProvider;
  const activeProviderStatus = activeProvider ? transport?.providers[activeProvider] : undefined;
  const usesWhapiDiagnostics = !activeProvider || activeProvider === "whapi";
  const lastInbound = usesWhapiDiagnostics ? webhookDiagnostics.lastInboundMessageAt : activeProviderStatus?.lastInboundAt;
  const lastEvent = usesWhapiDiagnostics ? webhookDiagnostics.lastWebhookAt : activeProviderStatus?.lastWebhookAt;
  const receiptState = !usesWhapiDiagnostics
    ? lastInbound ? "Recebimento confirmado" : "Aguardando primeira mensagem"
    : webhookDiagnostics.status === "receiving_messages" ? "Recebendo mensagens"
      : webhookDiagnostics.status === "error" ? "Falha no recebimento"
        : webhookDiagnostics.status === "message_event_missing" ? "Evento de mensagem ausente" : "Aguardando primeira mensagem";
  const receiptTone = usesWhapiDiagnostics && webhookDiagnostics.status === "error" ? "danger"
    : !usesWhapiDiagnostics ? lastInbound ? "success" : "neutral"
      : webhookDiagnostics.status === "receiving_messages" ? "success" : "neutral";
  const automationChanged = enabled !== autoContactSettings?.enabled;
  const switching = Boolean(transport && selectedProvider && selectedProvider !== activeProvider);
  const providerBusy = changingProvider || refreshingHealth || managingConnection;

  const closeProvider = () => {
    if (providerBusy) return;
    setSelection(undefined);
    setPairing(undefined);
    setDisconnectConfirmation(false);
    setTransferPending(false);
  };

  return (
    <PanelAdaptiveLoadingFrame
      placeholder={<WhatsAppApiSkeleton />}
      loading={loading}
      label="Carregando conexão do WhatsApp"
      hasContent={autoContactIntegration !== null}
      overlayLabel="Atualizando conexão do WhatsApp..."
      stageClassName="min-h-[340px]"
    >
      <div className="kds-integration-page">
        <div className="kds-integration-columns">
          <Card className="kds-integration-card">
            <SectionHeader
              title="Canal principal"
              description={channelPhone || activeProviderStatus?.phone || "Número do canal ainda não informado."}
              descriptionPlacement="visible"
              action={<Button variant="secondary" onClick={handleRefreshHealth} loading={refreshingHealth} disabled={providerBusy}><RefreshCcw aria-hidden="true" />Atualizar conexão</Button>}
            />
            <dl className="kds-integration-facts">
              <div><dt>Conexão</dt><dd><Badge tone={channelStatus.toUpperCase() === "AUTH" ? "success" : "warning"}>{formatConnectionStatusLabel(channelStatus)}</Badge></dd></div>
              <div><dt>Provedor ativo</dt><dd>{activeProvider ? providerNames[activeProvider] : "Ainda não confirmado"}</dd></div>
              <div><dt>Acesso à API</dt><dd>{tokenConfigured ? "Credenciais configuradas" : "Configuração pendente"}</dd></div>
              <div><dt>Última verificação</dt><dd>{lastHealthCheck ? formatDiagnosticDate(lastHealthCheck) : "Ainda não registrada"}</dd></div>
            </dl>
          </Card>

          <Card className="kds-integration-card">
            <SectionHeader title="Entrada nos fluxos" description="Libere a entrada de novos contatos nos fluxos. Os disparos são controlados na aba Automações." descriptionPlacement="visible" />
            <div className="kds-integration-actions kds-integration-automation-control">
              <Text className="font-semibold">Ativar canal para automações</Text>
              <Switch checked={enabled} disabled={saving} onChange={(event) => setEnabled(event.target.checked)} aria-label="Ativar canal para automações" />
            </div>
            <Button disabled={!automationChanged || saving} loading={saving} onClick={handleSave}><Save aria-hidden="true" />Salvar configuração</Button>
          </Card>
        </div>

        <div className="kds-integration-columns">
          <Card className="kds-integration-card">
            <SectionHeader title="Provedores de WhatsApp" description="Consulte e teste cada provedor antes de ativá-lo no canal." descriptionPlacement="visible" />
            {(transport?.uncertainAttempts ?? 0) > 0 && (
              <Alert tone="warning">Há {transport?.uncertainAttempts} envio(s) sem confirmação. Confira as conversas com o suporte antes de tentar de novo.</Alert>
            )}
            {transport ? <ul className="kds-integration-list">
              {providers.filter((name) => transport.providers[name]).map((name) => {
                const status = transport.providers[name];
                return (
                  <li key={name} className="kds-integration-row">
                    <div>
                      <Text className="font-semibold">{providerNames[name]}</Text>
                      <Text tone="muted">{status?.configured ? status.phone || "Credenciais cadastradas" : "Credenciais pendentes"}</Text>
                    </div>
                    <Badge tone={name === activeProvider ? "success" : "neutral"}>{name === activeProvider ? "Em uso" : "Alternativo"}</Badge>
                    <Button variant="secondary" size="sm" aria-label={`Ver detalhes de ${providerNames[name]}`} onClick={() => setSelection(name)}>
                      Ver detalhes <ArrowUpRight aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ul> : <Text tone="muted">A configuração dos provedores ainda não está disponível.</Text>}
          </Card>

          <Card className="kds-integration-card">
            <SectionHeader title="Recebimento de mensagens" description="Acompanhe os eventos que chegam ao CRM." descriptionPlacement="visible" />
            <div><Badge tone={receiptTone}>{receiptState}</Badge></div>
            <dl className="kds-integration-facts">
              <div><dt>Última mensagem</dt><dd>{lastInbound ? formatDiagnosticDate(lastInbound) : "Ainda não registrada"}</dd></div>
              <div><dt>Último evento</dt><dd>{lastEvent ? formatDiagnosticDate(lastEvent) : "Ainda não registrado"}</dd></div>
            </dl>
            {usesWhapiDiagnostics && webhookDiagnostics.status === "error" && (
              <Alert tone="danger" title="O último webhook falhou">Confira os detalhes para suporte.</Alert>
            )}
            {usesWhapiDiagnostics && webhookDiagnostics.status === "message_event_missing" && (
              <Alert tone="warning">O webhook responde, mas o evento de mensagem ainda precisa ser configurado.</Alert>
            )}
          </Card>
        </div>

        {activeProvider === "zapi" && transport && <WhatsAppProviderOperationsPanel key={transport.revision} revision={transport.revision} />}

        {usesWhapiDiagnostics && (
          <details className="kds-integration-disclosure kds-integration-support">
            <DisclosureTrigger>API e diagnóstico para suporte</DisclosureTrigger>
            <div className="kds-integration-stack">
              <Field label="Endereço de recebimento">
                <Input readOnly value={webhookUrl} action={
                  <IconButton variant="icon" size="sm" aria-label="Copiar endereço da conexão" onClick={handleCopyWebhook} disabled={!webhookUrl}>
                    <Copy aria-hidden="true" />
                  </IconButton>
                } />
              </Field>
              <Text tone="muted">
                Configure os eventos de mensagens, status e canal no modo Body. A chave fica no servidor.
                {webhookAuthentication === "header"
                  ? ` Use o cabeçalho ${webhookHeaderName || "X-Kifer-Webhook-Secret"}.`
                  : ` Use o parâmetro secret ou o cabeçalho ${webhookHeaderName || "X-Kifer-Webhook-Secret"}.`}
              </Text>
              {webhookDiagnostics.lastMessageWebhookAt && <Text tone="muted">Último evento de mensagem persistido: {formatDiagnosticDate(webhookDiagnostics.lastMessageWebhookAt)}.</Text>}
              {webhookDiagnostics.status === "error" && (
                <Alert tone="danger">{webhookDiagnostics.lastError || "Consulte os logs da função responsável pelo recebimento."}</Alert>
              )}
              {webhookDiagnostics.status === "message_event_missing" && (
                <Text>Na Whapi, habilite o evento <strong>messages</strong>, ação <strong>post</strong>, método <strong>POST</strong> e modo <strong>Body</strong>.</Text>
              )}
              {!tokenConfigured && <Text>Peça ao suporte para configurar <code>WHAPI_TOKEN</code> com a chave da <TextLink href="https://whapi.cloud" target="_blank" rel="noopener noreferrer">Whapi Cloud</TextLink>.</Text>}
            </div>
          </details>
        )}
      </div>

      {selectedProvider && provider && (
        <Drawer open side="right" size="md" className="kds-crm-dialog kds-integration-drawer" onOpenChange={(open) => !open && closeProvider()}>
          <DrawerHeader onClose={closeProvider}><DialogTitle>{providerNames[selectedProvider]}</DialogTitle></DrawerHeader>
          <DrawerBody className="kds-integration-stack">
            <dl className="kds-integration-facts">
              <div><dt>Credenciais</dt><dd>{provider.configured ? "Cadastradas no servidor" : "Pendentes no servidor"}</dd></div>
              <div><dt>Conexão</dt><dd>{provider.connected === true ? "Confirmada" : provider.connected === false ? "Indisponível" : "Ainda não verificada"}</dd></div>
              <div><dt>Número</dt><dd>{provider.phone || "Ainda não informado"}</dd></div>
              <div><dt>Última verificação</dt><dd>{provider.checkedAt ? formatDiagnosticDate(provider.checkedAt) : "Ainda não registrada"}</dd></div>
            </dl>
            {provider.capabilities?.remoteHistory === false && <Text>O histórico já recebido continua no CRM. Este provedor não oferece importação de mensagens anteriores.</Text>}
            {provider.capabilities?.remoteHistory && !provider.capabilities.recoveryAfterReconnect && <Text>Use a sincronização manual após uma queda de conexão.</Text>}
            {provider.capabilities?.forward === false && <Text>Encaminhar pelo WhatsApp está indisponível com este provedor.</Text>}
            {provider.capabilities?.star === false && <Text>Marcar mensagens com estrela está indisponível com este provedor.</Text>}
            {provider.error && <Alert tone="warning">{provider.error}</Alert>}
            {selectedProvider !== "whapi" && (
              <>
                <Text tone="muted">{provider.lastWebhookAt ? `Último evento de recebimento · ${formatDiagnosticDate(provider.lastWebhookAt)}` : "Recebimento ainda não confirmado."}</Text>
                {provider.lastInboundAt && <Text tone="muted">Última mensagem · {formatDiagnosticDate(provider.lastInboundAt)}</Text>}
                <details className="kds-integration-disclosure">
                  <DisclosureTrigger>Configuração avançada para suporte</DisclosureTrigger>
                  <div className="kds-integration-stack">
                    <Field label={`Endereço base da conexão · ${providerNames[selectedProvider]}`}><Input readOnly value={provider.webhookUrl ?? ""} /></Field>
                    <Text tone="muted">Use o endereço nos eventos de recebimento, envio, status e conexão. Acrescente o parâmetro <code>secret</code> com a chave do servidor.</Text>
                    {!provider.webhookConfigured && <Text>Chave de recebimento ausente no servidor.</Text>}
                  </div>
                </details>
              </>
            )}
            {selectedProvider === "uazapi" && (
              <div className="kds-integration-stack">
                {provider.webhookVerified === false && <Alert tone="warning">O endereço ou os eventos do webhook precisam de revisão no painel da Uazapi.</Alert>}
                {provider.webhookVerified === true && <Text>Endereço e eventos do webhook verificados.</Text>}
                {provider.recoveryStatus === "offline" && <Alert tone="warning">Envios pausados até confirmar a reconexão.</Alert>}
                {provider.recoveryStatus === "recovering" && <Text>Importando o histórico disponível. Os envios aguardam a conclusão desta etapa.</Text>}
                {provider.outageStartedAt && <Text>Início da janela de recuperação em {formatDiagnosticDate(provider.outageStartedAt)}.</Text>}
                {provider.recoveredConnectionAt && <Text>Fim da janela em {formatDiagnosticDate(provider.recoveredConnectionAt)}.</Text>}
                {provider.lastRecoveryAt && <Text>Última importação em {formatDiagnosticDate(provider.lastRecoveryAt)}. O WhatsApp pode disponibilizar apenas parte das mensagens.</Text>}
                {pairing?.qr && <Image className="max-w-full w-48" src={pairing.qr} alt="QR Code para conectar o WhatsApp" />}
                {pairing?.pairCode && <Text>Código de pareamento {pairing.pairCode}</Text>}
                <div className="kds-integration-actions">
                  {provider.connected !== true && (
                    <>
                      <Button variant="secondary" onClick={() => void handleUazapiAction("connectUazapi")} disabled={!provider.configured || providerBusy}>Reconectar ou gerar QR Code</Button>
                      <Button variant="secondary" onClick={() => void handleUazapiAction("connectUazapi", true)} disabled={!provider.configured || providerBusy}>Gerar código de pareamento</Button>
                    </>
                  )}
                  {provider.connected === true && <Button variant="secondary" onClick={() => setDisconnectConfirmation(true)} disabled={providerBusy}>Desconectar</Button>}
                  {activeProvider === "uazapi" && <Button variant="secondary" onClick={() => void handleUazapiAction("recoverHistory")} disabled={provider.connected !== true || provider.recoveryStatus === "recovering" || providerBusy}>Importar últimas 24 horas</Button>}
                </div>
                {disconnectConfirmation && (
                  <Alert tone="warning">
                    <div className="kds-integration-stack">
                      <Text>Desconectar remove o vínculo com o aparelho. Será preciso parear o WhatsApp novamente para voltar a enviar.</Text>
                      <div className="kds-integration-actions">
                        <Button variant="secondary" onClick={() => setDisconnectConfirmation(false)}>Cancelar</Button>
                        <Button onClick={() => void handleUazapiAction("disconnectUazapi")} disabled={providerBusy}>Confirmar desconexão</Button>
                      </div>
                    </div>
                  </Alert>
                )}
              </div>
            )}
            {switching && (
              <Alert tone="warning" title="Troca do provedor ativo">
                <div className="kds-integration-stack">
                  <Text>A troca exige o mesmo número do canal principal e aguarda os envios em andamento. As filas continuam no CRM e usam o provedor ativo na hora do envio.</Text>
                  <Switch checked={transferPending} disabled={providerBusy} onChange={(event) => setTransferPending(event.target.checked)}
                    label="Se houver envios anteriores sem confirmação, permitir a troca e mantê-los retidos para revisão." />
                </div>
              </Alert>
            )}
          </DrawerBody>
          <DrawerFooter>
            <Button variant="secondary" onClick={handleVerifyProvider} loading={refreshingHealth} disabled={providerBusy}>Testar conexão</Button>
            {switching && <Button onClick={handleSwitchProvider} loading={changingProvider} disabled={providerBusy || !provider.configured}>Ativar {providerNames[selectedProvider]}</Button>}
          </DrawerFooter>
        </Drawer>
      )}
    </PanelAdaptiveLoadingFrame>
  );
}
