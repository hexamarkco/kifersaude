import { Text, TextLink, Heading } from '../design-system';
import { useState, useEffect, useMemo, useCallback, useRef, type ReactNode } from "react";
import {
  Contract,
  ContractHolder,
  Dependent,
  ContractValueAdjustment,
  deleteContractDependent,
  deleteContractHolder,
  deleteContractInteraction,
  getContractDetailsSnapshot,
  saveContractInteraction,
  updateContractEligibleLives,
  formatContractEntityName,
  formatContractModalityLabel,
  formatContractPlanLabel,
  type ContractDocument,
} from "../features/contracts";
import type { Interaction } from "../features/activity";
import {
  ArrowLeft,
  User,
  Users,
  Plus,
  Edit,
  Trash2,
  MessageCircle,
  TrendingUp,
  TrendingDown,
  AlertCircle,
  RefreshCw,
  FileText,
  Eye,
} from "lucide-react";
import { useAuth } from "../contexts/AuthContext";
import { useConfig } from "../contexts/ConfigContext";
import HolderForm from "./HolderForm";
import ContractForm from "./ContractForm";
import DependentForm from "./DependentForm";
import {
  PageHeader,
  PageActions,
  DisclosureTrigger,
  Badge,
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Drawer,
  DrawerBody,
  TabPanel,
  Tabs,
  DialogFooter,
  DrawerHeader,
  Card,
  RecordActions,
  Field,
  LoadingState, RecordFieldsSkeleton,
  Surface,
  Textarea,
  type PanelTone,
  IconButton,
  FilterSelect,
} from "../design-system";
import { formatDateOnly } from "../lib/dateUtils";
import {
  normalizeOperadoraLabel,
  normalizeSentenceCase,
} from "../lib/textNormalization";
import { getContractBonusSummary } from "../lib/contractBonus";
import { getCommissionInstallmentSummary } from "../lib/contractCommission";
import {
  getContractSignupFeeValue,
  isAdesaoContract,
} from "../lib/contractSignupFee";
import { useConfirmationModal } from "../hooks/useConfirmationModal";
import { toast } from "../lib/toast";

const CONTRACT_DETAIL_TABS = [
  { id: 'overview', label: 'Resumo' },
  { id: 'beneficiaries', label: 'Beneficiários' },
  { id: 'financial', label: 'Financeiro' },
  { id: 'history', label: 'Histórico' },
  { id: 'documents', label: 'Documentos' },
] as const;
type ContractDetailTab = typeof CONTRACT_DETAIL_TABS[number]['id'];
const CONTRACT_DOCUMENT_TABS = [
  { id: 'documents', label: 'Documentos' },
  { id: 'images', label: 'Imagens' },
  { id: 'audio', label: 'Áudios' },
] as const;
type ContractDocumentTab = typeof CONTRACT_DOCUMENT_TABS[number]['id'];

const getDocumentTab = (name: string): ContractDocumentTab => {
  if (/\.(png|jpe?g|webp|gif|heic|bmp|tiff?)$/i.test(name)) return 'images';
  if (/\.(mp3|wav|ogg|opus|m4a|aac|flac|amr)$/i.test(name)) return 'audio';
  return 'documents';
};

const AGE_ADJUSTMENT_MILESTONES = [19, 24, 29, 34, 39, 44, 49, 54, 59];
const detailPanelClass = "kds-card kds-card-default";
const detailPanelMutedClass = "kds-card kds-card-muted";
const detailDividerClass =
  "mt-4 border-t border-[var(--border-subtle)] pt-4";
const detailTitleClass =
  "text-lg font-semibold text-[var(--text-primary)]";
const detailHeadingTextClass = "font-semibold text-[var(--text-primary)]";
const detailBodyTextClass = "text-sm text-[var(--text-secondary)]";
const detailBodyStrongClass =
  "text-sm font-medium text-[var(--text-secondary)]";
const detailMutedTextClass = "text-xs text-[var(--text-muted)]";
const detailLabelTextClass =
  "font-medium text-[var(--text-secondary)]";
const detailEmptyStateClass =
  "kds-card kds-card-muted border-dashed py-8 text-center";
const detailEmptyCompactClass =
  "kds-card kds-card-default border-dashed p-4 text-center text-sm text-[var(--text-muted)]";
const detailAccentLinkClass =
  "text-xs font-semibold text-[var(--brand-primary)] hover:text-[var(--brand-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";
const detailPanelSoftClass = "kds-card kds-card-muted";
const detailNestedPanelClass = "kds-card kds-card-default";
const detailSectionHeadingClass = `flex items-center gap-2 ${detailTitleClass}`;
const detailSectionIconClass = "h-5 w-5 text-[var(--brand-primary)]";
const detailMetricValueClass =
  "text-lg font-bold text-[var(--brand-primary)]";
const detailEmptyIconClass =
  "mx-auto mb-3 h-12 w-12 text-[var(--text-muted)]";

type ContractDetailsProps = {
  contract: Contract;
  presentation?: 'dialog' | 'page' | 'drawer';
  onClose: () => void;
  onUpdate: () => void;
  onDelete?: (contract: Contract) => void;
  onEdit?: (contract: Contract) => void;
  holderSectionAction?: ReactNode;
};

export default function ContractDetails({
  presentation = 'dialog',
  contract,
  onClose,
  onUpdate,
  onDelete,
  onEdit,
  holderSectionAction,
}: ContractDetailsProps) {
  const { role } = useAuth();
  const { getRoleModulePermission } = useConfig();
  const canEditContracts = getRoleModulePermission(role, "contracts").can_edit;
  const [holders, setHolders] = useState<ContractHolder[]>([]);
  const [dependents, setDependents] = useState<Dependent[]>([]);
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const [adjustments, setAdjustments] = useState<ContractValueAdjustment[]>([]);
  const [documents, setDocuments] = useState<ContractDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailTab, setDetailTab] = useState<ContractDetailTab>('overview');
  const [documentTab, setDocumentTab] = useState<ContractDocumentTab>('documents');
  const [loadError, setLoadError] = useState(false);
  const [documentsLoadError, setDocumentsLoadError] = useState(false);
  const [eligibleLivesUpdateError, setEligibleLivesUpdateError] = useState<string | null>(null);
  const [eligibleLivesRetryToken, setEligibleLivesRetryToken] = useState(0);
  const dataRequestIdRef = useRef(0);
  const eligibleLivesUpdateRequestIdRef = useRef(0);
  const [showHolderForm, setShowHolderForm] = useState(false);
  const [showDependentForm, setShowDependentForm] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const [editingDependent, setEditingDependent] = useState<Dependent | null>(
    null,
  );
  const [editingHolder, setEditingHolder] = useState<ContractHolder | null>(
    null,
  );
  const [selectedHolderId, setSelectedHolderId] = useState<string | null>(null);
  const [showInteractionForm, setShowInteractionForm] = useState(false);
  const [savingInteraction, setSavingInteraction] = useState(false);
  const savingInteractionRef = useRef(false);
  const initialInteractionData = {
    tipo: "Observacao",
    descricao: "",
    responsavel: "Luiza",
  };
  const [interactionData, setInteractionData] = useState(
    initialInteractionData,
  );
  const [editingInteraction, setEditingInteraction] =
    useState<Interaction | null>(null);
  const { requestConfirmation, ConfirmationDialog } = useConfirmationModal();

  const handleEditContract = () => {
    if (onEdit) {
      onEdit(contract);
      return;
    }

    setShowEditForm(true);
  };

  const commissionInstallments = Array.isArray(contract.comissao_parcelas)
    ? contract.comissao_parcelas
    : [];
  const commissionSummary = getCommissionInstallmentSummary(contract);

  const parseDate = (date?: string | null) => {
    if (!date) return null;
    const parsed = new Date(date);
    return isNaN(parsed.getTime()) ? null : parsed;
  };

  const getContractStartDate = () => {
    const start =
      parseDate(contract.data_inicio) || parseDate(contract.created_at);
    if (!start) return null;
    start.setHours(0, 0, 0, 0);
    return start;
  };

  const getFidelityEndDate = (monthValue?: string | null) => {
    if (!monthValue) return null;
    const [year, month] = monthValue.split("-").map(Number);
    if (!year || !month) return null;
    const endOfMonth = new Date(year, month, 0);
    endOfMonth.setHours(0, 0, 0, 0);
    return endOfMonth;
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const getNextAdjustmentDate = (monthNumber?: number | null) => {
    if (!monthNumber) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const contractStart = getContractStartDate();
    const currentYear = today.getFullYear();
    const adjustmentMonthIndex = monthNumber - 1;
    let nextDate = new Date(currentYear, adjustmentMonthIndex, 1);
    nextDate.setHours(0, 0, 0, 0);

    while (
      nextDate.getTime() <= today.getTime() ||
      (contractStart && nextDate.getTime() <= contractStart.getTime())
    ) {
      nextDate = new Date(nextDate.getFullYear() + 1, adjustmentMonthIndex, 1);
      nextDate.setHours(0, 0, 0, 0);
    }

    return nextDate;
  };

  const daysUntil = (date?: Date | null) => {
    if (!date) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = date.getTime() - today.getTime();
    return Math.round(diff / (1000 * 60 * 60 * 24));
  };

  const buildDatePill = (label: string, date?: Date | null) => {
    const remaining = daysUntil(date);
    if (remaining === null || !date) return null;

    const formattedDate = date.toLocaleDateString("pt-BR");
    const tone: PanelTone =
      remaining < 0
        ? "neutral"
        : remaining <= 7
          ? "danger"
          : remaining <= 15
            ? "warning"
            : "success";

    const suffix =
      remaining === 0
        ? "hoje"
        : remaining > 0
          ? `em ${remaining} dia${remaining === 1 ? "" : "s"}`
          : `ha ${Math.abs(remaining)} dia${Math.abs(remaining) === 1 ? "" : "s"}`;

    return (
      <Badge
        key={`${label}-${date}`}
        tone={tone}
        size="md"
        className="gap-2 font-medium"
      >
        <span className="font-semibold">{label}</span>
        <span>{formattedDate}</span>
        <span className="text-[11px] font-normal">{suffix}</span>
      </Badge>
    );
  };

  const getAgeAdjustmentAlerts = () => {
    const today = new Date();
    const currentMonth = today.getMonth();
    const currentYear = today.getFullYear();

    const holdersToAdjust = holders.filter((holder) => {
      const birthDate = parseDate(holder.data_nascimento);
      if (!birthDate) return false;

      const ageThisYear = currentYear - birthDate.getFullYear();
      return (
        birthDate.getMonth() === currentMonth &&
        AGE_ADJUSTMENT_MILESTONES.includes(ageThisYear)
      );
    });

    const dependentsToAdjust = dependents.filter((dependent) => {
      const birthDate = parseDate(dependent.data_nascimento);
      if (!birthDate) return false;

      const ageThisYear = currentYear - birthDate.getFullYear();
      return (
        birthDate.getMonth() === currentMonth &&
        AGE_ADJUSTMENT_MILESTONES.includes(ageThisYear)
      );
    });

    return [
      ...holdersToAdjust.map((holder) => ({
        id: holder.id,
        name: holder.nome_completo,
        role: "Titular",
      })),
      ...dependentsToAdjust.map((dependent) => ({
        id: dependent.id,
        name: dependent.nome_completo,
        role: dependent.relacao,
      })),
    ];
  };

  const ageAdjustmentAlerts = getAgeAdjustmentAlerts();

  const upcomingAgeAdjustments = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const windowEnd = new Date(today);
    windowEnd.setDate(windowEnd.getDate() + 120);

    const contractStart = getContractStartDate();

    const getNextMilestone = (birthDate: Date) => {
      for (const age of AGE_ADJUSTMENT_MILESTONES) {
        const targetDate = new Date(birthDate);
        targetDate.setFullYear(birthDate.getFullYear() + age);
        targetDate.setHours(0, 0, 0, 0);
        if (
          targetDate > today &&
          (!contractStart || targetDate > contractStart)
        ) {
          return { age, date: targetDate };
        }
      }
      return null;
    };

    const results: Array<{
      id: string;
      name: string;
      role: string;
      age: number;
      date: Date;
    }> = [];

    holders.forEach((holder) => {
      const birthDate = parseDate(holder.data_nascimento);
      if (!birthDate) return;
      const milestone = getNextMilestone(birthDate);
      if (!milestone) return;
      if (milestone.date <= windowEnd) {
        results.push({
          id: holder.id,
          name: holder.nome_completo,
          role: "Titular",
          age: milestone.age,
          date: milestone.date,
        });
      }
    });

    dependents.forEach((dependent) => {
      const birthDate = parseDate(dependent.data_nascimento);
      if (!birthDate) return;
      const milestone = getNextMilestone(birthDate);
      if (!milestone) return;
      if (milestone.date <= windowEnd) {
        results.push({
          id: dependent.id,
          name: dependent.nome_completo,
          role: dependent.relacao,
          age: milestone.age,
          date: milestone.date,
        });
      }
    });

    return results.sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [dependents, holders, parseDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadData = useCallback(async () => {
    const requestId = dataRequestIdRef.current + 1;
    dataRequestIdRef.current = requestId;
    setLoading(true);
    setLoadError(false);
    setDocumentsLoadError(false);

    try {
      const snapshot = await getContractDetailsSnapshot(contract.id);
      if (requestId !== dataRequestIdRef.current) {
        return;
      }

      setHolders(snapshot.holders);
      setSelectedHolderId(
        (current) => current || snapshot.holders[0]?.id || null,
      );
      setDependents(snapshot.dependents);
      setInteractions(snapshot.interactions);
      setAdjustments(snapshot.adjustments);

      if (snapshot.documentsError) {
        console.error("Erro ao carregar documentos:", snapshot.documentsError);
        setDocuments([]);
        setDocumentsLoadError(true);
      } else {
        setDocuments(snapshot.documents);
        setDocumentsLoadError(false);
      }
    } catch (error) {
      if (requestId === dataRequestIdRef.current) {
        console.error("Erro ao carregar dados:", error);
        setLoadError(true);
      }
    } finally {
      if (requestId === dataRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [contract.id]);

  useEffect(() => {
    void loadData();
    return () => {
      dataRequestIdRef.current += 1;
    };
  }, [loadData]);

  const calculateAdjustedValue = (baseValue: number): number => {
    let total = baseValue;
    adjustments.forEach((adj) => {
      if (adj.tipo === "acrescimo") {
        total += adj.valor;
      } else {
        total -= adj.valor;
      }
    });
    return total;
  };

  const totalLivesInRecords = holders.length + dependents.length;
  const bonusEligibleLivesFromRecords =
    totalLivesInRecords > 0
      ? holders.filter(
          (holder) =>
            holder.bonus_por_vida_aplicado ??
            contract.bonus_por_vida_aplicado ??
            true,
        ).length +
        dependents.filter(
          (dependent) =>
            dependent.bonus_por_vida_aplicado ??
            contract.bonus_por_vida_aplicado ??
            true,
        ).length
      : 0;
  const defaultBonusLives =
    totalLivesInRecords > 0
      ? bonusEligibleLivesFromRecords
      : contract.vidas || 1;
  const bonusSummary = getContractBonusSummary(contract, defaultBonusLives);
  const bonusEligibleLives = bonusSummary.eligibleLives;
  const bonusTotal = bonusSummary.total || null;
  const signupFeeValue = getContractSignupFeeValue(contract);
  const hasSignupFeeConfig =
    isAdesaoContract(contract.modalidade) &&
    (contract.taxa_adesao_tipo === "percentual_mensalidade" ||
      contract.taxa_adesao_tipo === "valor_fixo");

  const documentsByEntity = useMemo(() => {
    const map = new Map<string, ContractDocument[]>();
    documents.forEach((doc) => {
      const list = map.get(doc.entity_id) || [];
      list.push(doc);
      map.set(doc.entity_id, list);
    });
    return map;
  }, [documents]);

  const renderDocumentList = (entityId: string) => {
    const allDocs = documentsByEntity.get(entityId) || [];
    const docs = presentation === 'drawer' ? allDocs.filter((doc) => getDocumentTab(doc.nome_arquivo ?? '') === documentTab) : allDocs;
    if (docs.length === 0) {
      return <Text className={detailBodyTextClass}>{presentation === 'drawer' ? 'Nenhum arquivo desta categoria.' : 'Sem documentos enviados.'}</Text>;
    }

    return (
      <div className="space-y-2">
        {docs.map((doc) => (
          <div
            key={doc.id}
            className="kds-contract-document-row"
          >
            <span className="kds-contract-document-icon"><FileText aria-hidden="true" className="kds-control-icon" /></span>
            <div className="min-w-0 flex-1">
              <Text className={`${detailHeadingTextClass} truncate`}>
                {doc.tipo_documento}
              </Text>
              <Text className={`${detailMutedTextClass} truncate`}>
                {doc.nome_arquivo}
              </Text>
            </div>
            <TextLink
              href={doc.url_arquivo}
              target="_blank"
              rel="noreferrer"
              className={`${detailAccentLinkClass} inline-flex items-center gap-1`}
            >
              <Eye className="kds-control-icon" aria-hidden="true" /> Abrir
            </TextLink>
          </div>
        ))}
      </div>
    );
  };

  const formatDateTimeShort = (value: string | null | undefined) => {
    if (!value) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const contractTimeline = useMemo(() => {
    const events: Array<{
      id: string;
      label: string;
      date: Date;
      description?: string;
    }> = [];
    const createdAt = parseDate(contract.created_at);
    if (createdAt) {
      events.push({ id: "created", label: "Contrato criado", date: createdAt });
    }

    const startDate = parseDate(contract.data_inicio);
    if (startDate) {
      events.push({
        id: "start",
        label: "Início de vigência",
        date: startDate,
      });
    }

    const fidelityEnd = getFidelityEndDate(contract.data_renovacao);
    if (fidelityEnd) {
      events.push({
        id: "fidelity",
        label: "Fim da fidelidade",
        date: fidelityEnd,
      });
    }

    const adjustmentDate = getNextAdjustmentDate(contract.mes_reajuste);
    if (adjustmentDate) {
      events.push({
        id: "adjustment",
        label: "Próximo reajuste anual",
        date: adjustmentDate,
      });
    }

    const commissionDate = parseDate(contract.previsao_recebimento_comissao);
    if (commissionDate) {
      events.push({
        id: "commission",
        label: "Recebimento de comissão",
        date: commissionDate,
      });
    }

    const bonusDate = parseDate(contract.previsao_pagamento_bonificacao);
    if (bonusDate) {
      events.push({
        id: "bonus",
        label: "Pagamento de bonificação",
        date: bonusDate,
      });
    }

    return events.sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [contract, getNextAdjustmentDate]);

  const auditEvents = useMemo(() => {
    const events: Array<{
      id: string;
      label: string;
      date: string;
      description?: string;
    }> = [];
    if (contract.created_at) {
      events.push({
        id: "audit-created",
        label: "Contrato criado",
        date: contract.created_at,
      });
    }
    if (contract.updated_at) {
      events.push({
        id: "audit-updated",
        label: "Contrato atualizado",
        date: contract.updated_at,
      });
    }
    adjustments.forEach((adjustment) => {
      events.push({
        id: `audit-adjustment-${adjustment.id}`,
        label: `Ajuste de valor (${adjustment.tipo})`,
        date: adjustment.created_at,
        description: adjustment.motivo,
      });
    });
    interactions.forEach((interaction) => {
      events.push({
        id: `audit-interaction-${interaction.id}`,
        label: `Interação: ${interaction.tipo}`,
        date: interaction.data_interacao,
        description: interaction.descricao,
      });
    });
    return events.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
  }, [adjustments, contract.created_at, contract.updated_at, interactions]);

  useEffect(() => {
    const requestId = eligibleLivesUpdateRequestIdRef.current + 1;
    eligibleLivesUpdateRequestIdRef.current = requestId;

    if (!contract.bonus_por_vida_aplicado) {
      setEligibleLivesUpdateError(null);
      return;
    }

    if (bonusSummary.hasConfigurations) {
      if (contract.vidas_elegiveis_bonus === bonusSummary.eligibleLives) {
        setEligibleLivesUpdateError(null);
        return;
      }
    } else {
      if (totalLivesInRecords === 0) {
        setEligibleLivesUpdateError(null);
        return;
      }
      if (contract.vidas_elegiveis_bonus === bonusEligibleLivesFromRecords) {
        setEligibleLivesUpdateError(null);
        return;
      }
    }

    setEligibleLivesUpdateError(null);
    const updateEligibleLives = async () => {
      try {
        await updateContractEligibleLives(
          contract.id,
          bonusSummary.hasConfigurations
            ? bonusSummary.eligibleLives
            : bonusEligibleLivesFromRecords,
        );
        if (requestId !== eligibleLivesUpdateRequestIdRef.current) return;
        setEligibleLivesUpdateError(null);
        onUpdate();
      } catch (error) {
        console.error("Erro ao atualizar vidas elegiveis para bonus:", error);
        if (requestId === eligibleLivesUpdateRequestIdRef.current) {
          setEligibleLivesUpdateError(
            "Não foi possível atualizar as vidas elegíveis para o bônus. O total exibido pode estar desatualizado.",
          );
        }
      }
    };

    updateEligibleLives();

    return () => {
      eligibleLivesUpdateRequestIdRef.current += 1;
    };
  }, [
    bonusEligibleLivesFromRecords,
    bonusSummary.eligibleLives,
    bonusSummary.hasConfigurations,
    contract.bonus_por_vida_aplicado,
    contract.id,
    contract.vidas_elegiveis_bonus,
    eligibleLivesRetryToken,
    onUpdate,
    totalLivesInRecords,
  ]);

  const handleDeleteDependent = async (id: string) => {
    const confirmed = await requestConfirmation({
      title: "Remover dependente",
      dialogClassName: "kds-crm-dialog",
      description:
        "Deseja remover este dependente? Esta ação não pode ser desfeita.",
      confirmLabel: "Remover",
      cancelLabel: "Cancelar",
      tone: "danger",
    });
    if (!confirmed) return;

    try {
      await deleteContractDependent(id);
      void loadData();
    } catch (error) {
      console.error("Erro ao remover dependente:", error);
      toast.error("Não foi possível remover o dependente.");
    }
  };

  const handleDeleteHolder = async (holder: ContractHolder) => {
    const confirmed = await requestConfirmation({
      title: "Remover titular",
      dialogClassName: "kds-crm-dialog",
      description:
        "Deseja remover este titular? Dependentes e documentos vinculados também serão removidos. Esta ação não pode ser desfeita.",
      confirmLabel: "Remover",
      cancelLabel: "Cancelar",
      tone: "danger",
    });
    if (!confirmed) return;

    const holderDependentIds = dependents
      .filter((dependent) => dependent.holder_id === holder.id)
      .map((dependent) => dependent.id);
    const relatedEntityIds = [holder.id, ...holderDependentIds];

    try {
      await deleteContractHolder(holder.id, relatedEntityIds);

      setSelectedHolderId((current) =>
        current === holder.id
          ? holders.find((item) => item.id !== holder.id)?.id || null
          : current,
      );
      void loadData();
    } catch (error) {
      console.error("Erro ao remover titular:", error);
      toast.error("Não foi possível remover o titular.");
    }
  };

  const handleAddInteraction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingInteractionRef.current) return;

    savingInteractionRef.current = true;
    setSavingInteraction(true);

    try {
      await saveContractInteraction(
        contract.id,
        interactionData,
        editingInteraction?.id,
      );

      setInteractionData(initialInteractionData);
      setShowInteractionForm(false);
      setEditingInteraction(null);
      void loadData();
    } catch (error) {
      console.error("Erro ao adicionar interacao:", error);
      toast.error("Erro ao adicionar interação.");
    } finally {
      savingInteractionRef.current = false;
      setSavingInteraction(false);
    }
  };

  const handleEditInteraction = (interaction: Interaction) => {
    setEditingInteraction(interaction);
    setInteractionData({
      tipo: interaction.tipo,
      descricao: interaction.descricao,
      responsavel: interaction.responsavel,
    });
    setShowInteractionForm(true);
  };

  const handleDeleteInteraction = async (interactionId: string) => {
    const confirmed = await requestConfirmation({
      title: "Remover interação",
      dialogClassName: "kds-crm-dialog",
      description:
        "Deseja remover esta interação? Esta ação não pode ser desfeita.",
      confirmLabel: "Remover",
      cancelLabel: "Cancelar",
      tone: "danger",
    });

    if (!confirmed) return;

    try {
      await deleteContractInteraction(interactionId);
      void loadData();
    } catch (error) {
      console.error("Erro ao remover interacao:", error);
      toast.error("Erro ao remover interação.");
    }
  };

  const pendingContent = loading ? (
    <LoadingState label="Carregando dados do contrato" placeholder={<RecordFieldsSkeleton />} />
  ) : loadError ? (
    <Alert tone="danger" role="alert">
      <Text>Não foi possível carregar este contrato. Tente buscar as informações novamente.</Text>
      <Button variant="secondary" size="sm" onClick={() => void loadData()}><RefreshCw className="kds-control-icon" aria-hidden="true" />Tentar novamente</Button>
    </Alert>
  ) : null;

  const pageActions = canEditContracts ? (
    <PageActions
      primary={{ label: 'Editar contrato', icon: Edit, onClick: () => handleEditContract() }}
      destructive={onDelete ? {
        label: 'Excluir contrato',
        icon: Trash2,
        onClick: () => { void onDelete(contract); },
      } : undefined}
    />
  ) : null;

  if (presentation === 'drawer' && (loading || loadError)) return (
    <Drawer open onOpenChange={(open) => !open && onClose()} side="right" size="lg" aria-label="Detalhes do contrato" className="kds-crm-dialog kds-contract-details-drawer">
      <DrawerHeader onClose={onClose}>
        <div className="kds-dialog-eyebrow">Contratos</div>
        <DialogTitle>Detalhes do contrato</DialogTitle>
        <DialogDescription placement="visible" className={loading ? 'sr-only' : undefined}>
          {loading ? 'Buscando as informações mais recentes.' : `Contrato ${contract.codigo_contrato}`}
        </DialogDescription>
      </DrawerHeader>
      <DrawerBody className="space-y-4">
        {loading ? <LoadingState label="Carregando dados do contrato" placeholder={<RecordFieldsSkeleton />} /> : (
          <Alert tone="danger" role="alert" className="items-start">
            <div className="min-w-0 flex-1">
              <Text className="font-medium">Não foi possível carregar os dados atualizados deste contrato.</Text>
              <Text className="mt-1 text-sm">Os dados não foram considerados vazios. Tente novamente.</Text>
              <Button type="button" variant="secondary" size="sm" className="mt-3" onClick={() => void loadData()}>
                <RefreshCw className="kds-control-icon" aria-hidden="true" />
                Tentar novamente
              </Button>
            </div>
          </Alert>
        )}
      </DrawerBody>
    </Drawer>
  );

  if (pendingContent && presentation === 'page') return (
    <section className="kds-crm-detail kds-record-detail kds-detail-workspace" aria-busy={loading}>
      <Button variant="text" size="sm" className="kds-lead-form-back" onClick={onClose}><ArrowLeft className="kds-control-icon" aria-hidden="true" />Gestão de contratos</Button>
      <PageHeader eyebrow="Contratos" title={`Ficha do contrato ${contract.codigo_contrato}`} />
      {pendingContent}
    </section>
  );

  if (loading) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()} size="xl" className="kds-crm-dialog">
        <DialogHeader showCloseButton={false} className="sr-only">
          <DialogTitle>Carregando contrato</DialogTitle>
          <DialogDescription placement="visible">Aguarde enquanto reunimos os dados mais recentes.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-[260px]">
          <LoadingState label="Carregando dados do contrato" placeholder={<RecordFieldsSkeleton />} />
        </DialogBody>
      </Dialog>
    );
  }

  if (loadError) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()} size="xl" className="kds-crm-dialog">
        <DialogHeader onClose={onClose}>
          <DialogTitle>{contract.codigo_contrato}</DialogTitle>
          <DialogDescription placement="visible">Não foi possível carregar os dados atualizados do contrato.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-[260px]">
          <Alert tone="danger" role="alert" className="w-full max-w-xl items-start">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <Text className="font-medium">Não foi possível carregar este contrato.</Text>
                <Text className="mt-1 text-sm">Nenhum dado foi considerado vazio. Tente novamente para buscar as informações mais recentes.</Text>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-4"
                  onClick={() => void loadData()}
                >
                  <RefreshCw className="kds-control-icon" aria-hidden="true" />
                  Tentar novamente
                </Button>
              </div>
            </div>
          </Alert>
        </DialogBody>
      </Dialog>
    );
  }

  const isDrawer = presentation === 'drawer';
  const primaryHolder = holders[0];
  const modality = formatContractModalityLabel(contract.modalidade);
  const holderName = modality === 'MEI' || modality === 'CNPJ' ? primaryHolder?.nome_fantasia || primaryHolder?.razao_social || primaryHolder?.nome_completo : primaryHolder?.nome_completo;
  const displayName = formatContractEntityName(holderName ?? '') || contract.codigo_contrato;
  const detailStatusTone: PanelTone = ({ Ativo: 'success', Suspenso: 'danger', Cancelado: 'danger', 'Em análise': 'info', 'Documentos pendentes': 'warning', 'Aguardando assinatura': 'accent', 'Proposta enviada': 'accent', Emitido: 'info' } as Record<string, PanelTone>)[contract.status] ?? 'neutral';
  const overviewFields = [
    ['Operadora', normalizeOperadoraLabel(contract.operadora)],
    ['Plano', formatContractPlanLabel(contract.produto_plano)],
    ['Modalidade', formatContractModalityLabel(contract.modalidade)],
    ['Vidas', contract.vidas ?? holders.length + dependents.length],
    ['Mensalidade', contract.mensalidade_total == null ? null : contract.mensalidade_total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })],
    ['Início da vigência', contract.data_inicio ? formatDateOnly(contract.data_inicio) : null],
    ['Reajuste', contract.mes_reajuste && contract.mes_reajuste >= 1 && contract.mes_reajuste <= 12 ? new Date(2000, contract.mes_reajuste - 1, 1).toLocaleDateString('pt-BR', { month: 'long' }) : null],
    ['Responsável', formatContractEntityName(contract.responsavel)],
  ];
  const detailContent = (<>

      {presentation === 'dialog' && <div className="mb-4 flex items-center justify-end gap-2">
        {canEditContracts && (
          <Button
            onClick={handleEditContract}
            variant="secondary"
            size="sm"
          >
            Editar
          </Button>
        )}
        {canEditContracts && onDelete && (
          <Button
            onClick={() => onDelete(contract)}
            variant="danger"
            size="sm"
            type="button"
          >
            <Trash2 className="kds-control-icon" />
            <span className="hidden sm:inline">Excluir</span>
          </Button>
        )}
      </div>}

      <div className="kds-contract-detail-sections p-1">
        {isDrawer && <section className="kds-contract-detail-section" hidden={detailTab !== 'overview'} aria-label="Resumo do contrato">
          <div className="kds-detail-section-header items-center justify-between">
            <Heading level={4} className="kds-contract-detail-heading">Sobre o contrato</Heading>
            {canEditContracts && <Button variant="text" size="sm" onClick={handleEditContract}>Editar</Button>}
          </div>
          <dl className="kds-contract-overview-fields">
            {overviewFields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? 'Não informado'}</dd></div>)}
          </dl>
          {eligibleLivesUpdateError && <Alert tone="warning" title="Bônus por vida precisa de atualização." action={<Button variant="secondary" size="sm" onClick={() => setEligibleLivesRetryToken((current) => current + 1)}>Tentar novamente</Button>}>{eligibleLivesUpdateError}</Alert>}
          {contractTimeline.length > 0 && <div className="kds-contract-overview-events">
            <Heading level={4} className="kds-contract-detail-heading">Datas importantes</Heading>
            {contractTimeline.map((event) => <div key={event.id} className="kds-contract-event-row"><span>{event.label}</span><time>{event.date.toLocaleDateString('pt-BR')}</time></div>)}
          </div>}
        </section>}
        <div id={`contract-${contract.id}-summary`} hidden={isDrawer && detailTab !== 'financial'} className={`kds-contract-detail-section mb-6 ${detailPanelMutedClass} p-4`}>
          {eligibleLivesUpdateError ? (
            <Alert tone="warning" role="alert" className="mb-4 items-start">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <Text className="font-medium">Bônus por vida precisa de atualização.</Text>
                  <Text className="mt-1 text-sm">{eligibleLivesUpdateError}</Text>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    onClick={() => setEligibleLivesRetryToken((current) => current + 1)}
                  >
                    <RefreshCw className="kds-control-icon" aria-hidden="true" />
                    Tentar novamente
                  </Button>
                </div>
              </div>
            </Alert>
          ) : null}
          <div className="kds-detail-summary-grid grid grid-cols-2 gap-3 text-sm">
            <div>
              <span className={detailLabelTextClass}>Status</span>
              <span className={`ml-2 ${detailHeadingTextClass}`}>
                {normalizeSentenceCase(contract.status) ?? contract.status}
              </span>
            </div>
            <div>
              <span className={detailLabelTextClass}>Modalidade</span>
              <span className={`ml-2 ${detailHeadingTextClass}`}>
                {formatContractModalityLabel(contract.modalidade) ?? contract.modalidade}
              </span>
            </div>
            <div>
              <span className={detailLabelTextClass}>Responsável</span>
              <span className={`ml-2 ${detailHeadingTextClass}`}>
                {formatContractEntityName(contract.responsavel) ?? contract.responsavel}
              </span>
            </div>
            {contract.mensalidade_total && (
              <div>
                <span className={detailLabelTextClass}>Mensalidade</span>
                <span className={`ml-2 ${detailHeadingTextClass}`}>
                  R${" "}
                  {contract.mensalidade_total.toLocaleString("pt-BR", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </div>
            )}
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={`${detailPanelClass} p-3`}>
              <Text className={detailMutedTextClass}>Comissão prevista</Text>
              <Text className={detailTitleClass}>
                {contract.comissao_prevista
                  ? `R$ ${contract.comissao_prevista.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
                  : "Não informado"}
              </Text>
              {contract.previsao_recebimento_comissao && (
                <Text className={detailMutedTextClass}>
                  Previsto{" "}
                  {new Date(
                    contract.previsao_recebimento_comissao,
                  ).toLocaleDateString("pt-BR")}
                </Text>
              )}
            </div>
            <div className={`${detailPanelClass} p-3`}>
              <Text className={detailMutedTextClass}>Bônus total</Text>
              <Text className={detailTitleClass}>
                {bonusTotal
                  ? `R$ ${bonusTotal.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
                  : "Não aplicado"}
              </Text>
              {contract.previsao_pagamento_bonificacao && (
                <Text className={detailMutedTextClass}>
                  Previsto{" "}
                  {new Date(
                    contract.previsao_pagamento_bonificacao,
                  ).toLocaleDateString("pt-BR")}
                </Text>
              )}
            </div>
            <div className={`${detailPanelClass} p-3`}>
              <Text className={detailMutedTextClass}>Reajuste anual</Text>
              <Text className={detailTitleClass}>
                {getNextAdjustmentDate(contract.mes_reajuste)
                  ? getNextAdjustmentDate(
                      contract.mes_reajuste,
                    )?.toLocaleDateString("pt-BR")
                  : "Não definido"}
              </Text>
              <Text className={detailMutedTextClass}>
                Mês de reajuste{" "}
                {contract.mes_reajuste
                  ? String(contract.mes_reajuste).padStart(2, "0")
                  : "--"}
              </Text>
            </div>
          </div>

          {(contract.data_renovacao ||
            contract.previsao_recebimento_comissao ||
            contract.previsao_pagamento_bonificacao) && (
            <div className={detailDividerClass}>
              <div className={`${detailBodyStrongClass} mb-2`}>Datas-chave</div>
              <div className="flex flex-wrap gap-2">
                {buildDatePill(
                  "Fim da fidelidade",
                  getFidelityEndDate(contract.data_renovacao),
                )}
                {buildDatePill(
                  "Próximo reajuste anual",
                  getNextAdjustmentDate(contract.mes_reajuste),
                )}
                {buildDatePill(
                  "Prev. comissão",
                  parseDate(contract.previsao_recebimento_comissao),
                )}
                {buildDatePill(
                  "Prev. bonificação",
                  parseDate(contract.previsao_pagamento_bonificacao),
                )}
              </div>
            </div>
          )}

          {contractTimeline.length > 0 && (
            <div className={detailDividerClass}>
              <div className={`${detailBodyStrongClass} mb-2`}>
                Linha do tempo do contrato
              </div>
              <div className="space-y-2">
                {contractTimeline.map((event) => (
                  <div
                    key={event.id}
                    className={`${detailPanelClass} flex items-center justify-between px-3 py-2 text-sm`}
                  >
                    <div className={detailBodyStrongClass}>{event.label}</div>
                    <div className={detailMutedTextClass}>
                      {event.date.toLocaleDateString("pt-BR")}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(ageAdjustmentAlerts.length > 0 ||
            upcomingAgeAdjustments.length > 0) && (
            <div className={detailDividerClass}>
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--brand-primary)]">
                <AlertCircle className="h-4 w-4" />
                <span>Gestão de reajuste por idade</span>
              </div>
              {upcomingAgeAdjustments.length > 0 ? (
                <div className="mt-3 space-y-2">
                  {upcomingAgeAdjustments.map((person) => (
                    <Surface
                      key={`age-${person.id}`}
                      variant="warning"
                      padding="sm"
                      className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <span className={detailHeadingTextClass}>
                        {person.name} - {person.role} - {person.age} anos
                      </span>
                      <span className={detailBodyStrongClass}>
                        {person.date.toLocaleDateString("pt-BR")}
                      </span>
                    </Surface>
                  ))}
                </div>
              ) : (
                <Text className="mt-2 text-xs text-[var(--text-secondary)]">
                  Nenhum reajuste por idade previsto nos próximos 120 dias.
                </Text>
              )}
              <Text className="mt-2 text-xs text-[var(--text-secondary)]">
                Os planos reajustam por idade quando um titular ou dependente
                completa 19, 24, 29, 34, 39, 44, 49, 54 ou 59 anos.
              </Text>
            </div>
          )}

          {adjustments.length > 0 && contract.mensalidade_total && (
            <div className={detailDividerClass}>
              <div className={`${detailBodyStrongClass} mb-2`}>
                Ajustes de valor
              </div>
              <div className="space-y-2">
                {adjustments.map((adj) => {
                  const isIncrease = adj.tipo === "acrescimo";

                  return (
                    <Surface
                      key={adj.id}
                      variant={isIncrease ? "success" : "danger"}
                      padding="sm"
                      className="flex items-start gap-2 text-sm"
                    >
                      {isIncrease ? (
                        <TrendingUp className="mt-0.5 h-4 w-4 text-[var(--success-text)]" />
                      ) : (
                        <TrendingDown className="mt-0.5 h-4 w-4 text-[var(--danger-text)]" />
                      )}
                      <div className="flex-1">
                        <Badge tone={isIncrease ? "success" : "danger"} size="sm">
                          {isIncrease ? "+" : "-"} R${" "}
                          {adj.valor.toLocaleString("pt-BR", {
                            minimumFractionDigits: 2,
                          })}
                        </Badge>
                        <span className={`ml-2 ${detailBodyTextClass}`}>
                          {adj.motivo}
                        </span>
                      </div>
                    </Surface>
                  );
                })}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                <span className={detailLabelTextClass}>Mensalidade final</span>
                <span className={detailMetricValueClass}>
                  R${" "}
                  {calculateAdjustedValue(
                    contract.mensalidade_total,
                  ).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          )}

          {contract.comissao_multiplicador &&
            contract.comissao_multiplicador !== 2.8 && (
              <div className={detailDividerClass}>
                <Surface variant="warning" padding="sm" className="flex flex-wrap items-center gap-2">
                  <AlertCircle className="h-5 w-5 text-[var(--warning-text)]" />
                  <span className={detailBodyStrongClass}>
                    Multiplicador de comissão
                  </span>
                  <span className={detailMetricValueClass}>
                    {contract.comissao_multiplicador}x
                  </span>
                  <span className={detailMutedTextClass}>(padrão: 2.8x)</span>
                </Surface>
              </div>
            )}

          {contract.comissao_prevista && (
            <div className={detailDividerClass}>
              <div className="flex items-center justify-between">
                <span className={detailBodyStrongClass}>
                  Comissão prevista
                </span>
                <span className={detailMetricValueClass}>
                  R${" "}
                  {contract.comissao_prevista.toLocaleString("pt-BR", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </div>
              {contract.comissao_recebimento_adiantado === false ? (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <AlertCircle className="h-4 w-4 text-[var(--warning-text)]" />
                    <span>
                      Recebimento parcelado com percentuais e datas
                      personalizadas.
                    </span>
                  </div>
                  {commissionInstallments.length > 0 ? (
                    <Surface variant="warning" padding="sm" className="space-y-2">
                      {commissionSummary.installments.map((parcel, index) => (
                        <div
                          key={`parcel-${index}`}
                          className="flex flex-col gap-1 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="flex items-center gap-2">
                            <span className={detailHeadingTextClass}>
                              Parcela {index + 1}
                            </span>
                            <span>
                              R${" "}
                              {parcel.resolvedValue.toLocaleString("pt-BR", {
                                minimumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {parcel.data_pagamento && (
                              <span>
                                Pagamento{" "}
                                {formatDateOnly(parcel.data_pagamento)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-xs text-[var(--text-secondary)]">
                        <span className={detailHeadingTextClass}>Total</span>
                        <span className={detailHeadingTextClass}>
                          R${" "}
                          {commissionSummary.totalResolvedValue.toLocaleString(
                            "pt-BR",
                            {
                              minimumFractionDigits: 2,
                            },
                          )}
                        </span>
                      </div>
                    </Surface>
                  ) : (
                    <Text className={detailMutedTextClass}>
                      Defina os percentuais e datas para acompanhar o
                      recebimento parcelado desta comissão.
                    </Text>
                  )}
                </div>
              ) : contract.comissao_recebimento_adiantado ? (
                <Surface variant="success" padding="sm" className="mt-2 flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <TrendingUp className="h-4 w-4 text-[var(--success-text)]" />
                  <span>Recebimento adiantado previsto (pagamento único).</span>
                </Surface>
              ) : null}
            </div>
          )}

          {hasSignupFeeConfig && (
            <div className={detailDividerClass}>
              <Surface variant="warning" padding="sm">
                <div className="flex items-center justify-between">
                  <span className={detailBodyStrongClass}>Taxa de adesão</span>
                  <span className={detailMetricValueClass}>
                    R${" "}
                    {signupFeeValue.toLocaleString("pt-BR", {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>
                <div className="mt-2 text-xs text-[var(--text-secondary)]">
                  {contract.taxa_adesao_tipo === "percentual_mensalidade"
                    ? `Cobrada como ${contract.taxa_adesao_percentual || 0}% da mensalidade.`
                    : "Cobrada como valor fixo."}
                </div>
              </Surface>
            </div>
          )}

          {contract.bonus_por_vida_aplicado && bonusTotal && (
            <div className={detailDividerClass}>
              <Surface variant="strong" padding="sm">
                {bonusSummary.hasConfigurations ? (
                  <div className="mb-3 space-y-2">
                    {bonusSummary.configurations.map((item, index) => (
                      <Surface
                        key={item.id}
                        padding="none"
                        className="flex items-center justify-between px-3 py-2"
                      >
                        <span className={detailBodyTextClass}>
                          Faixa {index + 1}: {item.quantidade} vida(s)
                        </span>
                        <span className={detailHeadingTextClass}>
                          R${" "}
                          {item.valor.toLocaleString("pt-BR", {
                            minimumFractionDigits: 2,
                          })}
                        </span>
                      </Surface>
                    ))}
                  </div>
                ) : (
                  <div className="mb-2 flex items-center justify-between">
                    <span className={detailBodyStrongClass}>
                      Bônus por vida
                    </span>
                    <span className={detailMetricValueClass}>
                      R${" "}
                      {(bonusSummary.legacyValue || 0).toLocaleString("pt-BR", {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className={detailBodyTextClass}>Vidas elegíveis</span>
                  <span className={detailHeadingTextClass}>
                    {bonusEligibleLives}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className={detailMutedTextClass}>
                    Vidas no contrato:
                  </span>
                  <span className={detailBodyStrongClass}>
                    {contract.vidas || 1}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2">
                  <span className={detailBodyStrongClass}>Total do bônus</span>
                  <span className={detailMetricValueClass}>
                    R${" "}
                    {(bonusTotal || 0).toLocaleString("pt-BR", {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>
                {contract.previsao_pagamento_bonificacao && (
                  <div className="mt-2 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2">
                    <span className={detailBodyStrongClass}>
                      Pagamento previsto
                    </span>
                    <span className={detailHeadingTextClass}>
                      {new Date(
                        contract.previsao_pagamento_bonificacao,
                      ).toLocaleDateString("pt-BR")}
                    </span>
                  </div>
                )}
              </Surface>
              <Text className="mt-2 text-xs text-[var(--text-secondary)]">
                Pagamento por vida do contrato, previsto conforme a data de
                bonificação.
              </Text>
            </div>
          )}
        </div>

        <div id={`contract-${contract.id}-holders`} hidden={isDrawer && detailTab !== 'beneficiaries'} className="kds-contract-detail-section mb-6">
          <div className="kds-detail-section-header mb-4 items-center justify-between">
            <Heading level={4} className={detailSectionHeadingClass}>
              <User className={detailSectionIconClass} />
              <span>Titulares ({holders.length})</span>
            </Heading>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {holderSectionAction}
              {canEditContracts && (
                <Button
                  onClick={() => {
                    setEditingHolder(null);
                    setShowHolderForm(true);
                  }}
                  size="sm"
                >
                  <Plus className="kds-control-icon" />
                  <span>Adicionar titular</span>
                </Button>
              )}
            </div>
          </div>

          {holders.length > 0 ? (
            <div className="grid grid-cols-1 gap-3">
              {holders.map((holderItem) => (
                <div key={holderItem.id} className={`${detailPanelClass} p-4`}>
                  <div className="kds-detail-person-card flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <Heading level={5} className={`mb-3 ${detailHeadingTextClass}`}>
                        {holderItem.nome_completo}
                      </Heading>
                      <div
                        className={`kds-detail-data-fields grid grid-cols-2 gap-3 text-sm md:grid-cols-3 ${detailBodyTextClass}`}
                      >
                        <div>
                           <span className={detailLabelTextClass}>CPF</span>{" "}
                          {holderItem.cpf}
                        </div>
                        <div>
                           <span className={detailLabelTextClass}>
                             Data nasc.
                           </span>{" "}
                           {formatDateOnly(holderItem.data_nascimento)}
                        </div>
                        <div>
                             <span className={detailLabelTextClass}>
                             Telefone
                           </span>{" "}
                          {holderItem.telefone}
                        </div>
                        {holderItem.email && (
                          <div>
                            <span className={detailLabelTextClass}>
                              E-mail
                            </span>{" "}
                            {holderItem.email}
                          </div>
                        )}
                        {holderItem.cidade && (
                          <div>
                            <span className={detailLabelTextClass}>
                              Cidade
                            </span>{" "}
                            {holderItem.cidade}/{holderItem.estado}
                          </div>
                        )}
                        {holderItem.cnpj && (
                          <div>
                            <span className={detailLabelTextClass}>CNPJ</span>{" "}
                            {holderItem.cnpj}
                          </div>
                        )}
                      </div>
                    </div>
                    {canEditContracts && (
                      <div className="flex items-center gap-2">
                        <IconButton
                          onClick={() => {
                            setEditingHolder(holderItem);
                            setShowHolderForm(true);
                          }}
                           variant="secondary"
                          aria-label={`Editar titular ${holderItem.nome_completo}`}
                         size="md">
                          <Edit aria-hidden="true" />
                        </IconButton>
                        <IconButton
                          onClick={() => handleDeleteHolder(holderItem)}
                          variant="danger"
                          aria-label={`Remover titular ${holderItem.nome_completo}`}
                         size="md">
                          <Trash2 aria-hidden="true" />
                        </IconButton>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className={detailEmptyStateClass}>
              <User className={detailEmptyIconClass} />
              <Text className={`${detailBodyTextClass} mb-3`}>
                Nenhum titular cadastrado
              </Text>
            </div>
          )}
        </div>
        <div id={`contract-${contract.id}-dependents`} hidden={isDrawer && detailTab !== 'beneficiaries'} className="kds-contract-detail-section mb-6">
          <div className="kds-detail-section-header mb-4 items-center justify-between">
            <Heading level={4} className={detailSectionHeadingClass}>
              <Users className={detailSectionIconClass} />
              <span>Dependentes ({dependents.length})</span>
            </Heading>
          </div>

          {holders.length > 0 ? (
            <div className="space-y-4">
              {holders.map((holderItem) => {
                const holderDependents = dependents.filter(
                  (d) => d.holder_id === holderItem.id,
                );
                return (
                  <div key={holderItem.id} className={detailPanelClass}>
                    <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <Text className={detailBodyTextClass}>Titular</Text>
                        <Text className={detailHeadingTextClass}>
                          {holderItem.nome_completo}
                        </Text>
                      </div>
                      {canEditContracts && (
                        <Button
                          onClick={() => {
                            setSelectedHolderId(holderItem.id);
                            setEditingDependent(null);
                            setShowDependentForm(true);
                          }}
                          variant="secondary"
                          size="sm"
                        >
                          <Plus className="kds-control-icon" />
                          <span>Adicionar dependente</span>
                        </Button>
                      )}
                    </div>

                    <div className="space-y-3 p-4">
                      {holderDependents.length > 0 ? (
                        holderDependents.map((dependent) => (
                          <div
                            key={dependent.id}
                            className={`${detailNestedPanelClass} kds-detail-person-card flex items-start justify-between gap-4 p-3`}
                          >
                            <div className="flex-1">
                              <Heading level={5} className={`mb-1 ${detailHeadingTextClass}`}>
                                {dependent.nome_completo}
                              </Heading>
                              <div
                                className={`kds-detail-data-fields grid grid-cols-2 gap-3 text-sm md:grid-cols-3 ${detailBodyTextClass}`}
                              >
                                <div>
                                  <span className={detailLabelTextClass}>
                                     Relação
                                  </span>{" "}
                                  {dependent.relacao}
                                </div>
                                <div>
                                  <span className={detailLabelTextClass}>
                                    Data nasc.
                                  </span>{" "}
                                  {formatDateOnly(dependent.data_nascimento)}
                                </div>
                                {dependent.cpf && (
                                  <div>
                                    <span className={detailLabelTextClass}>
                                       CPF
                                    </span>{" "}
                                    {dependent.cpf}
                                  </div>
                                )}
                                {dependent.valor_individual && (
                                  <div>
                                    <span className={detailLabelTextClass}>
                                       Valor
                                    </span>{" "}
                                    R${" "}
                                    {dependent.valor_individual.toLocaleString(
                                      "pt-BR",
                                      { minimumFractionDigits: 2 },
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                            {canEditContracts && (
                              <div className="ml-4 flex items-center gap-2">
                                <IconButton
                                  onClick={() => {
                                    setEditingDependent(dependent);
                                    setSelectedHolderId(dependent.holder_id);
                                    setShowDependentForm(true);
                                  }}
                                  variant="secondary"
                                  aria-label={`Editar dependente ${dependent.nome_completo}`}
                                 size="md">
                                  <Edit aria-hidden="true" />
                                </IconButton>
                                <IconButton
                                  onClick={() =>
                                    handleDeleteDependent(dependent.id)
                                  }
                                  variant="danger"
                                  aria-label={`Remover dependente ${dependent.nome_completo}`}
                                 size="md">
                                  <Trash2 aria-hidden="true" />
                                </IconButton>
                              </div>
                            )}
                          </div>
                        ))
                      ) : (
                        <Text className={detailBodyTextClass}>
                          Nenhum dependente para este titular.
                        </Text>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={detailEmptyStateClass}>
              <Users className={detailEmptyIconClass} />
              <Text className={detailBodyTextClass}>
                Cadastre um titular para incluir dependentes.
              </Text>
            </div>
          )}
        </div>

        <div id={`contract-${contract.id}-documents`} hidden={isDrawer && detailTab !== 'documents'} className="kds-contract-detail-section mb-6">
          <div className="kds-detail-section-header mb-4 items-center justify-between">
            <Heading level={4} className={detailTitleClass}>Documentos</Heading>
            <span className={detailMutedTextClass}>
              {isDrawer ? documents.filter((doc) => getDocumentTab(doc.nome_arquivo ?? '') === documentTab).length : documents.length} arquivo(s)
            </span>
          </div>
          {isDrawer && <Tabs items={CONTRACT_DOCUMENT_TABS} value={documentTab} onChange={setDocumentTab} size="sm" className="kds-contract-document-tabs" ariaLabel="Categorias de arquivos" panelId={`contract-${contract.id}-document-view`} />}
          <TabPanel id={`contract-${contract.id}-document-view`} value={documentTab} hasTabs={isDrawer}>
          {documentsLoadError ? (
            <Alert tone="danger" role="alert" className="items-start">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <Text className="font-medium">Não foi possível carregar os documentos.</Text>
                  <Text className="mt-1 text-sm">Os documentos não foram considerados ausentes.</Text>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    onClick={() => void loadData()}
                  >
                    <RefreshCw className="kds-control-icon" aria-hidden="true" />
                    Tentar novamente
                  </Button>
                </div>
              </div>
            </Alert>
          ) : (
          <div className="space-y-4">
            {holders.map((holderItem) => (
              <div
                key={`docs-holder-${holderItem.id}`}
                className={`${detailPanelSoftClass} p-4`}
              >
                <Text className={`mb-2 ${detailBodyStrongClass}`}>
                  Titular: {holderItem.nome_completo}
                </Text>
                {renderDocumentList(holderItem.id)}
              </div>
            ))}
            {dependents.map((dependent) => (
              <div
                key={`docs-dependent-${dependent.id}`}
                className={`${detailPanelSoftClass} p-4`}
              >
                <Text className={`mb-2 ${detailBodyStrongClass}`}>
                  Dependente: {dependent.nome_completo}
                </Text>
                {renderDocumentList(dependent.id)}
              </div>
            ))}
            {holders.length === 0 && dependents.length === 0 && (
              <div className={detailEmptyCompactClass}>
                Cadastre um titular para começar a anexar documentos.
              </div>
            )}
          </div>
          )}
          </TabPanel>
        </div>

        <div id={`contract-${contract.id}-history`} hidden={isDrawer && detailTab !== 'history'} className="kds-contract-detail-section mb-6">
          <div className="kds-detail-section-header mb-4 items-center justify-between">
            <Heading level={4} className={detailTitleClass}>Auditoria</Heading>
            <span className={detailMutedTextClass}>
              {auditEvents.length} evento(s)
            </span>
          </div>
          {auditEvents.length === 0 ? (
            <div
              className={`${detailPanelSoftClass} p-6 text-sm text-[var(--text-muted)]`}
            >
              Nenhum evento de auditoria disponível.
            </div>
          ) : (
            <div className="space-y-2">
              {auditEvents.map((event) => (
                <div
                  key={event.id}
                  className={`${detailNestedPanelClass} flex items-start justify-between gap-3 px-3 py-2 text-sm`}
                >
                  <div className="min-w-0">
                    <Text className={detailBodyStrongClass}>{event.label}</Text>
                    {event.description && (
                      <Text className={`truncate ${detailMutedTextClass}`}>
                        {event.description}
                      </Text>
                    )}
                  </div>
                  <span className={`whitespace-nowrap ${detailMutedTextClass}`}>
                    {formatDateTimeShort(event.date) ?? ""}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div id={`contract-${contract.id}-interactions`} hidden={isDrawer && detailTab !== 'history'} className="kds-contract-detail-section mb-6">
          <div className="kds-detail-section-header mb-4 items-center justify-between">
            <Heading level={4} className={detailTitleClass}>Histórico de interações</Heading>
            {canEditContracts && (
              <Button
                onClick={() => {
                  setEditingInteraction(null);
                  setInteractionData(initialInteractionData);
                  setShowInteractionForm(!showInteractionForm);
                }}
                size="sm"
                disabled={savingInteraction}
              >
                <Plus className="kds-control-icon" />
                <span>Nova interação</span>
              </Button>
            )}
          </div>

          {showInteractionForm && (
            <Dialog open size="md" className="kds-crm-dialog kds-contract-interaction-dialog" onOpenChange={(open) => { if (!open && !savingInteraction) { setShowInteractionForm(false); setEditingInteraction(null); setInteractionData(initialInteractionData); } }}>
              <DialogHeader onClose={savingInteraction ? undefined : () => { setShowInteractionForm(false); setEditingInteraction(null); setInteractionData(initialInteractionData); }}>
                <div className="kds-dialog-eyebrow">Contratos</div>
                <DialogTitle>{editingInteraction ? 'Editar interação' : 'Interação do contrato'}</DialogTitle>
              </DialogHeader>
              <DialogBody>
              <form id="contract-interaction-form" onSubmit={handleAddInteraction}>
              <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Tipo de interação">
                  <FilterSelect
                    icon={MessageCircle}
                    value={interactionData.tipo}
                    disabled={savingInteraction}
                    onChange={(value) =>
                      setInteractionData({ ...interactionData, tipo: value })
                    }
                    placeholder="Tipo de interação"
                    includePlaceholderOption={false}
                    options={[
                      { value: "Ligacao", label: "Ligação" },
                      { value: "Mensagem", label: "Mensagem" },
                      { value: "E-mail", label: "E-mail" },
                      { value: "Reuniao", label: "Reunião" },
                      { value: "Observacao", label: "Observação" },
                    ]}
                  />
                </Field>
                <Field label="Responsável">
                  <FilterSelect
                    icon={User}
                    value={interactionData.responsavel}
                    disabled={savingInteraction}
                    onChange={(value) =>
                      setInteractionData({
                        ...interactionData,
                        responsavel: value,
                      })
                    }
                    placeholder="Responsável"
                    includePlaceholderOption={false}
                    options={[
                      { value: "Luiza", label: "Luiza" },
                      { value: "Nick", label: "Nick" },
                    ]}
                  />
                </Field>
              </div>
              <Field label="Descrição *" className="mb-4">
                <Textarea
                  required
                  value={interactionData.descricao}
                  disabled={savingInteraction}
                  onChange={(e) =>
                    setInteractionData({
                      ...interactionData,
                      descricao: e.target.value,
                    })
                  }
                  rows={3}
                  placeholder="Descreva o que foi tratado..."
                />
              </Field>
              </form>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  onClick={() => {
                    setShowInteractionForm(false);
                    setEditingInteraction(null);
                    setInteractionData(initialInteractionData);
                  }}
                  variant="ghost"
                  disabled={savingInteraction}
                >
                  Cancelar
                </Button>
                <Button type="submit" form="contract-interaction-form" loading={savingInteraction}>
                  {savingInteraction
                    ? "Salvando..."
                    : editingInteraction
                      ? "Salvar alterações"
                      : "Adicionar"}
                </Button>
              </DialogFooter>
            </Dialog>
          )}

          {interactions.length === 0 ? (
            <div className={detailEmptyStateClass}>
              <MessageCircle className={detailEmptyIconClass} />
              <Text className={detailBodyTextClass}>
                Nenhuma interação registrada
              </Text>
            </div>
          ) : (
            <div className="space-y-3">
              {interactions.map((interaction) => (
                <div
                  key={interaction.id}
                  className={`${detailNestedPanelClass} p-4`}
                >
                  <div className="mb-2 flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge tone="info" size="sm">
                        {interaction.tipo}
                      </Badge>
                      <span className={detailBodyTextClass}>
                        {interaction.responsavel}
                      </span>
                    </div>
                    <div
                      className={`flex flex-wrap items-center gap-3 text-sm ${detailMutedTextClass}`}
                    >
                      <span>
                        {new Date(
                          interaction.data_interacao,
                        ).toLocaleDateString("pt-BR")}{" "}
                        as{" "}
                        {new Date(
                          interaction.data_interacao,
                        ).toLocaleTimeString("pt-BR", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                      {canEditContracts && (
                        <div className="flex items-center gap-1">
                          <IconButton
                            onClick={() => handleEditInteraction(interaction)}
                          variant="secondary"
                            aria-label={`Editar interação de ${interaction.responsavel}`}
                           size="md">
                            <Edit aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            onClick={() =>
                              handleDeleteInteraction(interaction.id)
                            }
                            variant="danger"
                            aria-label={`Remover interação de ${interaction.responsavel}`}
                           size="md">
                            <Trash2 aria-hidden="true" />
                          </IconButton>
                        </div>
                      )}
                    </div>
                  </div>
                  <Text className={detailBodyStrongClass}>
                    {interaction.descricao}
                  </Text>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {showHolderForm && (
        <HolderForm
          key={editingHolder?.id ?? `holder-${contract.id}`}
          contractId={contract.id}
          modalidade={contract.modalidade}
          holder={editingHolder || undefined}
          bonusPorVidaDefault={contract.bonus_por_vida_aplicado ?? true}
          onClose={() => {
            setShowHolderForm(false);
            setEditingHolder(null);
          }}
          onSave={() => {
            setShowHolderForm(false);
            setEditingHolder(null);
            loadData();
            onUpdate();
          }}
        />
      )}

      {showDependentForm && (
        <DependentForm
          key={editingDependent?.id ?? `dependent-${selectedHolderId ?? contract.id}`}
          contractId={contract.id}
          holders={holders}
          dependent={editingDependent}
          selectedHolderId={selectedHolderId}
          bonusPorVidaDefault={contract.bonus_por_vida_aplicado ?? true}
          onClose={() => {
            setShowDependentForm(false);
            setEditingDependent(null);
            setSelectedHolderId(null);
          }}
          onSave={async () => {
            await loadData();
            const addAnother = await requestConfirmation({
              title: "Adicionar outro dependente?",
              dialogClassName: "kds-crm-dialog",
              description: "O dependente foi salvo. Deseja cadastrar outro dependente para este titular?",
              confirmLabel: "Adicionar outro",
              cancelLabel: "Concluir",
            });
            if (addAnother && selectedHolderId) {
              setEditingDependent(null);
            } else {
              setShowDependentForm(false);
              setEditingDependent(null);
              setSelectedHolderId(null);
            }
          }}
        />
      )}
      {showEditForm && (
        <ContractForm
          key={`contract-${contract.id}-${contract.updated_at}`}
          contract={contract}
          onClose={() => setShowEditForm(false)}
          onSave={() => {
            setShowEditForm(false);
            onUpdate();
          }}
        />
      )}
      {ConfirmationDialog}
</>);
  if (presentation === 'page' && showHolderForm) {
    return (
      <HolderForm
        presentation="page"
        key={editingHolder?.id ?? `holder-${contract.id}`}
        contractId={contract.id}
        modalidade={contract.modalidade}
        holder={editingHolder || undefined}
        bonusPorVidaDefault={contract.bonus_por_vida_aplicado ?? true}
        onClose={() => {
          setShowHolderForm(false);
          setEditingHolder(null);
        }}
        onSave={() => {
          setShowHolderForm(false);
          setEditingHolder(null);
          void loadData();
          onUpdate();
        }}
      />
    );
  }
  if (presentation === 'drawer') {
    const phone = holders[0]?.telefone?.replace(/\D/g, '') || '';
    const whatsappDigits = phone.length === 10 || phone.length === 11 ? `55${phone}` : phone.startsWith('55') && (phone.length === 12 || phone.length === 13) ? phone : '';
    return (
      <Drawer open onOpenChange={(open) => !open && onClose()} side="right" size="lg" aria-label="Detalhes do contrato" className="kds-crm-dialog kds-contract-details-drawer">
        <DrawerHeader onClose={onClose}>
          <div className="kds-dialog-eyebrow">Contratos</div>
          <DialogTitle>Detalhes do contrato</DialogTitle>
        </DrawerHeader>
        <div className="kds-contract-entity-summary">
          <div className="flex items-center justify-between gap-2">
            <Heading level={3} className="kds-contract-entity-title">{displayName}</Heading>
            {canEditContracts && <RecordActions actions={[
              { label: 'Editar contrato', icon: Edit, onClick: handleEditContract },
              ...(onDelete ? [{ label: 'Excluir contrato', icon: Trash2, onClick: () => onDelete(contract), destructive: true }] : []),
            ]} visibleCount={0} label="Ações do contrato" />}
          </div>
          <div className="flex items-center justify-between gap-2">
            <Text className="kds-contract-entity-code">{contract.codigo_contrato}</Text>
            <Badge tone={detailStatusTone} size="sm">{normalizeSentenceCase(contract.status) ?? contract.status}</Badge>
          </div>
          <div className="kds-contract-entity-actions">
            {whatsappDigits && <Button variant="secondary" size="sm" onClick={() => window.open(`https://wa.me/${whatsappDigits}`, '_blank', 'noopener,noreferrer')}><MessageCircle className="kds-control-icon" aria-hidden="true" />Conversar</Button>}
            {canEditContracts && <Button variant="secondary" size="sm" onClick={() => { setDetailTab('history'); setEditingInteraction(null); setInteractionData(initialInteractionData); setShowInteractionForm(true); }}><Plus className="kds-control-icon" aria-hidden="true" />Interação</Button>}
            <Button variant="secondary" size="sm" onClick={() => void loadData()}><RefreshCw className="kds-control-icon" aria-hidden="true" />Atualizar</Button>
          </div>
        </div>
        <Tabs items={CONTRACT_DETAIL_TABS} value={detailTab} onChange={setDetailTab} size="sm" className="kds-contract-detail-tabs" ariaLabel="Seções do contrato" panelId={`contract-${contract.id}-detail-view`} />
        <DrawerBody key={contract.id}>
          <TabPanel id={`contract-${contract.id}-detail-view`} value={detailTab} className="kds-contract-detail-content">{detailContent}</TabPanel>
        </DrawerBody>
      </Drawer>
    );
  }
  if (presentation === 'page') {
    const primaryHolder = holders[0];
    const primaryHolderName = primaryHolder
      ? primaryHolder.nome_fantasia || primaryHolder.razao_social || primaryHolder.nome_completo
      : contract.nome_fantasia || contract.razao_social || 'Não informado';
    const beneficiaries = [
      ...holders.map((holder) => ({
        id: `holder-${holder.id}`,
        name: holder.nome_fantasia || holder.razao_social || holder.nome_completo,
        description: 'Dados do titular',
      })),
      ...dependents.map((dependent) => ({
        id: `dependent-${dependent.id}`,
        name: dependent.nome_completo,
        description: dependent.relacao
          ? `Dados do dependente · ${dependent.relacao}`
          : 'Dados do dependente',
      })),
    ];

    return (
      <section className="kds-crm-detail kds-record-detail kds-detail-workspace kds-contract-detail-page">
        <Button variant="text" size="sm" className="kds-lead-form-back" onClick={onClose}>
          <ArrowLeft className="kds-control-icon" aria-hidden="true" />
          Gestão de contratos
        </Button>
        <PageHeader
          eyebrow="Kifer Saúde / Contratos"
          title="Ficha do contrato"
          description="Acompanhe as informações contratuais e os beneficiários vinculados."
          descriptionPlacement="visible"
          identity={<Badge tone="neutral" size="sm">{contract.codigo_contrato}</Badge>}
          actions={pageActions}
        />

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(20rem,0.9fr)]">
          <Card kind="base" padding="md" aria-labelledby="contract-page-data-title">
            <Heading id="contract-page-data-title" level={3} className={detailTitleClass}>
              Dados do contrato
            </Heading>
            <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-5 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className={detailMutedTextClass}>Titular</dt>
                <dd className={`mt-1 break-words ${detailHeadingTextClass}`}>{primaryHolderName}</dd>
              </div>
              <div className="min-w-0">
                <dt className={detailMutedTextClass}>Operadora</dt>
                <dd className={`mt-1 break-words ${detailHeadingTextClass}`}>{normalizeOperadoraLabel(contract.operadora) || 'Não informada'}</dd>
              </div>
              <div className="min-w-0">
                <dt className={detailMutedTextClass}>Plano</dt>
                <dd className={`mt-1 break-words ${detailHeadingTextClass}`}>{formatContractPlanLabel(contract.produto_plano) || 'Não informado'}</dd>
              </div>
              <div className="min-w-0">
                <dt className={detailMutedTextClass}>Modalidade</dt>
                <dd className={`mt-1 break-words ${detailHeadingTextClass}`}>{formatContractModalityLabel(contract.modalidade) || 'Não informada'}</dd>
              </div>
              <div className="min-w-0">
                <dt className={detailMutedTextClass}>Vigência</dt>
                <dd className={`mt-1 break-words ${detailHeadingTextClass}`}>{formatDateOnly(contract.data_inicio || contract.created_at) || 'Não informada'}</dd>
              </div>
              <div className="min-w-0">
                <dt className={detailMutedTextClass}>Status</dt>
                <dd className={`mt-1 break-words ${detailHeadingTextClass}`}>{normalizeSentenceCase(contract.status) ?? contract.status}</dd>
              </div>
            </dl>
          </Card>

          <Card kind="base" padding="md" aria-labelledby="contract-page-beneficiaries-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Heading id="contract-page-beneficiaries-title" level={3} className={detailTitleClass}>
                Beneficiários
              </Heading>
            </div>
            {beneficiaries.length > 0 ? (
              <ul className="mt-4 divide-y divide-[var(--border-subtle)]">
                {beneficiaries.map((beneficiary) => (
                  <li key={beneficiary.id} className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <Text className="break-words text-sm font-semibold text-[var(--text-primary)]">{beneficiary.name}</Text>
                      <Text className="mt-1 text-xs text-[var(--text-muted)]">{beneficiary.description}</Text>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Text className="mt-4 text-sm text-[var(--text-secondary)]">Nenhum beneficiário cadastrado.</Text>
            )}
          </Card>
        </div>

        <details open className="kds-contract-detail-expanded">
          <DisclosureTrigger size="md" className="w-full justify-between">
            Mais informações do contrato
          </DisclosureTrigger>
          <div className="mt-4">
            {detailContent}
          </div>
        </details>
      </section>
    );
  }
  return (<Dialog open onOpenChange={(open) => !open && onClose()} size="xl" className="kds-crm-dialog">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{contract.codigo_contrato}</DialogTitle>
        <DialogDescription placement="visible">{`${normalizeOperadoraLabel(contract.operadora)} - ${formatContractPlanLabel(contract.produto_plano) ?? contract.produto_plano}`}</DialogDescription>
      </DialogHeader>
<DialogBody>{detailContent}</DialogBody></Dialog>);
}
