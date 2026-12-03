import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { gsap } from "gsap";
import { useSearchParams } from "react-router-dom";
import type { Contract } from "../contracts";
import type { Lead } from "../leads";
import { deduplicateBirthdayPeople } from "../reminders";
import { hasConfigAreaAccess } from "../config";
import { TeamProduction } from "../production";
import {
  getDateKey,
  parseDateWithoutTimezoneAsDate,
  SAO_PAULO_TIMEZONE,
} from "../../lib/dateUtils";
import { useAuth } from "../../contexts/AuthContext";
import ContractDetails from "../../components/ContractDetails";
import LeadDetails from "../../components/LeadDetails";
import LeadForm from "../../components/LeadForm";
import { toast } from "../../lib/toast";
import { getLeadStatusDistribution, getOperadoraDistribution } from "../../lib/analytics";
import {
  normalizeContractTypeLabel,
  normalizeOperadoraLabel,
} from "../../lib/textNormalization";
import { useConfig } from "../../contexts/ConfigContext";
import { mapLeadRelations } from "../../lib/leadRelations";
import { usePanelMotion } from "../../hooks/usePanelMotion";
import { DashboardPageSkeleton, PanelAdaptiveLoadingFrame } from '../../design-system';
import { Alert, Button, DisclosureTrigger, TabPanel, Tabs, type TabItem } from "../../design-system";
import { DashboardAlerts } from "./components/DashboardAlerts";
import { DashboardDistributionSection } from "./components/DashboardDistributionSection";
import { DashboardHeader } from "./components/DashboardHeader";
import { DashboardEventsCalendar } from "./components/DashboardEventsCalendar";
import { DashboardTrendSection } from "./components/DashboardTrendSection";
import { DashboardActivityCard, DashboardToday } from "./components/DashboardToday";
import { DashboardOperationsOverview } from "./components/DashboardOperationsSections";
import {
  DashboardCommercialSections,
  DashboardResultOverview,
} from "./components/DashboardCommercialSections";
import {
  DASHBOARD_CHART_PALETTE,
  mapOperadoraChartData,
} from "./shared/dashboardConstants";
import {
  aggregateDashboardMonthlyTotals,
  formatDashboardDateInput,
  parseDashboardDateString,
  parseDashboardDateValue,
  validateDashboardDate,
} from "./shared/dashboardUtils";
import type {
  DashboardProps,
  DashboardInteraction,
  DashboardReminder,
  DashboardStatusHistory,
  AdjustmentItem,
  AgeBand,
  BirthdayEvent,
  CalendarEvent,
  Dependent,
  Holder,
  ReminderRequest,
  DashboardPeriodFilter,
} from "./shared/dashboardTypes";
import { buildDashboardCommercialAnalysis } from "./domain/dashboardCommercial";
import {
  insertDashboardReminders,
  listDashboardReminderContractIds,
  loadDashboardCalendarSnapshot,
  loadDashboardDecisionSnapshot,
  loadDashboardSnapshot,
  subscribeToDashboardContracts,
  subscribeToDashboardLeads,
} from "./data/dashboardRepository";

const dashboardHeadings = {
  today: undefined,
  sales: { title: 'Resultados comerciais', description: 'Entenda como as oportunidades se transformam em contratos.' },
  production: { title: 'Produção da equipe', description: 'Uma visão clara do trabalho e das vendas de cada pessoa.' },
  operations: { title: 'Saúde da operação', description: 'Acompanhe as filas, o atendimento e as automações.' },
};

export default function DashboardScreen({
  onNavigateToTab,
  onCreateReminder,
}: DashboardProps) {
  const { isObserver, role, userProfile } = useAuth();
  const {
    leadStatuses,
    leadOrigins,
    options,
    getRoleModulePermission,
    loading: configLoading,
  } = useConfig();
  const [searchParams, setSearchParams] = useSearchParams();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [holders, setHolders] = useState<Holder[]>([]);
  const [dependents, setDependents] = useState<Dependent[]>([]);
  const [reminders, setReminders] = useState<DashboardReminder[]>([]);
  const [interactions, setInteractions] = useState<DashboardInteraction[]>([]);
  const [statusHistory, setStatusHistory] = useState<DashboardStatusHistory[]>([]);
  const [hiddenLeadIdsForObserver, setHiddenLeadIdsForObserver] = useState<
    Set<string>
  >(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [decisionSnapshotError, setDecisionSnapshotError] = useState<
    string | null
  >(null);
  const [calendarSnapshotError, setCalendarSnapshotError] = useState<
    string | null
  >(null);
  const [calendarSnapshotLoading, setCalendarSnapshotLoading] = useState(false);
  const [adjustmentReminderSyncError, setAdjustmentReminderSyncError] =
    useState(false);
  const [adjustmentReminderSyncLoading, setAdjustmentReminderSyncLoading] =
    useState(false);
  const [adjustmentReminderSyncRetryToken, setAdjustmentReminderSyncRetryToken] =
    useState(0);
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [selectedMetric, setSelectedMetric] = useState<
    "leads" | "contratos" | "comissoes"
  >("leads");
  const [chartRangeInMonths, setChartRangeInMonths] = useState<6 | 12>(6);
  const [dashboardView, setDashboardView] = useState<'today' | 'sales' | 'production' | 'operations'>('today');
  const showSupportingAnalysis = dashboardView === 'operations';
  const dashboardViews: TabItem<typeof dashboardView>[] = [
    { id: 'today', label: 'Hoje' },
    { id: 'sales', label: 'Comercial' },
    { id: 'production', label: 'Produção' },
    { id: 'operations', label: 'Operação' },
  ];
  const dashboardRootRef = useRef<HTMLDivElement | null>(null);
  const hasAnimatedSectionsRef = useRef(false);
  const isInitialLoadRef = useRef(true);
  const dataRequestIdRef = useRef(0);
  const calendarSnapshotRequestIdRef = useRef(0);
  const calendarSnapshotLoadedKeyRef = useRef<string | null>(null);
  const lastAdjustmentReminderSync = useRef<string | null>(null);
  const {
    motionEnabled,
    sectionDuration,
    sectionStagger,
    revealDistance,
    ease,
  } = usePanelMotion();
  const [periodFilter, setPeriodFilter] = useState<DashboardPeriodFilter>(() => {
    const urlValue = searchParams.get("periodFilter");
    const validValues: DashboardPeriodFilter[] = ["hoje", "7d", "30d", "mes-atual", "mes-anterior", "todo-periodo", "personalizado"];

    if (urlValue && validValues.some((value) => value === urlValue)) {
      return urlValue as DashboardPeriodFilter;
    }

    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("dashboardPeriodFilter");
      if (stored && validValues.some((value) => value === stored)) {
        return stored as DashboardPeriodFilter;
      }
    }

    return "mes-atual";
  });
  const [customStartDate, setCustomStartDate] = useState(() => {
    const urlValue = searchParams.get("customStartDate");

    if (urlValue && validateDashboardDate(urlValue)) {
      return urlValue;
    }

    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("dashboardCustomStartDate");
      if (stored && validateDashboardDate(stored)) {
        return stored;
      }
    }

    return "";
  });
  const [customEndDate, setCustomEndDate] = useState(() => {
    const urlValue = searchParams.get("customEndDate");

    if (urlValue && validateDashboardDate(urlValue)) {
      return urlValue;
    }

    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("dashboardCustomEndDate");
      if (stored && validateDashboardDate(stored)) {
        return stored;
      }
    }

    return "";
  });
  const [calendarView, setCalendarView] = useState<"day" | "week" | "month">(
    "month",
  );
  const [calendarMonth, setCalendarMonth] = useState(() => new Date());
  const [selectedCalendarDate, setSelectedCalendarDate] = useState<Date | null>(
    () => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      return today;
    },
  );
  const [selectedContract, setSelectedContract] = useState<Contract | null>(
    null,
  );
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [showLeadForm, setShowLeadForm] = useState(false);
  const [dashboardOriginFilter, setDashboardOriginFilter] = useState(
    () => searchParams.get("dashboardOrigin") || "",
  );
  const [dashboardOwnerFilter, setDashboardOwnerFilter] = useState(
    () => searchParams.get("dashboardOwner") || "",
  );
  const [dashboardOperatorFilter, setDashboardOperatorFilter] = useState(
    () => searchParams.get("dashboardOperator") || "",
  );
  const [dashboardContractTypeFilter, setDashboardContractTypeFilter] = useState(
    () => searchParams.get("dashboardContractType") || "",
  );
  const [dashboardStatusFilter, setDashboardStatusFilter] = useState(
    () => searchParams.get("dashboardStatus") || "",
  );
  const deferredPeriodFilter = useDeferredValue(periodFilter);
  const deferredCustomStartDate = useDeferredValue(customStartDate);
  const deferredCustomEndDate = useDeferredValue(customEndDate);
  const deferredDashboardOriginFilter = useDeferredValue(dashboardOriginFilter);
  const deferredDashboardOwnerFilter = useDeferredValue(dashboardOwnerFilter);
  const deferredDashboardOperatorFilter = useDeferredValue(dashboardOperatorFilter);
  const deferredDashboardContractTypeFilter = useDeferredValue(dashboardContractTypeFilter);
  const deferredDashboardStatusFilter = useDeferredValue(dashboardStatusFilter);
  const resolvePeriodFilter = useCallback(() => {
    const urlValue = searchParams.get("periodFilter");
    const validValues: DashboardPeriodFilter[] = ["hoje", "7d", "30d", "mes-atual", "mes-anterior", "todo-periodo", "personalizado"];

    if (urlValue && validValues.some((value) => value === urlValue)) {
      return urlValue as DashboardPeriodFilter;
    }

    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("dashboardPeriodFilter");
      if (stored && validValues.some((value) => value === stored)) {
        return stored as DashboardPeriodFilter;
      }
    }

    return "mes-atual";
  }, [searchParams]);

  const resolveCustomDate = useCallback(
    (key: "customStartDate" | "customEndDate") => {
      const urlValue = searchParams.get(key);

      if (urlValue && validateDashboardDate(urlValue)) {
        return urlValue;
      }

      if (typeof window !== "undefined") {
        const stored = localStorage.getItem(
          `dashboard${key.charAt(0).toUpperCase() + key.slice(1)}`,
        );
        if (stored && validateDashboardDate(stored)) {
          return stored;
        }
      }

      return "";
    },
    [searchParams],
  );

  const persistFilters = useCallback(
    (
      nextPeriod: DashboardPeriodFilter = periodFilter,
      nextStart: string = customStartDate,
      nextEnd: string = customEndDate,
      nextOrigin: string = dashboardOriginFilter,
      nextOwner: string = dashboardOwnerFilter,
      nextOperator: string = dashboardOperatorFilter,
      nextContractType: string = dashboardContractTypeFilter,
      nextStatus: string = dashboardStatusFilter,
    ) => {
      if (typeof window !== "undefined") {
        localStorage.setItem("dashboardPeriodFilter", nextPeriod);
        localStorage.setItem("dashboardCustomStartDate", nextStart);
        localStorage.setItem("dashboardCustomEndDate", nextEnd);
      }

      const params = new URLSearchParams(searchParams);
      params.set("periodFilter", nextPeriod);
      if (nextPeriod === "personalizado") {
        if (nextStart) params.set("customStartDate", nextStart);
        else params.delete("customStartDate");
        if (nextEnd) params.set("customEndDate", nextEnd);
        else params.delete("customEndDate");
      } else {
        params.delete("customStartDate");
        params.delete("customEndDate");
      }

      if (nextOrigin) {
        params.set("dashboardOrigin", nextOrigin);
      } else {
        params.delete("dashboardOrigin");
      }

      if (nextOwner) {
        params.set("dashboardOwner", nextOwner);
      } else {
        params.delete("dashboardOwner");
      }

      if (nextOperator) {
        params.set("dashboardOperator", nextOperator);
      } else {
        params.delete("dashboardOperator");
      }

      if (nextContractType) {
        params.set("dashboardContractType", nextContractType);
      } else {
        params.delete("dashboardContractType");
      }

      if (nextStatus) {
        params.set("dashboardStatus", nextStatus);
      } else {
        params.delete("dashboardStatus");
      }

      if (params.toString() !== searchParams.toString()) {
        setSearchParams(params, { replace: true });
      }
    },
    [
      customEndDate,
      customStartDate,
      dashboardOriginFilter,
      dashboardOwnerFilter,
      dashboardOperatorFilter,
      dashboardContractTypeFilter,
      dashboardStatusFilter,
      periodFilter,
      searchParams,
      setSearchParams,
    ],
  );

  const restrictedOriginNamesForObservers = useMemo(
    () =>
      leadOrigins
        .filter((origin) => origin.visivel_para_observadores === false)
        .map((origin) => origin.nome),
    [leadOrigins],
  );

  const mapLeadWithRelations = useCallback(
    (lead: Lead | null | undefined) =>
      lead
        ? mapLeadRelations(lead, {
            origins: leadOrigins,
            statuses: leadStatuses,
            tipoContratacao: options.lead_tipo_contratacao || [],
            responsaveis: options.lead_responsavel || [],
          })
        : null,
    [
      leadOrigins,
      leadStatuses,
      options.lead_responsavel,
      options.lead_tipo_contratacao,
    ],
  );

  const selectedLeadWithRelations = useMemo(
    () => mapLeadWithRelations(selectedLead) ?? selectedLead,
    [mapLeadWithRelations, selectedLead],
  );

  const areSetsEqual = useCallback((a: Set<string>, b: Set<string>) => {
    if (a.size !== b.size) {
      return false;
    }

    for (const value of a) {
      if (!b.has(value)) {
        return false;
      }
    }

    return true;
  }, []);

  const isOriginVisibleToObserver = useCallback(
    (originName: string | null | undefined) => {
      if (!originName) {
        return true;
      }
      return !restrictedOriginNamesForObservers.includes(originName);
    },
    [restrictedOriginNamesForObservers],
  );

  const isContractVisibleToObserver = useCallback(
    (contract: Contract | null | undefined) => {
      if (!isObserver) {
        return true;
      }

      if (!contract) {
        return false;
      }

      if (!contract.lead_id) {
        return true;
      }

      return !hiddenLeadIdsForObserver.has(contract.lead_id);
    },
    [hiddenLeadIdsForObserver, isObserver],
  );

  const visibleLeadIdsForObserver = useMemo(() => {
    if (!isObserver) {
      return null;
    }

    return new Set(leads.map((lead) => lead.id));
  }, [isObserver, leads]);

  const contractsVisibleToUser = useMemo(() => {
    if (!isObserver) {
      return contracts;
    }

    const visibleLeadIds = visibleLeadIdsForObserver;

    if (!visibleLeadIds) {
      return contracts;
    }

    return contracts.filter((contract) => {
      const leadId = contract.lead_id;

      if (!leadId) {
        return true;
      }

      if (hiddenLeadIdsForObserver.has(leadId)) {
        return false;
      }

      return visibleLeadIds.has(leadId);
    });
  }, [
    contracts,
    hiddenLeadIdsForObserver,
    isObserver,
    visibleLeadIdsForObserver,
  ]);

  const activeContractsForReminders = useMemo(
    () =>
      contractsVisibleToUser.filter((contract) => contract.status === "Ativo"),
    [contractsVisibleToUser],
  );

  const leadsById = useMemo(
    () => new Map(leads.map((lead) => [lead.id, lead])),
    [leads],
  );

  const visibleContractIds = useMemo(
    () => new Set(contractsVisibleToUser.map((contract) => contract.id)),
    [contractsVisibleToUser],
  );

  const holdersVisibleToUser = useMemo(() => {
    if (!isObserver) {
      return holders;
    }

    return holders.filter((holder) =>
      visibleContractIds.has(holder.contract_id),
    );
  }, [holders, isObserver, visibleContractIds]);

  const dependentsVisibleToUser = useMemo(() => {
    if (!isObserver) {
      return dependents;
    }

    return dependents.filter((dependent) =>
      visibleContractIds.has(dependent.contract_id),
    );
  }, [dependents, isObserver, visibleContractIds]);

  const sortByCreatedAtDesc = <T extends { created_at?: string | null }>(
    items: T[],
  ) => {
    return [...items].sort((a, b) => {
      const aTime = a.created_at ? new Date(a.created_at).getTime() : NaN;
      const bTime = b.created_at ? new Date(b.created_at).getTime() : NaN;
      const safeATime = Number.isNaN(aTime) ? 0 : aTime;
      const safeBTime = Number.isNaN(bTime) ? 0 : bTime;
      return safeBTime - safeATime;
    });
  };

  const loadData = useCallback(async () => {
    if (configLoading) {
      return;
    }

    const requestId = dataRequestIdRef.current + 1;
    dataRequestIdRef.current = requestId;

    if (isInitialLoadRef.current) {
      setIsInitialLoad(true);
    }

    setLoading(true);
    setError(null);
    setSnapshotError(null);
    setDecisionSnapshotError(null);
    try {
      // Os dados principais e a análise complementar são independentes.
      // Iniciar as duas leituras juntas evita deixar lembretes, interações e
      // histórico esperando a paginação de leads e contratos terminar.
      const decisionSnapshotPromise = loadDashboardDecisionSnapshot()
        .then(({ reminders, interactions, statusHistory, failedSources }) => {
          if (requestId !== dataRequestIdRef.current) {
            return;
          }

          if (!failedSources.includes('reminders')) {
            setReminders(reminders);
          }
          if (!failedSources.includes('interactions')) {
            setInteractions(interactions);
          }
          if (!failedSources.includes('statusHistory')) {
            setStatusHistory(statusHistory);
          }

          setDecisionSnapshotError(
            failedSources.length > 0
              ? "Alguns indicadores podem estar incompletos porque não foi possível atualizar todos os históricos e retornos."
              : null,
          );
        })
        .catch((decisionError: unknown) => {
          if (requestId === dataRequestIdRef.current) {
            console.error("Erro ao carregar a análise complementar do dashboard:", decisionError);
            setDecisionSnapshotError(
              "Os dados principais estão disponíveis, mas alguns indicadores podem estar incompletos porque não foi possível carregar o histórico de interações e retornos.",
            );
          }
        });

      const {
        leads: leadsData,
        contracts: contractsData,
        failedSources,
      } = await loadDashboardSnapshot();

      if (requestId !== dataRequestIdRef.current) {
        return;
      }

      if (!failedSources.includes('leads')) {
        const mappedLeads = (leadsData || [])
          .map((lead) => mapLeadWithRelations(lead))
          .filter((lead): lead is Lead => Boolean(lead));

        if (isObserver) {
          const hiddenLeadIds = new Set(
            mappedLeads
              .filter((lead) => !isOriginVisibleToObserver(lead.origem))
              .map((lead) => lead.id),
          );

          setHiddenLeadIdsForObserver((currentHidden) =>
            areSetsEqual(currentHidden, hiddenLeadIds)
              ? currentHidden
              : hiddenLeadIds,
          );
          setLeads(mappedLeads.filter((lead) => !hiddenLeadIds.has(lead.id)));
        } else {
          setHiddenLeadIdsForObserver((currentHidden) =>
            currentHidden.size === 0 ? currentHidden : new Set(),
          );
          setLeads(mappedLeads);
        }
      }

      if (!failedSources.includes('contracts')) {
        setContracts(contractsData || []);
      }

      if (failedSources.length > 0) {
        const failedLabels = failedSources.map((source) => source === 'leads' ? 'leads' : 'contratos');
        setSnapshotError(`Não foi possível atualizar ${failedLabels.join(' e ')}. Os demais dados continuam disponíveis.`);
      }

      // Mantém a promessa observada para evitar rejeições não tratadas caso
      // o carregamento principal termine antes da análise complementar.
      void decisionSnapshotPromise;
    } catch (error) {
      if (requestId === dataRequestIdRef.current) {
        console.error("Erro ao carregar dados:", error);
        const message =
          error instanceof Error ? error.message : "Erro desconhecido.";
        setError(`Não foi possível carregar os dados. ${message}`);
      }
    } finally {
      if (requestId === dataRequestIdRef.current) {
        setLoading(false);

        if (isInitialLoadRef.current) {
          isInitialLoadRef.current = false;
          setIsInitialLoad(false);
        }
      }
    }
  }, [
    areSetsEqual,
    configLoading,
    isObserver,
    isOriginVisibleToObserver,
    mapLeadWithRelations,
  ]);

  useEffect(() => {
    if (configLoading) {
      return;
    }

    loadData();

    const unsubscribeLeads = subscribeToDashboardLeads((payload) => {
          const { eventType } = payload;
          const newLead = mapLeadWithRelations(payload.new as Lead | null);
          const oldLead = payload.old as Lead | null;

          setLeads((currentLeads) => {
            let updatedLeads = currentLeads;

            switch (eventType) {
              case "INSERT":
                if (!newLead) return currentLeads;
                if (isObserver && !isOriginVisibleToObserver(newLead.origem)) {
                  return currentLeads.filter((lead) => lead.id !== newLead.id);
                }
                updatedLeads = [
                  newLead,
                  ...currentLeads.filter((lead) => lead.id !== newLead.id),
                ];
                break;
              case "UPDATE":
                if (!newLead) return currentLeads;
                updatedLeads = currentLeads.filter(
                  (lead) => lead.id !== newLead.id,
                );
                if (
                  !(isObserver && !isOriginVisibleToObserver(newLead.origem))
                ) {
                  updatedLeads = [...updatedLeads, newLead];
                }
                break;
              case "DELETE":
                if (!oldLead) return currentLeads;
                updatedLeads = currentLeads.filter(
                  (lead) => lead.id !== oldLead.id,
                );
                break;
              default:
                return currentLeads;
            }

            return sortByCreatedAtDesc(updatedLeads);
          });

          setHiddenLeadIdsForObserver((currentHidden) => {
            if (!isObserver) {
              return currentHidden.size === 0 ? currentHidden : new Set();
            }

            const updatedHidden = new Set(currentHidden);
            let hasChanged = false;

            switch (eventType) {
              case "INSERT":
              case "UPDATE":
                if (!newLead) {
                  return currentHidden;
                }

                if (isOriginVisibleToObserver(newLead.origem)) {
                  hasChanged = updatedHidden.delete(newLead.id) || hasChanged;
                } else if (!updatedHidden.has(newLead.id)) {
                  updatedHidden.add(newLead.id);
                  hasChanged = true;
                }
                break;
              case "DELETE":
                if (oldLead && updatedHidden.delete(oldLead.id)) {
                  hasChanged = true;
                }
                break;
              default:
                return currentHidden;
            }

            return hasChanged ? updatedHidden : currentHidden;
          });
        });

    const unsubscribeContracts = subscribeToDashboardContracts((payload) => {
          const { eventType } = payload;
          const newContract = payload.new as
            | (Contract & {
                holders?: Holder[];
                dependents?: Dependent[];
              })
            | null;
          const oldContract = payload.old as
            | (Contract & {
                holders?: Holder[];
                dependents?: Dependent[];
              })
            | null;
          const contractId = newContract?.id || oldContract?.id;
          const newContractVisible = isContractVisibleToObserver(newContract);

          setContracts((currentContracts) => {
            let updatedContracts = currentContracts;

            switch (eventType) {
              case "INSERT":
                if (!newContract) return currentContracts;
                if (!newContractVisible) {
                  return currentContracts.filter(
                    (contract) => contract.id !== newContract.id,
                  );
                }
                updatedContracts = [
                  newContract,
                  ...currentContracts.filter(
                    (contract) => contract.id !== newContract.id,
                  ),
                ];
                break;
              case "UPDATE":
                if (!newContract) return currentContracts;
                updatedContracts = currentContracts.filter(
                  (contract) => contract.id !== newContract.id,
                );

                if (!newContractVisible) {
                  return sortByCreatedAtDesc(updatedContracts);
                }

                updatedContracts = [...updatedContracts, newContract];
                break;
              case "DELETE":
                if (!oldContract) return currentContracts;
                updatedContracts = currentContracts.filter(
                  (contract) => contract.id !== oldContract.id,
                );
                break;
              default:
                return currentContracts;
            }

            return sortByCreatedAtDesc(updatedContracts);
          });

          setHolders((currentHolders) => {
            if (!contractId) return currentHolders;

            const hasHolderPayload =
              !!newContract &&
              Object.prototype.hasOwnProperty.call(newContract, "holders");

            if (isObserver && newContract && !newContractVisible) {
              return currentHolders.filter(
                (holder) => holder.contract_id !== contractId,
              );
            }

            switch (eventType) {
              case "DELETE":
                return currentHolders.filter(
                  (holder) => holder.contract_id !== contractId,
                );
              case "INSERT":
              case "UPDATE": {
                if (!hasHolderPayload) {
                  return currentHolders;
                }

                const incomingHolders = newContract?.holders ?? [];
                const filteredHolders = currentHolders.filter(
                  (holder) => holder.contract_id !== contractId,
                );

                if (incomingHolders.length === 0) {
                  return filteredHolders;
                }

                return [...filteredHolders, ...incomingHolders];
              }
              default:
                return currentHolders;
            }
          });

          setDependents((currentDependents) => {
            if (!contractId) return currentDependents;

            const hasDependentPayload =
              !!newContract &&
              Object.prototype.hasOwnProperty.call(newContract, "dependents");

            if (isObserver && newContract && !newContractVisible) {
              return currentDependents.filter(
                (dependent) => dependent.contract_id !== contractId,
              );
            }

            switch (eventType) {
              case "DELETE":
                return currentDependents.filter(
                  (dependent) => dependent.contract_id !== contractId,
                );
              case "INSERT":
              case "UPDATE": {
                if (!hasDependentPayload) {
                  return currentDependents;
                }

                const incomingDependents = newContract?.dependents ?? [];
                const filteredDependents = currentDependents.filter(
                  (dependent) => dependent.contract_id !== contractId,
                );

                if (incomingDependents.length === 0) {
                  return filteredDependents;
                }

                return [...filteredDependents, ...incomingDependents];
              }
              default:
                return currentDependents;
            }
          });
        });

    return () => {
      dataRequestIdRef.current += 1;
      unsubscribeLeads();
      unsubscribeContracts();
    };
  }, [
    configLoading,
    isContractVisibleToObserver,
    isObserver,
    isOriginVisibleToObserver,
    loadData,
    mapLeadWithRelations,
  ]);

  useEffect(() => {
    if (!selectedContract) return;
    const refreshed = contracts.find(
      (contract) => contract.id === selectedContract.id,
    );
    if (refreshed) {
      setSelectedContract(refreshed);
    }
  }, [contracts, selectedContract]);

  useEffect(() => {
    if (!selectedLead) return;
    const refreshed = leads.find((lead) => lead.id === selectedLead.id);
    if (refreshed) {
      setSelectedLead(refreshed);
    }
  }, [leads, selectedLead]);

  useEffect(() => {
    // Aguarda as configurações e a primeira carga dos dados antes de validar
    // filtros vindos da URL. Caso contrário, as listas ainda vazias fariam um
    // link compartilhado perder seus filtros de operadora, responsável ou status.
    if (configLoading || isInitialLoad) {
      return;
    }

    const storedPeriod = resolvePeriodFilter();
    const storedStart = resolveCustomDate("customStartDate");
    const storedEnd = resolveCustomDate("customEndDate");
    const availableOrigins = leadOrigins
      .filter(
        (origin) =>
          origin.ativo &&
          (!isObserver || isOriginVisibleToObserver(origin.nome)),
      )
      .map((origin) => origin.nome);
    const availableOwners = (options.lead_responsavel || [])
      .filter((option) => option.ativo)
      .map((option) => option.value);
    const availableOperators = Array.from(
      new Set(contractsVisibleToUser.map((contract) => normalizeOperadoraLabel(contract.operadora)).filter(Boolean)),
    );
    const availableContractTypes = Array.from(
      new Set(
        (options.lead_tipo_contratacao || [])
          .filter((option) => option.ativo)
          .map((option) => normalizeContractTypeLabel(option.label || option.value))
          .filter(Boolean),
      ),
    );
    const availableStatuses = leadStatuses
      .filter((status) => status.ativo)
      .map((status) => status.nome);

    const resolvedOrigin =
      searchParams.get("dashboardOrigin") &&
      availableOrigins.includes(searchParams.get("dashboardOrigin") || "")
        ? (searchParams.get("dashboardOrigin") as string)
        : "";

    const resolvedOwner =
      searchParams.get("dashboardOwner") &&
      availableOwners.includes(searchParams.get("dashboardOwner") || "")
        ? (searchParams.get("dashboardOwner") as string)
        : "";

    const requestedOperator = normalizeOperadoraLabel(searchParams.get("dashboardOperator"));
    const resolvedOperator =
      requestedOperator &&
      availableOperators.includes(requestedOperator)
        ? requestedOperator
        : "";

    const requestedContractType = normalizeContractTypeLabel(searchParams.get("dashboardContractType"));
    const resolvedContractType =
      requestedContractType &&
      availableContractTypes.includes(requestedContractType)
        ? requestedContractType
        : "";

    const resolvedStatus =
      searchParams.get("dashboardStatus") &&
      availableStatuses.includes(searchParams.get("dashboardStatus") || "")
        ? (searchParams.get("dashboardStatus") as string)
        : "";

    setPeriodFilter((current) =>
      current === storedPeriod ? current : storedPeriod,
    );
    setCustomStartDate((current) =>
      current === storedStart ? current : storedStart,
    );
    setCustomEndDate((current) =>
      current === storedEnd ? current : storedEnd,
    );
    setDashboardOriginFilter((current) =>
      current === resolvedOrigin ? current : resolvedOrigin,
    );
    setDashboardOwnerFilter((current) =>
      current === resolvedOwner ? current : resolvedOwner,
    );
    setDashboardOperatorFilter((current) =>
      current === resolvedOperator ? current : resolvedOperator,
    );
    setDashboardContractTypeFilter((current) =>
      current === resolvedContractType ? current : resolvedContractType,
    );
    setDashboardStatusFilter((current) =>
      current === resolvedStatus ? current : resolvedStatus,
    );
  }, [
    configLoading,
    isObserver,
    isInitialLoad,
    isOriginVisibleToObserver,
    contractsVisibleToUser,
    leadOrigins,
    leadStatuses,
    options.lead_responsavel,
    options.lead_tipo_contratacao,
    resolveCustomDate,
    resolvePeriodFilter,
    searchParams,
  ]);

  useEffect(() => {
    persistFilters();
  }, [
    customEndDate,
    customStartDate,
    dashboardOriginFilter,
    dashboardOwnerFilter,
    dashboardOperatorFilter,
    dashboardContractTypeFilter,
    dashboardStatusFilter,
    periodFilter,
    persistFilters,
  ]);

  useEffect(() => {
    if (isInitialLoad || loading || hasAnimatedSectionsRef.current) {
      return;
    }

    const root = dashboardRootRef.current;
    if (!root) {
      return;
    }

    const sections = Array.from(
      root.querySelectorAll<HTMLElement>("[data-panel-animate]"),
    );
    if (sections.length === 0) {
      return;
    }

    if (!motionEnabled) {
      gsap.set(sections, {
        autoAlpha: 1,
        y: 0,
        clearProps: "transform,opacity,willChange",
      });
      hasAnimatedSectionsRef.current = true;
      return;
    }

    const context = gsap.context(() => {
      gsap.fromTo(
        sections,
        {
          autoAlpha: 0,
          y: revealDistance,
          willChange: "transform,opacity",
        },
        {
          autoAlpha: 1,
          y: 0,
          duration: sectionDuration,
          ease,
          stagger: sectionStagger,
          clearProps: "transform,opacity,willChange",
          overwrite: "auto",
          force3D: true,
        },
      );
    }, root);

    hasAnimatedSectionsRef.current = true;

    return () => {
      context.revert();
    };
  }, [
    ease,
    isInitialLoad,
    loading,
    motionEnabled,
    revealDistance,
    sectionDuration,
    sectionStagger,
  ]);

  const isCustomPeriodValid =
    periodFilter !== "personalizado" ||
    (customStartDate.length === 10 &&
      customEndDate.length === 10 &&
      validateDashboardDate(customStartDate) &&
      validateDashboardDate(customEndDate) &&
      parseDashboardDateString(customStartDate) <= parseDashboardDateString(customEndDate));
  const isEffectiveCustomPeriodValid =
    deferredPeriodFilter !== "personalizado" ||
    (deferredCustomStartDate.length === 10 &&
      deferredCustomEndDate.length === 10 &&
      validateDashboardDate(deferredCustomStartDate) &&
      validateDashboardDate(deferredCustomEndDate) &&
      parseDashboardDateString(deferredCustomStartDate) <= parseDashboardDateString(deferredCustomEndDate));

  const filterByPeriod = useCallback(<T,>(items: T[], getDate: (item: T) => Date | null): T[] => {
    if (deferredPeriodFilter === "todo-periodo") return items;

    if (deferredPeriodFilter === "personalizado") {
      if (!isEffectiveCustomPeriodValid) return items;

      const startDate = parseDashboardDateString(deferredCustomStartDate);
      startDate.setHours(0, 0, 0, 0);

      const endDate = parseDashboardDateString(deferredCustomEndDate);
      endDate.setHours(23, 59, 59, 999);

      return items.filter((item) => {
        const itemDate = getDate(item);
        if (!itemDate) return true;
        return itemDate >= startDate && itemDate <= endDate;
      });
    }

    const now = new Date();
    const endOfToday = new Date(now);
    endOfToday.setHours(23, 59, 59, 999);
    let start: Date;
    let end = endOfToday;

    if (deferredPeriodFilter === "hoje") {
      start = new Date(now);
      start.setHours(0, 0, 0, 0);
    } else if (deferredPeriodFilter === "7d") {
      start = new Date(now);
      start.setDate(start.getDate() - 6);
      start.setHours(0, 0, 0, 0);
    } else if (deferredPeriodFilter === "30d") {
      start = new Date(now);
      start.setDate(start.getDate() - 29);
      start.setHours(0, 0, 0, 0);
    } else if (deferredPeriodFilter === "mes-anterior") {
      start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      end = new Date(now.getFullYear(), now.getMonth(), 0);
      end.setHours(23, 59, 59, 999);
    } else {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    return items.filter((item) => {
      const itemDate = getDate(item);
      if (!itemDate) return true;
      return itemDate >= start && itemDate <= end;
    });
  }, [deferredCustomEndDate, deferredCustomStartDate, deferredPeriodFilter, isEffectiveCustomPeriodValid]);

  const visibleLeadOrigins = useMemo(
    () =>
      leadOrigins.filter(
        (origin) =>
          origin.ativo &&
          (!isObserver || isOriginVisibleToObserver(origin.nome)),
      ),
    [isObserver, isOriginVisibleToObserver, leadOrigins],
  );

  const responsavelOptions = useMemo(
    () => (options.lead_responsavel || []).filter((option) => option.ativo),
    [options.lead_responsavel],
  );

  const operatorOptions = useMemo(
    () => Array.from(new Set(contractsVisibleToUser.map((contract) => normalizeOperadoraLabel(contract.operadora)).filter(Boolean))).sort((left, right) => left.localeCompare(right, 'pt-BR')),
    [contractsVisibleToUser],
  );

  const contractTypeOptions = useMemo(
    () => {
      const seen = new Set<string>();

      return (options.lead_tipo_contratacao || [])
        .filter((option) => option.ativo)
        .map((option) => normalizeContractTypeLabel(option.label || option.value))
        .filter((label) => {
          if (!label || seen.has(label)) return false;
          seen.add(label);
          return true;
        })
        .map((label) => ({ value: label, label }));
    },
    [options.lead_tipo_contratacao],
  );

  const statusOptions = useMemo(
    () => leadStatuses.filter((status) => status.ativo).map((status) => ({ value: status.nome, label: status.nome })),
    [leadStatuses],
  );

  const dashboardScopedLeads = useMemo(
    () =>
      leads.filter((lead) => {
        if (
          deferredDashboardOriginFilter &&
          lead.origem !== deferredDashboardOriginFilter
        ) {
          return false;
        }

        if (
          deferredDashboardOwnerFilter &&
          lead.responsavel !== deferredDashboardOwnerFilter
        ) {
          return false;
        }

        if (
          deferredDashboardContractTypeFilter &&
          normalizeContractTypeLabel(lead.tipo_contratacao) !== deferredDashboardContractTypeFilter
        ) {
          return false;
        }

        if (
          deferredDashboardStatusFilter &&
          lead.status !== deferredDashboardStatusFilter
        ) {
          return false;
        }

        return true;
      }),
    [
      deferredDashboardOriginFilter,
      deferredDashboardOwnerFilter,
      deferredDashboardContractTypeFilter,
      deferredDashboardStatusFilter,
      leads,
    ],
  );

  const filteredLeads = useMemo(
    () => filterByPeriod(dashboardScopedLeads, (lead) => parseDashboardDateValue(lead.data_criacao || lead.created_at)),
    [dashboardScopedLeads, filterByPeriod],
  );

  const activeLeadStatusNameSet = useMemo(
    () =>
      new Set(
        leadStatuses
          .filter((status) => status.ativo)
          .map((status) => status.nome),
      ),
    [leadStatuses],
  );

  const activeLeads = useMemo(
    () =>
      filteredLeads.filter(
        (lead) =>
          !lead.arquivado && activeLeadStatusNameSet.has(lead.status ?? ""),
      ),
    [activeLeadStatusNameSet, filteredLeads],
  );

  const dashboardScopedContracts = useMemo(
    () =>
      contractsVisibleToUser.filter((contract) => {
        const lead = contract.lead_id ? leadsById.get(contract.lead_id) : null;

        if (
          deferredDashboardOriginFilter &&
          (!lead || lead.origem !== deferredDashboardOriginFilter)
        ) {
          return false;
        }

        if (
          deferredDashboardOwnerFilter &&
          (!lead || lead.responsavel !== deferredDashboardOwnerFilter)
        ) {
          return false;
        }

        if (
          deferredDashboardOperatorFilter &&
          normalizeOperadoraLabel(contract.operadora) !== deferredDashboardOperatorFilter
        ) {
          return false;
        }

        if (
          deferredDashboardContractTypeFilter &&
          (!lead || normalizeContractTypeLabel(lead.tipo_contratacao) !== deferredDashboardContractTypeFilter)
        ) {
          return false;
        }

        if (
          deferredDashboardStatusFilter &&
          (!lead || lead.status !== deferredDashboardStatusFilter)
        ) {
          return false;
        }

        return true;
      }),
    [
      contractsVisibleToUser,
      deferredDashboardOriginFilter,
      deferredDashboardOwnerFilter,
      deferredDashboardOperatorFilter,
      deferredDashboardContractTypeFilter,
      deferredDashboardStatusFilter,
      leadsById,
    ],
  );

  const filteredContracts = useMemo(() => {
    return filterByPeriod(dashboardScopedContracts, (contract) => {
      return (
        parseDashboardDateValue(contract.data_inicio) ||
        parseDashboardDateValue(contract.previsao_recebimento_comissao) ||
        parseDashboardDateValue(contract.created_at)
      );
    });
  }, [dashboardScopedContracts, filterByPeriod]);

  const dashboardScopedLeadIds = useMemo(
    () => {
      const leadIds = new Set(dashboardScopedLeads.map((lead) => lead.id));
      if (!deferredDashboardOperatorFilter) return leadIds;

      const contractLeadIds = new Set(
        dashboardScopedContracts
          .map((contract) => contract.lead_id)
          .filter((leadId): leadId is string => Boolean(leadId)),
      );
      return new Set([...leadIds].filter((leadId) => contractLeadIds.has(leadId)));
    },
    [dashboardScopedContracts, dashboardScopedLeads, deferredDashboardOperatorFilter],
  );

  const dashboardCommercial = useMemo(
    () =>
      buildDashboardCommercialAnalysis({
        leads: dashboardScopedLeads,
        contracts: dashboardScopedContracts,
        reminders: reminders.filter((reminder) => !reminder.lead_id || dashboardScopedLeadIds.has(reminder.lead_id)),
        interactions: interactions.filter((interaction) => !interaction.lead_id || dashboardScopedLeadIds.has(interaction.lead_id)),
        statusHistory: statusHistory.filter((history) => dashboardScopedLeadIds.has(history.lead_id)),
        leadStatuses,
        periodFilter: deferredPeriodFilter,
        customStartDate: deferredCustomStartDate,
        customEndDate: deferredCustomEndDate,
      }),
    [
      dashboardScopedContracts,
      dashboardScopedLeadIds,
      dashboardScopedLeads,
      deferredCustomEndDate,
      deferredCustomStartDate,
      deferredPeriodFilter,
      interactions,
      leadStatuses,
      reminders,
      statusHistory,
    ],
  );

  const calendarScopedContractIds = useMemo(
    () => new Set(dashboardScopedContracts.map((contract) => contract.id)),
    [dashboardScopedContracts],
  );

  const calendarHolders = useMemo(
    () =>
      holdersVisibleToUser.filter((holder) =>
        calendarScopedContractIds.has(holder.contract_id),
      ),
    [calendarScopedContractIds, holdersVisibleToUser],
  );

  const calendarDependents = useMemo(
    () =>
      dependentsVisibleToUser.filter((dependent) =>
        calendarScopedContractIds.has(dependent.contract_id),
      ),
    [calendarScopedContractIds, dependentsVisibleToUser],
  );

  const holderByContractId = useMemo(
    () =>
      new Map(calendarHolders.map((holder) => [holder.contract_id, holder])),
    [calendarHolders],
  );

  const calendarActiveContracts = useMemo(
    () =>
      dashboardScopedContracts.filter(
        (contract) => contract.status === "Ativo",
      ),
    [dashboardScopedContracts],
  );
  const calendarActiveContractIds = useMemo(
    () => calendarActiveContracts.map((contract) => contract.id),
    [calendarActiveContracts],
  );
  const calendarSnapshotContractKey = useMemo(
    () => [...calendarActiveContractIds].sort().join(","),
    [calendarActiveContractIds],
  );
  const loadCalendarSnapshot = useCallback(async () => {
    if (isObserver || !showSupportingAnalysis) {
      return;
    }

    if (calendarSnapshotLoadedKeyRef.current === calendarSnapshotContractKey) {
      return;
    }

    const requestId = calendarSnapshotRequestIdRef.current + 1;
    calendarSnapshotRequestIdRef.current = requestId;
    setCalendarSnapshotLoading(true);
    setCalendarSnapshotError(null);

    try {
      const {
        holders: loadedHolders,
        dependents: loadedDependents,
        failedSources,
      } = await loadDashboardCalendarSnapshot(calendarActiveContractIds);
      if (requestId !== calendarSnapshotRequestIdRef.current) {
        return;
      }

      if (!failedSources.includes('holders')) {
        setHolders(loadedHolders);
      }
      if (!failedSources.includes('dependents')) {
        setDependents(loadedDependents);
      }
      setCalendarSnapshotError(
        failedSources.length > 0
          ? "Alguns detalhes do calendário não foram atualizados, mas os demais continuam disponíveis."
          : null,
      );
      if (failedSources.length === 0) {
        calendarSnapshotLoadedKeyRef.current = calendarSnapshotContractKey;
      }
    } catch (calendarError: unknown) {
      if (requestId !== calendarSnapshotRequestIdRef.current) {
        return;
      }
      console.error(
        "Erro ao carregar os detalhes de calendário do dashboard:",
        calendarError,
      );
      setCalendarSnapshotError(
        "Não foi possível carregar os detalhes do calendário agora.",
      );
    } finally {
      if (requestId === calendarSnapshotRequestIdRef.current) {
        setCalendarSnapshotLoading(false);
      }
    }
  }, [
    calendarActiveContractIds,
    calendarSnapshotContractKey,
    isObserver,
    showSupportingAnalysis,
  ]);

  useEffect(() => {
    void loadCalendarSnapshot();
    return () => {
      calendarSnapshotRequestIdRef.current += 1;
    };
  }, [loadCalendarSnapshot]);

  const addVariationToSeries = useCallback(
    (series: { label: string; value: number; date: Date }[]) =>
      series.map((point, index) => {
        const previous = series[index - 1];

        if (!previous) {
          return { ...point, variation: null };
        }

        const delta = point.value - previous.value;
        const variation =
          previous.value === 0 ? 100 : (delta / previous.value) * 100;

        return { ...point, variation };
      }),
    [],
  );

  const monthlyLeadSeries = useMemo(
    () =>
      addVariationToSeries(
        aggregateDashboardMonthlyTotals(dashboardScopedLeads, (lead) =>
          parseDashboardDateValue(lead.data_criacao || lead.created_at),
        ),
      ),
    [addVariationToSeries, dashboardScopedLeads],
  );

  const monthlyContractSeries = useMemo(
    () =>
      addVariationToSeries(
        aggregateDashboardMonthlyTotals(dashboardScopedContracts, (contract) =>
          parseDashboardDateValue(
            contract.data_inicio ||
              contract.previsao_recebimento_comissao ||
              contract.created_at,
          ),
        ),
      ),
    [addVariationToSeries, dashboardScopedContracts],
  );

  const monthlyCommissionSeries = useMemo(
    () =>
      addVariationToSeries(
        aggregateDashboardMonthlyTotals(
          dashboardScopedContracts,
          (contract) =>
            parseDashboardDateValue(
              contract.data_inicio ||
                contract.previsao_recebimento_comissao ||
                contract.created_at,
            ),
          (contract) => contract.comissao_prevista || 0,
        ),
      ),
    [addVariationToSeries, dashboardScopedContracts],
  );

  const selectedMonthlySeries = useMemo(() => {
    switch (selectedMetric) {
      case "contratos":
        return monthlyContractSeries;
      case "comissoes":
        return monthlyCommissionSeries;
      default:
        return monthlyLeadSeries;
    }
  }, [
    monthlyCommissionSeries,
    monthlyContractSeries,
    monthlyLeadSeries,
    selectedMetric,
  ]);

  const displayedMonthlySeries = useMemo(() => {
    if (selectedMonthlySeries.length === 0) return [];

    const startIndex = Math.max(
      selectedMonthlySeries.length - chartRangeInMonths,
      0,
    );
    const slice = selectedMonthlySeries.slice(startIndex);

    return slice.map((point, index) => {
      const previous = slice[index - 1];

      if (!previous) {
        return { ...point, variation: null };
      }

      const delta = point.value - previous.value;
      const variation =
        previous.value === 0 ? 100 : (delta / previous.value) * 100;

      return { ...point, variation };
    });
  }, [chartRangeInMonths, selectedMonthlySeries]);

  const leadStatusData = getLeadStatusDistribution(
    activeLeads.filter(
      (lead) => !["Fechado", "Perdido"].includes(lead.status ?? ""),
    ),
  );
  const operadoraData = getOperadoraDistribution(filteredContracts);
  const getContractStartDate = useCallback((contract?: Contract | null) => {
    if (!contract) return null;

    if (contract.data_inicio) {
      const parsed = parseDateWithoutTimezoneAsDate(contract.data_inicio);
      if (parsed) {
        parsed.setHours(0, 0, 0, 0);
        return parsed;
      }
    }

    if (contract.created_at) {
      const parsed = new Date(contract.created_at);
      if (!isNaN(parsed.getTime())) {
        parsed.setHours(0, 0, 0, 0);
        return parsed;
      }
    }

    return null;
  }, []);

  const getAdjustmentDateForDirection = useCallback(
    (
      monthNumber: number,
      direction: "future" | "past",
      contract?: Contract | null,
    ) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const currentYear = today.getFullYear();
      const monthIndex = monthNumber - 1;
      let targetDate = new Date(currentYear, monthIndex, 1);
      targetDate.setHours(0, 0, 0, 0);

      if (direction === "future" && targetDate < today) {
        targetDate = new Date(currentYear + 1, monthIndex, 1);
      }

      if (direction === "past" && targetDate > today) {
        targetDate = new Date(currentYear - 1, monthIndex, 1);
      }

      const contractStartDate = getContractStartDate(contract);
      if (contractStartDate) {
        if (direction === "future") {
          while (targetDate <= contractStartDate) {
            targetDate = new Date(targetDate.getFullYear() + 1, monthIndex, 1);
          }
        } else if (targetDate <= contractStartDate) {
          return null;
        }
      }

      return targetDate;
    },
    [getContractStartDate],
  );

  const buildBirthdayEventsInRange = useCallback(
    (rangeStart: Date, rangeEnd: Date) => {
      const birthdays: Array<{
        nome: string;
        data_nascimento: string;
        tipo: "Titular" | "Dependente";
        contract_id: string;
        contract?: Contract;
        holder?: Holder;
        isPJ: boolean;
        nextBirthday: Date;
      }> = [];

      const activeContractIds = new Set(
        calendarActiveContracts.map((c) => c.id),
      );
      const contractsMap = new Map(
        calendarActiveContracts.map((c) => [c.id, c]),
      );
      const holdersByContract = new Map(
        calendarHolders.map((h) => [h.contract_id, h]),
      );
      const startYear = rangeStart.getFullYear();
      const endYear = rangeEnd.getFullYear();

      deduplicateBirthdayPeople(
        calendarHolders.filter((holder) => activeContractIds.has(holder.contract_id)),
        calendarActiveContracts,
      ).forEach((holder) => {
        const birthDate = parseDateWithoutTimezoneAsDate(
          holder.data_nascimento,
        );
        if (!birthDate) return;

        for (let year = startYear; year <= endYear; year += 1) {
          const birthdayDate = new Date(
            year,
            birthDate.getMonth(),
            birthDate.getDate(),
          );
          birthdayDate.setHours(0, 0, 0, 0);

          if (birthdayDate < rangeStart || birthdayDate > rangeEnd) continue;

          birthdays.push({
            nome: holder.nome_completo,
            data_nascimento: holder.data_nascimento,
            tipo: "Titular",
            contract_id: holder.contract_id,
            contract: contractsMap.get(holder.contract_id),
            isPJ: Boolean(holder?.cnpj),
            nextBirthday: birthdayDate,
          });
        }
      });

      deduplicateBirthdayPeople(
        calendarDependents.filter((dependent) => activeContractIds.has(dependent.contract_id)),
        calendarActiveContracts,
      ).forEach((dependent) => {
        const birthDate = parseDateWithoutTimezoneAsDate(
          dependent.data_nascimento,
        );
        if (!birthDate) return;

        for (let year = startYear; year <= endYear; year += 1) {
          const birthdayDate = new Date(
            year,
            birthDate.getMonth(),
            birthDate.getDate(),
          );
          birthdayDate.setHours(0, 0, 0, 0);

          if (birthdayDate < rangeStart || birthdayDate > rangeEnd) continue;

          const holder = holdersByContract.get(dependent.contract_id);

          birthdays.push({
            nome: dependent.nome_completo,
            data_nascimento: dependent.data_nascimento,
            tipo: "Dependente",
            contract_id: dependent.contract_id,
            contract: contractsMap.get(dependent.contract_id),
            holder,
            isPJ: Boolean(holder?.cnpj),
            nextBirthday: birthdayDate,
          });
        }
      });

      return birthdays.sort(
        (a, b) => a.nextBirthday.getTime() - b.nextBirthday.getTime(),
      );
    },
    [calendarActiveContracts, calendarDependents, calendarHolders],
  );

  const ageAdjustmentMilestones = useMemo(
    () => [19, 24, 29, 34, 39, 44, 49, 54, 59],
    [],
  );
  const ageBands = useMemo<AgeBand[]>(
    () => [
      { min: 0, max: 18 },
      { min: 19, max: 23 },
      { min: 24, max: 28 },
      { min: 29, max: 33 },
      { min: 34, max: 38 },
      { min: 39, max: 43 },
      { min: 44, max: 48 },
      { min: 49, max: 53 },
      { min: 54, max: 58 },
      { min: 59, max: null },
    ],
    [],
  );

  const buildAdjustmentEventsInRange = useCallback(
    (rangeStart: Date, rangeEnd: Date) => {
      const adjustments: AdjustmentItem[] = [];
      const contractsMap = new Map(
        calendarActiveContracts.map((contract) => [contract.id, contract]),
      );
      const startYear = rangeStart.getFullYear();
      const endYear = rangeEnd.getFullYear();

      const evaluateBirthdayAdjustment = (
        person: Holder | Dependent,
        role: "Titular" | "Dependente",
      ) => {
        const contract = contractsMap.get(person.contract_id);
        if (!contract) return;

        const contractStartDate = getContractStartDate(contract);

        const birthDate = parseDateWithoutTimezoneAsDate(
          person.data_nascimento,
        );
        if (!birthDate) return;

        ageAdjustmentMilestones.forEach((age) => {
          const targetDate = new Date(birthDate);
          targetDate.setFullYear(birthDate.getFullYear() + age);
          targetDate.setHours(0, 0, 0, 0);

          if (targetDate < rangeStart || targetDate > rangeEnd) return;
          if (contractStartDate && targetDate <= contractStartDate) return;

          adjustments.push({
            id: `${person.id}-${age}`,
            date: targetDate,
            tipo: "idade",
            contract,
            personName:
              "nome_completo" in person ? person.nome_completo : undefined,
            role,
            age,
          });
        });
      };

      calendarHolders.forEach((holder) =>
        evaluateBirthdayAdjustment(holder, "Titular"),
      );
      calendarDependents.forEach((dependent) =>
        evaluateBirthdayAdjustment(dependent, "Dependente"),
      );

      calendarActiveContracts.forEach((contract) => {
        if (!contract.mes_reajuste) return;

        const contractStartDate = getContractStartDate(contract);
        const monthIndex = contract.mes_reajuste - 1;

        for (let year = startYear; year <= endYear; year += 1) {
          const adjustmentDate = new Date(year, monthIndex, 1);
          adjustmentDate.setHours(0, 0, 0, 0);

          if (adjustmentDate < rangeStart || adjustmentDate > rangeEnd)
            continue;
          if (contractStartDate && adjustmentDate <= contractStartDate)
            continue;

          adjustments.push({
            id: `${contract.id}-${year}`,
            date: adjustmentDate,
            tipo: "anual",
            contract,
          });
        }
      });

      return adjustments.sort((a, b) => a.date.getTime() - b.date.getTime());
    },
    [
      calendarActiveContracts,
      ageAdjustmentMilestones,
      calendarDependents,
      getContractStartDate,
      calendarHolders,
    ],
  );

  const ensureAdjustmentReminders = useCallback(async (): Promise<boolean> => {
    if (activeContractsForReminders.length === 0) return false;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const remindersToSchedule = activeContractsForReminders
      .filter((contract) => contract.mes_reajuste)
      .map((contract) => {
        const adjustmentDate = getAdjustmentDateForDirection(
          contract.mes_reajuste!,
          "future",
          contract,
        );
        if (!adjustmentDate) return null;

        const reminderDate = new Date(adjustmentDate);
        reminderDate.setDate(reminderDate.getDate() - 60);
        reminderDate.setHours(9, 0, 0, 0);

        if (reminderDate < today) return null;

        const month = String(adjustmentDate.getMonth() + 1).padStart(2, "0");
        const year = adjustmentDate.getFullYear();

        return {
          contract,
          adjustmentDate,
          reminderDate,
          titulo: `Reajuste anual ${month}/${year} - ${contract.codigo_contrato}`,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    if (remindersToSchedule.length === 0) return true;

    const contractIds = Array.from(
      new Set(remindersToSchedule.map((item) => item.contract.id)),
    );

    let existingKeys: Set<string>;
    try {
      existingKeys = await listDashboardReminderContractIds("Reajuste", contractIds);
    } catch (error) {
      console.error(
        "Erro ao verificar lembretes de reajuste existentes:",
        error,
      );
      return false;
    }

    const remindersToInsert = remindersToSchedule
      .filter((item) => !existingKeys.has(item.contract.id))
      .map((item) => ({
        contract_id: item.contract.id,
        lead_id: item.contract.lead_id ?? null,
        tipo: "Reajuste",
        titulo: item.titulo,
        descricao: `Reajuste anual previsto para ${item.adjustmentDate.toLocaleDateString("pt-BR")}.`,
        data_lembrete: item.reminderDate.toISOString(),
        lido: false,
        prioridade: "normal",
      }));

    if (remindersToInsert.length === 0) return true;

    try {
      await insertDashboardReminders(remindersToInsert);
    } catch (error) {
      console.error("Erro ao criar lembretes de reajuste:", error);
      return false;
    }

    return true;
  }, [activeContractsForReminders, getAdjustmentDateForDirection]);

  const calendarMonthRange = useMemo(() => {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    const monthStart = new Date(year, month, 1);
    monthStart.setHours(0, 0, 0, 0);
    const monthEnd = new Date(year, month + 1, 0);
    monthEnd.setHours(23, 59, 59, 999);

    return { monthStart, monthEnd };
  }, [calendarMonth]);

  const calendarMonthAdjustments = useMemo(
    () =>
      buildAdjustmentEventsInRange(
        calendarMonthRange.monthStart,
        calendarMonthRange.monthEnd,
      ),
    [buildAdjustmentEventsInRange, calendarMonthRange],
  );

  const calendarMonthBirthdays = useMemo<BirthdayEvent[]>(
    () =>
      buildBirthdayEventsInRange(
        calendarMonthRange.monthStart,
        calendarMonthRange.monthEnd,
      ),
    [buildBirthdayEventsInRange, calendarMonthRange],
  );

  const calendarEvents = useMemo(() => {
    const events: CalendarEvent[] = [];

    calendarMonthAdjustments.forEach((adjustment) => {
      events.push({
        id: `adjustment-${adjustment.id}`,
        date: adjustment.date,
        kind: "adjustment",
        adjustment,
      });
    });

    calendarMonthBirthdays.forEach((birthday, index) => {
      events.push({
        id: `birthday-${birthday.contract_id}-${birthday.nome}-${index}`,
        date: birthday.nextBirthday,
        kind: "birthday",
        birthday,
      });
    });

    return events.sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [calendarMonthAdjustments, calendarMonthBirthdays]);

  const calendarEventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();

    calendarEvents.forEach((event) => {
      const dateKey = getDateKey(event.date, SAO_PAULO_TIMEZONE);
      const list = map.get(dateKey) ?? [];
      list.push(event);
      map.set(dateKey, list);
    });

    return map;
  }, [calendarEvents]);

  const selectedCalendarKey = selectedCalendarDate
    ? getDateKey(selectedCalendarDate, SAO_PAULO_TIMEZONE)
    : null;
  const calendarMonthLabel = useMemo(
    () =>
      calendarMonth.toLocaleDateString("pt-BR", {
        month: "long",
        year: "numeric",
      }),
    [calendarMonth],
  );
  const selectedBaseDate = useMemo(() => {
    const date = selectedCalendarDate
      ? new Date(selectedCalendarDate)
      : new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }, [selectedCalendarDate]);

  const calendarViewRange = useMemo(() => {
    if (calendarView === "month") {
      return {
        start: calendarMonthRange.monthStart,
        end: calendarMonthRange.monthEnd,
      };
    }

    if (calendarView === "week") {
      const start = new Date(selectedBaseDate);
      start.setDate(selectedBaseDate.getDate() - selectedBaseDate.getDay());
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      end.setHours(23, 59, 59, 999);
      return { start, end };
    }

    const start = new Date(selectedBaseDate);
    start.setHours(0, 0, 0, 0);
    const end = new Date(selectedBaseDate);
    end.setHours(23, 59, 59, 999);
    return { start, end };
  }, [calendarMonthRange, calendarView, selectedBaseDate]);

  const calendarViewEvents = useMemo(() => {
    if (calendarView === "month") {
      return calendarEvents;
    }

    const events: CalendarEvent[] = [];

    buildAdjustmentEventsInRange(
      calendarViewRange.start,
      calendarViewRange.end,
    ).forEach((adjustment) => {
      events.push({
        id: `adjustment-${adjustment.id}`,
        date: adjustment.date,
        kind: "adjustment",
        adjustment,
      });
    });

    buildBirthdayEventsInRange(
      calendarViewRange.start,
      calendarViewRange.end,
    ).forEach((birthday, index) => {
      events.push({
        id: `birthday-${birthday.contract_id}-${birthday.nome}-${index}`,
        date: birthday.nextBirthday,
        kind: "birthday",
        birthday,
      });
    });

    return events.sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [
    buildAdjustmentEventsInRange,
    buildBirthdayEventsInRange,
    calendarEvents,
    calendarView,
    calendarViewRange,
  ]);

  const calendarViewLabel = useMemo(() => {
    if (calendarView === "month") {
      return calendarMonthLabel;
    }

    if (calendarView === "week") {
      const startLabel = calendarViewRange.start.toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "short",
      });
      const endLabel = calendarViewRange.end.toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "short",
      });
      return `Semana de ${startLabel} a ${endLabel}`;
    }

    if (!selectedCalendarDate) {
      return "Selecione um dia";
    }

    return selectedBaseDate.toLocaleDateString("pt-BR", {
      weekday: "long",
      day: "2-digit",
      month: "long",
    });
  }, [
    calendarMonthLabel,
    calendarView,
    calendarViewRange,
    selectedBaseDate,
    selectedCalendarDate,
  ]);

  const calendarMonthEventCount = useMemo(
    () => calendarEvents.length,
    [calendarEvents],
  );

  useEffect(() => {
    if (!showSupportingAnalysis || activeContractsForReminders.length === 0) {
      return;
    }

    const todayKey = new Date().toISOString().split("T")[0];

    if (lastAdjustmentReminderSync.current === todayKey) {
      return;
    }

    let active = true;
    setAdjustmentReminderSyncLoading(true);
    setAdjustmentReminderSyncError(false);

    ensureAdjustmentReminders()
      .then((didRun) => {
        if (!active) return;
        if (didRun) {
          lastAdjustmentReminderSync.current = todayKey;
          setAdjustmentReminderSyncError(false);
        } else {
          setAdjustmentReminderSyncError(true);
        }
      })
      .catch((error) => {
        if (!active) return;
        console.error("Erro ao processar lembretes de reajuste:", error);
        setAdjustmentReminderSyncError(true);
      })
      .finally(() => {
        if (active) {
          setAdjustmentReminderSyncLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [
    activeContractsForReminders.length,
    adjustmentReminderSyncRetryToken,
    ensureAdjustmentReminders,
    showSupportingAnalysis,
  ]);

  const donutChartData = useMemo(
    () =>
      leadStatusData.map((item, index) => ({
        label: item.status,
        value: item.count,
        color: DASHBOARD_CHART_PALETTE[index % DASHBOARD_CHART_PALETTE.length],
      })),
    [leadStatusData],
  );

  const latestMonthlyPoint =
    displayedMonthlySeries.length > 0
      ? displayedMonthlySeries[displayedMonthlySeries.length - 1]
      : undefined;
  const previousMonthlyPoint =
    displayedMonthlySeries.length > 1
      ? displayedMonthlySeries[displayedMonthlySeries.length - 2]
      : undefined;
  const highestMonthlyPoint = useMemo(() => {
    if (displayedMonthlySeries.length === 0) {
      return undefined;
    }

    return displayedMonthlySeries.reduce((highest, point) =>
      point.value > highest.value ? point : highest,
    );
  }, [displayedMonthlySeries]);
  const averageMonthlyValue = useMemo(() => {
    if (displayedMonthlySeries.length === 0) {
      return 0;
    }

    const total = displayedMonthlySeries.reduce(
      (sum, point) => sum + point.value,
      0,
    );
    return total / displayedMonthlySeries.length;
  }, [displayedMonthlySeries]);
  const operadoraChartData = useMemo(
    () => mapOperadoraChartData(operadoraData),
    [operadoraData],
  );

  const hasDashboardSnapshot =
    leads.length > 0 ||
    contracts.length > 0 ||
    holders.length > 0 ||
    dependents.length > 0;

  const handleStartDateChange = (value: string) => {
    const formatted = formatDashboardDateInput(value);
    setCustomStartDate(formatted);
  };

  const handleEndDateChange = (value: string) => {
    const formatted = formatDashboardDateInput(value);
    setCustomEndDate(formatted);
  };

  const handleDashboardPeriodFilterChange = (
    nextPeriod: DashboardPeriodFilter,
  ) => {
    setPeriodFilter(nextPeriod);

    if (nextPeriod !== "personalizado") {
      setCustomStartDate("");
      setCustomEndDate("");
    }
  };

  const handleLeadStatusSegmentClick = (label: string) => {
    onNavigateToTab?.("leads", { leadsStatusFilter: [label] });
  };

  const handleOperadoraSegmentClick = (label: string) => {
    onNavigateToTab?.("contracts", { contractOperadoraFilter: label });
  };

  const handleNavigateToContract = (contract?: Contract | null) => {
    if (!contract) return;
    setSelectedContract(contract);
  };

  const handleNavigateToLead = (leadId?: string | null) => {
    if (!leadId) return;
    const lead = leads.find((item) => item.id === leadId) || null;
    setSelectedLead(lead);
  };

  const canViewAgenda = getRoleModulePermission(role, 'agenda').can_view;
  const canViewLeads = getRoleModulePermission(role, 'leads').can_view;
  const canViewContracts = getRoleModulePermission(role, 'contracts').can_view;

  const handleCreateReminderRequest = async (options: ReminderRequest) => {
    if (onCreateReminder) {
      onCreateReminder(options);
      return;
    }

    const title = options.title?.trim() || "Lembrete";
    const normalizedTitle = title.toLowerCase();
    const tipo = normalizedTitle.startsWith("reajuste") ? "Reajuste" : "Outro";

    const reminderDate = new Date();
    reminderDate.setSeconds(0, 0);

    try {
      await insertDashboardReminders([
        {
        contract_id: options.contractId ?? null,
        lead_id: options.leadId ?? null,
        tipo,
        titulo: title,
        descricao: options.description ?? null,
        data_lembrete: reminderDate.toISOString(),
        lido: false,
        prioridade: "normal",
        },
      ]);
    } catch (error) {
      console.error("Erro ao criar lembrete:", error);
      toast.error("Erro ao criar lembrete.");
      return;
    }
    onNavigateToTab?.("agenda");
    toast.success("Lembrete criado com sucesso.");
  };

  return (
    <PanelAdaptiveLoadingFrame
      placeholder={<DashboardPageSkeleton />}
      loading={loading}
      label="Carregando painel"
      hasContent={hasDashboardSnapshot}

      overlayLabel="Atualizando dashboard..."
      stageClassName="panel-dashboard-immersive"
    >
      <div
        ref={dashboardRootRef}
        className="panel-dashboard-immersive panel-page-shell kds-dashboard-workspace"
      >
        <DashboardHeader
          {...dashboardHeadings[dashboardView]}
          showFilters={dashboardView !== 'production'}
          periodFilter={periodFilter}
          customStartDate={customStartDate}
          customEndDate={customEndDate}
          dashboardOriginFilter={dashboardOriginFilter}
          dashboardOwnerFilter={dashboardOwnerFilter}
          dashboardOperatorFilter={dashboardOperatorFilter}
          dashboardContractTypeFilter={dashboardContractTypeFilter}
          dashboardStatusFilter={dashboardStatusFilter}
          visibleLeadOrigins={visibleLeadOrigins}
          responsavelOptions={responsavelOptions}
          operatorOptions={operatorOptions}
          contractTypeOptions={contractTypeOptions}
          statusOptions={statusOptions}
          onPeriodFilterChange={handleDashboardPeriodFilterChange}
          onStartDateChange={handleStartDateChange}
          onEndDateChange={handleEndDateChange}
          onOriginFilterChange={setDashboardOriginFilter}
          onOwnerFilterChange={setDashboardOwnerFilter}
          onOperatorFilterChange={setDashboardOperatorFilter}
          onContractTypeFilterChange={setDashboardContractTypeFilter}
          onStatusFilterChange={setDashboardStatusFilter}
        />

        <DashboardAlerts
          error={error}
          supportingError={[snapshotError, decisionSnapshotError].filter((item): item is string => Boolean(item)).join(' ') || null}
          loading={loading}
          isCustomPeriodValid={isCustomPeriodValid}
          onRetry={loadData}
        />
        <Tabs items={dashboardViews} value={dashboardView} onChange={setDashboardView} ariaLabel="Visões do painel" variant="underline" className="kds-dashboard-view-tabs" panelId="dashboard-view" />
        <TabPanel id="dashboard-view" value={dashboardView} className="kds-view-panel">
        {(dashboardView === 'today' || dashboardView === 'sales') && <DashboardToday
          variant={dashboardView === 'sales' ? 'commercial' : 'today'}
          name={userProfile?.username}
          analysis={dashboardCommercial}
          funnel={donutChartData}
          statusColors={Object.fromEntries(leadStatuses.map((status) => [status.nome, status.cor]))}
          leads={filteredLeads}
          contracts={filteredContracts}
          activeContracts={dashboardScopedContracts.filter((contract) => contract.status === 'Ativo')}
          period={periodFilter}
          canViewAgenda={canViewAgenda}
          agendaAvailable={!decisionSnapshotError}
          canViewLeads={canViewLeads}
          canViewContracts={canViewContracts}
          showFinancialMetrics={!isObserver}
          onPeriodChange={handleDashboardPeriodFilterChange}
          onOpenAgenda={() => onNavigateToTab?.('agenda')}
          onOpenLeads={() => onNavigateToTab?.('leads')}
          onOpenLead={handleNavigateToLead}
          onOpenContract={handleNavigateToContract}
          onOpenStage={handleLeadStatusSegmentClick}
        />}
        {dashboardView === 'production' && <TeamProduction onNavigateToLead={handleNavigateToLead} />}
        {dashboardView === 'sales' && (
          <details className="kds-dashboard-details">
            <DisclosureTrigger size="sm">Análise comercial detalhada</DisclosureTrigger>
            <div className="kds-dashboard-overview">
              <DashboardResultOverview analysis={dashboardCommercial} showFinancialMetrics={!isObserver} />
              <DashboardTrendSection
                selectedMetric={selectedMetric}
                chartRangeInMonths={chartRangeInMonths}
                displayedMonthlySeries={displayedMonthlySeries}
                latestMonthlyPoint={latestMonthlyPoint}
                previousMonthlyPoint={previousMonthlyPoint}
                highestMonthlyPoint={highestMonthlyPoint}
                averageMonthlyValue={averageMonthlyValue}
                onSelectedMetricChange={setSelectedMetric}
                onChartRangeChange={setChartRangeInMonths}
              />
              <DashboardCommercialSections
                analysis={dashboardCommercial}
                showFinancialMetrics={!isObserver}
                onNavigateToLead={handleNavigateToLead}
                onNavigateToStatus={handleLeadStatusSegmentClick}
                onNavigateToTab={onNavigateToTab}
              />
              <DashboardDistributionSection
                leadStatusData={leadStatusData}
                donutChartData={donutChartData}
                operadoraChartData={operadoraChartData}
                onLeadStatusSegmentClick={handleLeadStatusSegmentClick}
                onOperadoraSegmentClick={handleOperadoraSegmentClick}
              />
            </div>
          </details>
        )}

        {showSupportingAnalysis && (
          <div id="dashboard-supporting-analysis" className="kds-dashboard-overview">
            <DashboardOperationsOverview
              leads={dashboardScopedLeads}
              analysis={dashboardCommercial}
              agendaAvailable={!decisionSnapshotError}
              onOpenLeads={canViewLeads ? () => onNavigateToTab?.('leads') : undefined}
              onOpenEligible={canViewLeads ? () => onNavigateToTab?.('leads', { leadsStatusFilter: ['Contato Inicial'] }) : undefined}
              onOpenAgenda={canViewAgenda ? () => onNavigateToTab?.('agenda') : undefined}
              onOpenAutomation={hasConfigAreaAccess(role, getRoleModulePermission, 'automation') ? () => onNavigateToTab?.('automation-hub') : undefined}
            />
            <DashboardActivityCard
              title="Acompanhamento da operação"
              subtitle="Últimos registros da equipe no período."
              leads={canViewLeads ? filteredLeads : []}
              contracts={filteredContracts}
              canViewContracts={canViewContracts}
              onOpenLead={handleNavigateToLead}
              onOpenContract={handleNavigateToContract}
            />
            {!isObserver && calendarSnapshotError && (
              <Alert
                tone="warning"
                title="Calendário detalhado indisponível"
                action={(
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadCalendarSnapshot()}
                    loading={calendarSnapshotLoading}
                  >
                    Tentar novamente
                  </Button>
                )}
              >
                {calendarSnapshotError}
              </Alert>
            )}

            {!isObserver && adjustmentReminderSyncError && (
              <Alert
                tone="warning"
                title="Lembretes de reajuste não sincronizados"
                action={(
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setAdjustmentReminderSyncRetryToken((current) => current + 1)
                    }
                    loading={adjustmentReminderSyncLoading}
                  >
                    Tentar novamente
                  </Button>
                )}
              >
                O calendário continua disponível, mas alguns lembretes podem não ter sido gravados na Agenda.
              </Alert>
            )}

            {!isObserver && <details className="kds-dashboard-details">
              <DisclosureTrigger size="sm">Calendário de reajustes e aniversários</DisclosureTrigger>
              <DashboardEventsCalendar
                calendarMonth={calendarMonth}
                calendarMonthLabel={calendarMonthLabel}
                calendarMonthEventCount={calendarMonthEventCount}
                calendarEventsByDate={calendarEventsByDate}
                calendarView={calendarView}
                calendarViewEvents={calendarViewEvents}
                calendarViewLabel={calendarViewLabel}
                selectedCalendarKey={selectedCalendarKey}
                selectedCalendarDate={selectedCalendarDate}
                ageBands={ageBands}
                holderByContractId={holderByContractId}
                onCalendarMonthChange={setCalendarMonth}
                onCalendarViewChange={setCalendarView}
                onSelectedCalendarDateChange={setSelectedCalendarDate}
                onNavigateToContract={handleNavigateToContract}
                onNavigateToLead={handleNavigateToLead}
                onNavigateToAgenda={() => onNavigateToTab?.("agenda")}
                onCreateReminder={handleCreateReminderRequest}
              />
            </details>}
          </div>
        )}
        </TabPanel>
        {selectedContract && (
          <ContractDetails
            presentation="drawer"
            contract={selectedContract}
            onClose={() => setSelectedContract(null)}
            onUpdate={loadData}
          />
        )}

        {selectedLeadWithRelations && (
          <LeadDetails
            presentation="drawer"
            lead={selectedLeadWithRelations}
            onClose={() => setSelectedLead(null)}
            onUpdate={loadData}
            onEdit={(lead) => {
              setEditingLead(lead);
              setShowLeadForm(true);
            }}
          />
        )}

        {showLeadForm && (
          <LeadForm
            lead={editingLead}
            onClose={() => {
              setShowLeadForm(false);
              setEditingLead(null);
            }}
            onSave={(_lead) => {
              setShowLeadForm(false);
              setEditingLead(null);
              loadData();
            }}
          />
        )}
      </div>
    </PanelAdaptiveLoadingFrame>
  );
}
