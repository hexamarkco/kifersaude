import { ArrowUpRight, Brain, GitBranch, LayoutGrid, MessageCircle, Radio, ScanLine } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";

import { useAuth } from "../../contexts/AuthContext";
import { useConfig } from "../../contexts/ConfigContext";
import {
  Alert, Breadcrumb, BreadcrumbItem, BreadcrumbSeparator, Button, Card, CardIcon,
  PageHeader, SectionHeader, TabPanel, Tabs,
} from "../../design-system";
import AiConfigScreen from "./ai/AiConfigScreen";
import AutoContactFlowSettingsScreen from "./automation/AutoContactFlowSettingsScreen";
import IntegrationsScreen from "./integrations/IntegrationsScreen";

const sections = [
  { id: "overview", label: "Visão geral", icon: LayoutGrid, description: "Acompanhe as rotinas da equipe e a situação dos canais conectados." },
  { id: "automation", label: "Automações", icon: GitBranch, description: "Acompanhe fluxos, modelos de mensagem e regras de operação." },
  { id: "ai", label: "Inteligência artificial", icon: Brain, description: "Gerencie recursos, instruções, modelos e execuções da IA." },
  { id: "whatsapp", label: "WhatsApp", icon: MessageCircle, description: "Acompanhe a conexão, a API e o recebimento de mensagens." },
  { id: "meta", label: "Meta Ads", icon: Radio, description: "Acompanhe a importação de leads e o envio de eventos comerciais." },
  { id: "tracking", label: "Rastreamento", icon: ScanLine, description: "Gerencie os identificadores que medem conversões da landing page." },
] as const;

type HubSection = (typeof sections)[number]["id"];

export default function AutomationHubScreen() {
  const { role } = useAuth();
  const { getRoleModulePermission } = useConfig();
  const [params, setParams] = useSearchParams();
  const canViewFlows = getRoleModulePermission(role, "config-automation").can_view;
  const canViewAi = getRoleModulePermission(role, "config-ai").can_view;
  const canViewIntegrations = getRoleModulePermission(role, "config-integrations").can_view;
  const visibleSections = sections.filter(({ id }) => {
    if (id === "overview") return canViewFlows || canViewAi || canViewIntegrations;
    if (id === "automation") return canViewFlows;
    if (id === "ai") return canViewAi || canViewIntegrations;
    return canViewIntegrations;
  });

  const tab = params.get("tab");
  const legacySection = tab === "integrations" ? params.get("section") : null;
  const requested = tab === "integrations"
    ? legacySection ?? "overview"
    : tab ?? (params.has("flowId") || params.has("workspace") ? "automation" : "overview");
  const current = visibleSections.find(({ id }) => id === requested) ?? visibleSections[0];
  const editingFlow = current?.id === "automation" && params.has("flowId");

  function openSection(next: HubSection, provider = false) {
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      for (const key of ["section", "workspace", "flowId", "flowView", "feature"]) updated.delete(key);
      updated.set("tab", next);
      if (provider) updated.set("section", "provider");
      return updated;
    });
  }

  if (!current) {
    return <Alert tone="danger" title="Acesso negado">Você não tem permissão para acessar esta página.</Alert>;
  }

  const isProvider = current.id === "ai" && canViewIntegrations &&
    (!canViewAi || legacySection === "ai" || params.get("section") === "provider");

  return (
    <div className="kds-config-screen panel-page-shell kds-automation-area w-full">
      {!editingFlow && (
        <PageHeader
          title={current.id === "overview" ? "Automações e IA" : current.label}
          description={current.description}
          descriptionPlacement="visible"
          breadcrumbs={current.id !== "overview" && (
            <Breadcrumb className="kds-automation-breadcrumb">
              <BreadcrumbItem><Link className="kds-breadcrumb-link" to="/painel/automacoes">Automações e IA</Link></BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem isCurrent>{current.label}</BreadcrumbItem>
            </Breadcrumb>
          )}
          actions={current.id === "whatsapp" && canViewFlows
            ? <Button variant="secondary" onClick={() => openSection("automation")}><GitBranch aria-hidden="true" />Ver fluxos</Button>
            : current.id === "ai" && canViewAi && canViewIntegrations
              ? <Button variant="secondary" onClick={() => openSection("ai", !isProvider)}><Brain aria-hidden="true" />{isProvider ? "Ver funcionalidades" : "Configurar provedor"}</Button>
              : current.id === "overview" && canViewFlows
                ? <Button onClick={() => openSection("automation")}><GitBranch aria-hidden="true" />Ver automações</Button>
                : undefined}
        >
          <Tabs
            items={visibleSections.map(({ id, label }) => ({ id, label }))}
            value={current.id}
            onChange={(next) => openSection(next)}
            variant="underline"
            ariaLabel="Seções de Automações e IA"
            panelId="automation-hub-view"
            showScrollHint
            listClassName="kds-automation-hub-tabs"
            triggerClassName="shrink-0 whitespace-nowrap"
          />
        </PageHeader>
      )}
      <TabPanel id="automation-hub-view" value={current.id} hasTabs={!editingFlow} className="kds-view-panel">
      {current.id === "overview" && (canViewFlows || canViewAi) && (
        <div className="kds-automation-summary-grid">
          {visibleSections.filter(({ id }) => id === "automation" || (id === "ai" && canViewAi)).map(({ id, label, icon: Icon, description }) => (
            <Card key={id}>
              <SectionHeader
                title={label}
                description={description}
                descriptionPlacement="visible"
                action={<CardIcon><Icon aria-hidden="true" /></CardIcon>}
              />
              <Button className="mt-4" variant="secondary" onClick={() => openSection(id)}>Abrir {id === "ai" ? "recursos de IA" : "automações"} <ArrowUpRight aria-hidden="true" /></Button>
            </Card>
          ))}
        </div>
      )}
      {current.id === "automation" && <AutoContactFlowSettingsScreen />}
      {current.id === "ai" && canViewAi && !isProvider && <AiConfigScreen showExecutions={role === "admin"} />}
      {isProvider && <IntegrationsScreen section="ai" />}
      {canViewIntegrations && (current.id === "overview" || current.id === "whatsapp" || current.id === "meta" || current.id === "tracking") && (
        <IntegrationsScreen section={current.id} onOpen={openSection} />
      )}
      </TabPanel>
    </div>
  );
}
