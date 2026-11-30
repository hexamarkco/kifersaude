import { Text, Heading, Image, TextLink } from '../../../../design-system';
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Copy,
  Info,
  RefreshCcw,
  Save,
} from "lucide-react";

import { configService } from "../../data/configService";
import {
  AUTO_CONTACT_INTEGRATION_SLUG,
  normalizeAutoContactSettings,
  type AutoContactSettings,
} from "../../../../lib/autoContactService";
import type { IntegrationSetting } from "../../domain/types";
import { WhatsAppApiSkeleton, PanelAdaptiveLoadingFrame } from '../../../../design-system';
import { toast } from "../../../../lib/toast";
import { formatConnectionStatusLabel, WhatsAppProviderOperationsPanel } from '../../../communication/whatsapp';
import {
  Alert,
  Badge,
  DisclosureTrigger,
  SectionHeader,
  Button,
  Card,
  IconButton,
  Input,
  Switch,
  Select,
} from "../../../../design-system";
import {
  loadWhatsAppChannelState,
  type ChannelAdminState,
  type WhatsAppProvider,
  type WhatsAppAdminAction,
  type WhatsAppAdminOptions,
} from "../data/integrationsApi";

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
  const selectedProvider = selection ?? transport?.activeProvider;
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

    const { data, error } = await configService.updateIntegrationSetting(
      autoContactIntegration.id,
      {
        settings: newSettings,
      },
    );

    if (error) {
      setStatusMessage({
        type: "error",
        text: "Erro ao salvar a configuração. Tente novamente.",
      });
    } else {
      const updatedIntegration = data ?? autoContactIntegration;
      const normalized = normalizeAutoContactSettings(
        updatedIntegration.settings,
      );

      setAutoContactIntegration(updatedIntegration);
      setAutoContactSettings(normalized);
      setEnabled(normalized.enabled);
      await loadChannelState("getConfig");

      setStatusMessage({
        type: "success",
        text: "Configuração salva com sucesso.",
      });
    }

    setSaving(false);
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

  return (
    <PanelAdaptiveLoadingFrame
      placeholder={<WhatsAppApiSkeleton />}
      loading={loading}
      label="Carregando conexão do WhatsApp"
      hasContent={autoContactIntegration !== null}

      overlayLabel="Atualizando conexão do WhatsApp..."
      stageClassName="min-h-[340px]"
    >
      <div className="space-y-6">
        <Card>
          <SectionHeader title="Conexão do canal" description={channelPhone || "Confira a conexão antes de ativar as mensagens automáticas."} descriptionPlacement="visible"
            action={<Button variant="secondary" onClick={handleRefreshHealth} loading={refreshingHealth}><RefreshCcw aria-hidden="true" />Atualizar conexão</Button>} />
          <div className="mt-4 flex flex-wrap gap-2">
            <Badge tone={channelStatus.toUpperCase() === "AUTH" ? "success" : "warning"}>{formatConnectionStatusLabel(channelStatus)}</Badge>
            <Badge tone={tokenConfigured ? "success" : "warning"}>{tokenConfigured ? "Acesso configurado" : "Acesso pendente"}</Badge>
          </div>
          <Text tone="muted" className="mt-3">
            {webhookDiagnostics.status === "receiving_messages" ? "As mensagens estão chegando ao sistema."
              : webhookDiagnostics.status === "error" ? "Houve uma falha no recebimento. Confira o diagnóstico abaixo."
                : "Ainda não há recebimento de mensagens confirmado."}
          </Text>
        </Card>
        <Card>
          <div className="space-y-3">
            <Heading level={3}>Provedor de WhatsApp</Heading>
            <Text className="text-sm text-[var(--text-secondary)]">
              {transport ? `Ativo no canal principal · ${providerNames[transport.activeProvider] ?? "Provedor não reconhecido"}` : "Provedor ativo ainda não confirmado."}
            </Text>
            {(transport?.uncertainAttempts ?? 0) > 0 && (
              <Alert tone="warning">Há {transport?.uncertainAttempts} envio(s) sem confirmação. Confira as conversas com o suporte antes de tentar de novo.</Alert>
            )}
            <Select
              aria-label="Provedor de WhatsApp"
              value={selectedProvider ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "whapi" || value === "zapi" || value === "uazapi") setSelection(value);
                setPairing(undefined);
                setDisconnectConfirmation(false);
                setTransferPending(false);
              }}
              disabled={!transport || refreshingHealth || changingProvider || managingConnection}
              options={[
                { value: "whapi", label: providerNames.whapi },
                { value: "zapi", label: providerNames.zapi },
                ...(transport?.providers.uazapi ? [{ value: "uazapi", label: providerNames.uazapi }] : []),
              ]}
            />
            {provider && (
              <div className="space-y-1 text-sm">
                <Text>{provider.configured ? "Credenciais cadastradas no servidor." : "Peça ao suporte para cadastrar as credenciais no servidor."}</Text>
                <Text>
                  {provider.connected === true ? "Conexão confirmada" : provider.connected === false ? "Conexão indisponível" : "Conexão ainda não verificada"}
                  {provider.phone ? ` · ${provider.phone}` : ""}
                </Text>
                {provider.checkedAt && <Text>Última verificação em {formatDiagnosticDate(provider.checkedAt)}.</Text>}
                {provider.capabilities?.remoteHistory === false && <Text>O histórico já recebido continua no CRM. Este provedor não oferece importação de mensagens anteriores.</Text>}
                {provider.capabilities?.remoteHistory && !provider.capabilities.recoveryAfterReconnect && <Text>Use a sincronização manual após uma queda de conexão.</Text>}
                {provider.capabilities?.forward === false && <Text>Encaminhar pelo WhatsApp está indisponível com este provedor.</Text>}
                {provider.capabilities?.star === false && <Text>Marcar mensagens com estrela está indisponível com este provedor.</Text>}
                {provider.error && <Alert tone="warning">{provider.error}</Alert>}
                {selectedProvider !== "whapi" && (
                  <>
                    <Text>
                      {provider.lastWebhookAt
                        ? `Última atualização recebida em ${formatDiagnosticDate(provider.lastWebhookAt)}.`
                        : "O recebimento ainda não foi confirmado. Configure os webhooks no painel do provedor."}
                    </Text>
                    {provider.lastInboundAt && <Text>Última mensagem recebida em {formatDiagnosticDate(provider.lastInboundAt)}.</Text>}
                    <details>
                      <summary className="cursor-pointer">Configuração avançada para o suporte</summary>
                      <Text className="mt-2">
                        Use o endereço abaixo para os eventos de recebimento, envio, status e conexão. Acrescente o parâmetro <code>secret</code> com a chave cadastrada no servidor.
                      </Text>
                      <Input readOnly value={provider.webhookUrl ?? ""} aria-label="Endereço base do webhook do provedor" />
                      {!provider.webhookConfigured && <Text>Chave de recebimento ausente no servidor.</Text>}
                    </details>
                  </>
                )}
              </div>
            )}
            {selectedProvider === "uazapi" && provider && (
              <div className="space-y-2">
                {provider.webhookVerified === false && <Alert tone="warning">O endereço ou os eventos do webhook precisam de revisão no painel da Uazapi.</Alert>}
                {provider.webhookVerified === true && <Text>Endereço e eventos do webhook verificados.</Text>}
                {provider.recoveryStatus === "offline" && <Alert tone="warning">Envios pausados até confirmar a reconexão.</Alert>}
                {provider.recoveryStatus === "recovering" && <Text>Importando o histórico disponível. Os envios aguardam a conclusão desta etapa.</Text>}
                {provider.outageStartedAt && <Text>Início da janela de recuperação em {formatDiagnosticDate(provider.outageStartedAt)}.</Text>}
                {provider.recoveredConnectionAt && <Text>Fim da janela em {formatDiagnosticDate(provider.recoveredConnectionAt)}.</Text>}
                {provider.lastRecoveryAt && <Text>Última importação em {formatDiagnosticDate(provider.lastRecoveryAt)}. O WhatsApp pode disponibilizar apenas parte das mensagens.</Text>}
                {pairing?.qr && <Image className="max-w-full w-48" src={pairing.qr} alt="QR Code para conectar o WhatsApp" />}
                {pairing?.pairCode && <Text>Código de pareamento {pairing.pairCode}</Text>}
                <div className="flex flex-wrap gap-2">
                  {provider.connected !== true && (
                    <>
                      <Button variant="secondary" onClick={() => handleUazapiAction("connectUazapi")} disabled={!provider.configured || managingConnection || changingProvider || refreshingHealth}>Reconectar ou gerar QR Code</Button>
                      <Button variant="secondary" onClick={() => handleUazapiAction("connectUazapi", true)} disabled={!provider.configured || managingConnection || changingProvider || refreshingHealth}>Gerar código de pareamento</Button>
                    </>
                  )}
                  {provider.connected === true && <Button variant="secondary" onClick={() => setDisconnectConfirmation(true)} disabled={managingConnection || changingProvider || refreshingHealth}>Desconectar</Button>}
                  {transport?.activeProvider === "uazapi" && <Button variant="secondary" onClick={() => handleUazapiAction("recoverHistory")} disabled={provider.connected !== true || provider.recoveryStatus === "recovering" || managingConnection || changingProvider || refreshingHealth}>Importar últimas 24 horas</Button>}
                </div>
                {disconnectConfirmation && (
                  <div className="space-y-2">
                    <Text>Desconectar remove o vínculo com o aparelho. Será preciso parear o WhatsApp novamente para voltar a enviar.</Text>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setDisconnectConfirmation(false)}>Cancelar</Button>
                      <Button onClick={() => handleUazapiAction("disconnectUazapi")}>Confirmar desconexão</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={handleVerifyProvider} loading={refreshingHealth} disabled={!selectedProvider || changingProvider || managingConnection}>
                Testar conexão
              </Button>
              {transport && selectedProvider && selectedProvider !== transport.activeProvider && (
                <Button onClick={handleSwitchProvider} loading={changingProvider} disabled={refreshingHealth || managingConnection || !provider?.configured}>
                  Ativar {providerNames[selectedProvider]}
                </Button>
              )}
            </div>
            {transport && selectedProvider !== transport.activeProvider && (
              <div className="space-y-2">
                <Text className="text-sm text-[var(--text-muted)]">
                  A troca exige o mesmo número do canal principal e aguarda os envios em andamento. As filas ficam no CRM e usam o provedor ativo quando chegar a hora de enviar.
                </Text>
                <Switch
                  checked={transferPending}
                  disabled={changingProvider}
                  onChange={(event) => setTransferPending(event.target.checked)}
                  label="Se houver envios anteriores sem confirmação, permitir a troca e mantê-los retidos para revisão."
                />
              </div>
            )}
          </div>
        </Card>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="text-sm font-medium text-[var(--text-primary)]">
                  Ativar canal para automações
                </div>
                <Text className="text-xs text-[var(--text-muted)]">
                  Quando desligado, nenhum lead entra nos fluxos mesmo com a
                  automação marcada como ativa.
                </Text>
              </div>
              <Switch
                checked={enabled}
                onChange={(event) => setEnabled(event.target.checked)}
                aria-label="Ativar canal para automações"
              />
            </div>
            <Text className="mt-3 text-xs text-[var(--text-muted)]">
              O disparo automático dos fluxos continua sendo controlado em
              Automações e IA &gt; Automações.
            </Text>
          </Card>
          <Alert
            className="h-full"
            tone={tokenConfigured ? "success" : "warning"}
          >
            <div className="space-y-1 text-sm">
              <Text className="font-semibold">Acesso ao serviço de WhatsApp</Text>
              <Text>
                {tokenConfigured
                  ? "A chave de acesso está configurada e protegida no sistema."
                  : "Peça ao responsável pelo sistema para configurar a chave de acesso e concluir a conexão."}
              </Text>
            </div>
          </Alert>
          {(transport?.activeProvider === "whapi" || !transport) && <details className="kds-automation-global-settings lg:col-span-2">
            <DisclosureTrigger>API e diagnóstico de recebimento</DisclosureTrigger>
            <details className="group">
              <summary className="cursor-pointer text-sm font-medium text-[var(--text-secondary)]">
                Ajuda para configurar a conexão (responsável técnico)
              </summary>
              <Alert tone="info" className="mt-3">
                <div className="flex items-start gap-3">
                  <Info className="mt-0.5 h-5 w-5 shrink-0" />
                  <div className="space-y-2 text-sm">
                    <Text className="font-semibold">
                      Como obter seu token da Whapi Cloud:
                    </Text>
                    <ol className="list-decimal list-inside space-y-1 ml-2">
                      <li>
                        Acesse{" "}
                        <TextLink
                          href="https://whapi.cloud"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline"
                        >
                          whapi.cloud
                        </TextLink>{" "}
                        e crie uma conta
                      </li>
                      <li>Após o login, vá para o painel de controle</li>
                      <li>Configure um canal conectando seu WhatsApp</li>
                      <li>Copie o token de autenticação do seu canal</li>
                      <li>Adicione-o como <code>WHAPI_TOKEN</code> nos Edge Secrets do Supabase</li>
                    </ol>
                  </div>
                </div>
              </Alert>
            </details>
            <Card>
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="space-y-1">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    Configuração de recebimento (webhook)
                  </div>
                  <Text className="text-xs text-[var(--text-muted)]">
                    {webhookAuthentication === "header"
                      ? `Configure este endpoint na Whapi em Body mode com os eventos messages, statuses e channel, usando o header ${webhookHeaderName || "X-Kifer-Webhook-Secret"}.`
                      : "Use este endereço na WHAPI Cloud no modo Body com os eventos de mensagens, status e canal. O suporte deve acrescentar a chave pelo parâmetro secret ou pelo cabeçalho X-Kifer-Webhook-Secret."}
                  </Text>
                  <Text className="text-xs text-[var(--text-muted)]">
                    Status atual: <span className="font-semibold text-[var(--text-secondary)]">{formatConnectionStatusLabel(channelStatus)}</span>
                    {channelPhone ? ` · ${channelPhone}` : ""}
                  </Text>
                </div>
                <IconButton
                  variant="secondary"
                  size="md"
                  onClick={handleRefreshHealth}
                  loading={refreshingHealth}
                  aria-label="Atualizar conexão do WhatsApp"
                  title="Atualizar conexão do WhatsApp"
                >
                  {!refreshingHealth && <RefreshCcw className="kds-control-icon" aria-hidden="true" />}
                </IconButton>
              </div>

              <div className="mt-3">
                <Input
                  readOnly
                  value={webhookUrl}
                  size="md"
                  className="font-mono"
                  action={(
                    <IconButton
                      variant="icon"
                      size="sm"
                      aria-label="Copiar endereço da conexão"
                      title="Copiar endereço da conexão"
                      onClick={handleCopyWebhook}
                      disabled={!webhookUrl}
                    >
                      <Copy className="kds-control-icon" aria-hidden="true" />
                    </IconButton>
                  )}
                />
              </div>
              {webhookAuthentication === "header" ? (
                <Text className="mt-2 text-xs text-[var(--text-muted)]">
                  O valor do header fica somente nos Edge Secrets e nao e exibido no painel.
                </Text>
              ) : (
                <Text className="mt-2 text-xs text-[var(--text-muted)]">
                  Se ao salvar essa URL na Whapi ela oferecer um campo de header customizado, prefira configurar {webhookHeaderName || "X-Kifer-Webhook-Secret"} lá e remover o `secret` da URL — mas se não houver esse campo (comum no plano/tela padrão), pode colar a URL como está.
                </Text>
              )}
              <div className="mt-3">
                {webhookDiagnostics.status === "message_event_missing" ? (
                  <Alert tone="warning">
                    <div className="space-y-1 text-xs">
                      <Text className="font-semibold">O webhook responde, mas nenhuma mensagem chegou</Text>
                      <Text>
                        Na Whapi, edite este webhook e habilite o evento <strong>messages</strong>,
                        ação <strong>post</strong>, método <strong>POST</strong> e modo <strong>Body</strong>.
                        O evento de canal sozinho atualiza QR/AUTH, mas não entrega mensagens ao Inbox.
                      </Text>
                      {webhookDiagnostics.lastWebhookAt ? (
                        <Text>Último evento geral: {formatDiagnosticDate(webhookDiagnostics.lastWebhookAt)}.</Text>
                      ) : null}
                    </div>
                  </Alert>
                ) : webhookDiagnostics.status === "error" ? (
                  <Alert tone="danger">
                    <div className="space-y-1 text-xs">
                      <Text className="font-semibold">O último webhook falhou</Text>
                      <Text>{webhookDiagnostics.lastError || "Consulte os logs da Edge Function."}</Text>
                    </div>
                  </Alert>
                ) : webhookDiagnostics.status === "receiving_messages" ? (
                  <Alert tone="success">
                    <div className="space-y-1 text-xs">
                      <Text className="font-semibold">Eventos de mensagem estão chegando</Text>
                      {webhookDiagnostics.lastMessageWebhookAt ? (
                        <Text>Último evento persistido: {formatDiagnosticDate(webhookDiagnostics.lastMessageWebhookAt)}.</Text>
                      ) : null}
                    </div>
                  </Alert>
                ) : (
                  <Alert tone="info">
                    <Text className="text-xs">
                      Aguardando a primeira mensagem real. O botão de check da Whapi não testa o evento messages.post.
                    </Text>
                  </Alert>
                )}
              </div>
            </Card>

          </details>}
        </div>

        <div className="flex items-center justify-end border-t border-[var(--border-subtle)] pt-4">
          <Button onClick={handleSave} loading={saving}>
            {!saving && <Save className="kds-control-icon" />}
            <span>{saving ? "Salvando..." : "Salvar configuração"}</span>
          </Button>
        </div>
        {transport?.activeProvider === 'zapi' && <WhatsAppProviderOperationsPanel key={transport.revision} revision={transport.revision} />}
      </div>
    </PanelAdaptiveLoadingFrame>
  );
}
