import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CalendarClock, MessageSquare, Pencil, Plus, Repeat, RotateCcw, Search, Trash2, X } from 'lucide-react';

import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
  DateTimePicker,
  EmptyState,
  FieldLabel,
  IconButton,
  Input,
  LoadingState, RecordListSkeleton,
  PageContainer,
  PageHeader,
  SegmentedControl,
  TableCell,
  TableRow,
  TabPanel,
  Tabs,
  Text,
  type BadgeTone,
  type TabItem,
} from '../../../../design-system';
import { getPanelButtonClass } from '../../../../design-system/tokens';
import { toast } from '../../../../lib/toast';
import { formatDateTimeFullBR } from '../../../../lib/dateUtils';
import { commWhatsAppService, formatCommWhatsAppPhoneLabel } from '../data';
import type {
  CommWhatsAppScheduledMessage,
  CommWhatsAppScheduledMessageStatus,
  CommWhatsAppScheduledSequence,
  CommWhatsAppScheduledSequenceStatus,
  CommWhatsAppChat,
} from '../domain/types';
import { buildSavedContactNameMap, getSavedContactNameForPhone } from '../domain/contactLookup';
import { getScheduledContactDisplayName } from '../domain/scheduledContactPresentation';
import { KeyedActionLock } from './keyedActionLock';
import WhatsAppScheduleMessageModal from './WhatsAppScheduleMessageModal';
import ScheduledItemsSection from './ScheduledItemsSection';
import { getInboxConversationPath, getInboxSchedulesPath } from '../scheduledMessagesNavigation';

type WhatsAppScheduledMessagesScreenProps = {
  chatId?: string;
  originChatId?: string;
  conversation?: { chat: CommWhatsAppChat; name: string };
  retryConversation?: () => void;
  initialText?: string;
  onCreated?: () => void;
};

const STATUS_LABELS: Record<string, string> = {
  scheduled: 'Agendada',
  sending: 'Enviando...',
  sent: 'Enviada',
  failed: 'Falhou',
  cancelled: 'Cancelada',
  expired: 'Expirada',
};

const STATUS_BADGE_TONES: Record<CommWhatsAppScheduledMessageStatus, BadgeTone> = {
  scheduled: 'info',
  sending: 'warning',
  sent: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  expired: 'neutral',
};

const RECURRENCE_LABELS: Record<string, string> = {
  none: '',
  daily: 'Diário',
  weekly: 'Semanal',
  monthly: 'Mensal',
};

const SCHEDULED_MESSAGES_PAGE_SIZE = 100;

type ScheduledMessagesView = 'upcoming' | 'attention' | 'history' | 'all';
type ScheduledItemType = 'messages' | 'sequences';

const SCHEDULED_ITEM_TABS: TabItem<ScheduledItemType>[] = [
  { id: 'messages', label: 'Mensagens', icon: MessageSquare },
  { id: 'sequences', label: 'Sequências', icon: Repeat },
];

type ScheduledViewCounts = Record<ScheduledMessagesView, number>;

const EMPTY_VIEW_COUNTS: ScheduledViewCounts = {
  upcoming: 0,
  attention: 0,
  history: 0,
  all: 0,
};

function getSettledCount(result: PromiseSettledResult<number>): number {
  return result.status === 'fulfilled' ? result.value : 0;
}

const VIEW_STATUSES: Record<ScheduledMessagesView, readonly CommWhatsAppScheduledMessageStatus[]> = {
  upcoming: ['scheduled', 'sending'],
  attention: ['failed'],
  history: ['sent', 'cancelled', 'expired'],
  all: ['scheduled', 'sending', 'sent', 'failed', 'cancelled', 'expired'],
};

const SEQUENCE_STATUS_LABELS: Record<CommWhatsAppScheduledSequenceStatus, string> = {
  scheduled: 'Agendada',
  running: 'Executando',
  paused: 'Pausada',
  completed: 'Concluída',
  cancelled: 'Cancelada',
};

const SEQUENCE_STATUS_BADGE_TONES: Record<CommWhatsAppScheduledSequenceStatus, BadgeTone> = {
  scheduled: 'info',
  running: 'warning',
  paused: 'danger',
  completed: 'success',
  cancelled: 'neutral',
};

const VIEW_SEQUENCE_STATUSES: Record<ScheduledMessagesView, readonly CommWhatsAppScheduledSequenceStatus[]> = {
  upcoming: ['scheduled', 'running'],
  attention: ['paused'],
  history: ['completed', 'cancelled'],
  all: ['scheduled', 'running', 'paused', 'completed', 'cancelled'],
};

function normalizeSearchTerm(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR');
}

function getDateRangeBoundary(value: string, boundary: 'start' | 'end'): number {
  const time = new Date(`${value}T${boundary === 'start' ? '00:00:00.000' : '23:59:59.999'}`).getTime();
  return Number.isNaN(time) ? Number.NaN : time;
}

function getScheduleTimingLabel(value: string): string {
  const scheduledAt = new Date(value);
  if (Number.isNaN(scheduledAt.getTime())) return 'Data indisponível';

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const scheduledDay = new Date(scheduledAt);
  scheduledDay.setHours(0, 0, 0, 0);
  const differenceInDays = Math.round((scheduledDay.getTime() - today.getTime()) / 86_400_000);
  const time = scheduledAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  if (differenceInDays === 0) return `Hoje às ${time}`;
  if (differenceInDays === 1) return `Amanhã às ${time}`;
  if (differenceInDays === -1) return `Ontem às ${time}`;
  if (differenceInDays > 1) return `Em ${differenceInDays} dias, às ${time}`;
  return `Há ${Math.abs(differenceInDays)} dias, às ${time}`;
}

export default function WhatsAppScheduledMessagesScreen({
  chatId,
  originChatId,
  conversation,
  retryConversation,
  initialText,
  onCreated,
}: WhatsAppScheduledMessagesScreenProps) {
  const [messages, setMessages] = useState<CommWhatsAppScheduledMessage[]>([]);
  const [sequences, setSequences] = useState<CommWhatsAppScheduledSequence[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<'all' | ScheduledItemType | false>(false);
  const [activeActionIds, setActiveActionIds] = useState<Set<string>>(() => new Set());
  const [editingMessage, setEditingMessage] = useState<CommWhatsAppScheduledMessage | null>(null);
  const [editingSequence, setEditingSequence] = useState<CommWhatsAppScheduledSequence | null>(null);
  const [creating, setCreating] = useState(false);
  const [activeType, setActiveType] = useState<ScheduledItemType>('messages');
  const [activeView, setActiveView] = useState<ScheduledMessagesView>('upcoming');
  const [searchQuery, setSearchQuery] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [savedContactNamesByPhone, setSavedContactNamesByPhone] = useState<Map<string, string>>(() => new Map());
  const loadRequestIdRef = useRef(0);
  const countsRequestIdRef = useRef(0);
  const contactLookupRequestIdRef = useRef(0);
  const scheduledActionLockRef = useRef(new KeyedActionLock());

  const scheduleFilters = useMemo(() => ({ chatId }), [chatId]);

  const [messageViewCounts, setMessageViewCounts] = useState<ScheduledViewCounts>(EMPTY_VIEW_COUNTS);
  const [sequenceViewCounts, setSequenceViewCounts] = useState<ScheduledViewCounts>(EMPTY_VIEW_COUNTS);
  const [countsLoadError, setCountsLoadError] = useState(false);

  const loadMessages = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current;
    setLoading(true);
    setLoadError(false);
    // Do not keep rows from the previous contact/view visible while the new
    // request is in flight. A partial failure must never show stale
    // schedules as if they belonged to the current filters.
    setMessages([]);
    setSequences([]);
    try {
      const messageStatuses = activeView === 'all' ? undefined : VIEW_STATUSES[activeView];
      const sequenceStatuses = activeView === 'all' ? undefined : VIEW_SEQUENCE_STATUSES[activeView];
      const allMessagesPromise = (async () => {
        const allMessages: CommWhatsAppScheduledMessage[] = [];
        let offset = 0;

        while (true) {
          if (requestId !== loadRequestIdRef.current) {
            return allMessages;
          }

          const page = await commWhatsAppService.listScheduledMessages({
            ...scheduleFilters,
            statuses: messageStatuses,
            limit: SCHEDULED_MESSAGES_PAGE_SIZE,
            offset,
          });

          if (requestId !== loadRequestIdRef.current) {
            return allMessages;
          }

          allMessages.push(...page);

          if (page.length < SCHEDULED_MESSAGES_PAGE_SIZE) break;
          offset += page.length;
        }

        return allMessages;
      })();
      const sequencesPromise = (async () => {
        const allSequences: CommWhatsAppScheduledSequence[] = [];
        let offset = 0;

        while (true) {
          if (requestId !== loadRequestIdRef.current) {
            return allSequences;
          }

          const page = await commWhatsAppService.listScheduledSequences({
            ...scheduleFilters,
            statuses: sequenceStatuses,
            limit: SCHEDULED_MESSAGES_PAGE_SIZE,
            offset,
          });

          if (requestId !== loadRequestIdRef.current) {
            return allSequences;
          }

          allSequences.push(...page);

          if (page.length < SCHEDULED_MESSAGES_PAGE_SIZE) break;
          offset += page.length;
        }

        return allSequences;
      })();
      const [messagesResult, sequencesResult] = await Promise.allSettled([
        allMessagesPromise,
        sequencesPromise,
      ]);

      if (requestId !== loadRequestIdRef.current) {
        return;
      }

      const messagesLoaded = messagesResult.status === 'fulfilled';
      const sequencesLoaded = sequencesResult.status === 'fulfilled';

      if (messagesLoaded) {
        setMessages(messagesResult.value);
      }

      if (sequencesLoaded) {
        setSequences(sequencesResult.value);
      }

      if (!messagesLoaded && !sequencesLoaded) {
        console.error('[ScheduledMessages] error loading messages and sequences', {
          messages: messagesResult.reason,
          sequences: sequencesResult.reason,
        });
        setLoadError('all');
      } else if (!messagesLoaded || !sequencesLoaded) {
        console.warn('[ScheduledMessages] partial load', {
          messagesLoaded,
          sequencesLoaded,
          messages: messagesLoaded ? undefined : messagesResult.reason,
          sequences: sequencesLoaded ? undefined : sequencesResult.reason,
        });
        setLoadError(messagesLoaded ? 'sequences' : 'messages');
      } else {
        setLoadError(false);
      }
    } catch (error) {
      if (requestId === loadRequestIdRef.current) {
        console.error('[ScheduledMessages] error loading', error);
        setLoadError('all');
      }
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [activeView, scheduleFilters]);

  const loadViewCounts = useCallback(async () => {
    const requestId = ++countsRequestIdRef.current;
    setMessageViewCounts(EMPTY_VIEW_COUNTS);
    setSequenceViewCounts(EMPTY_VIEW_COUNTS);
    setCountsLoadError(false);

    try {
      const results = await Promise.allSettled([
        commWhatsAppService.countScheduledMessages({ ...scheduleFilters, statuses: VIEW_STATUSES.upcoming }),
        commWhatsAppService.countScheduledMessages({ ...scheduleFilters, statuses: VIEW_STATUSES.attention }),
        commWhatsAppService.countScheduledMessages({ ...scheduleFilters, statuses: VIEW_STATUSES.history }),
        commWhatsAppService.countScheduledSequences({ ...scheduleFilters, statuses: VIEW_SEQUENCE_STATUSES.upcoming }),
        commWhatsAppService.countScheduledSequences({ ...scheduleFilters, statuses: VIEW_SEQUENCE_STATUSES.attention }),
        commWhatsAppService.countScheduledSequences({ ...scheduleFilters, statuses: VIEW_SEQUENCE_STATUSES.history }),
      ]);

      if (requestId !== countsRequestIdRef.current) return;

      const [messageUpcoming, messageAttention, messageHistory, sequenceUpcoming, sequenceAttention, sequenceHistory] = results;
      const hasCountError = results.some((result) => result.status === 'rejected');

      setMessageViewCounts({
        upcoming: getSettledCount(messageUpcoming),
        attention: getSettledCount(messageAttention),
        history: getSettledCount(messageHistory),
        all: getSettledCount(messageUpcoming) + getSettledCount(messageAttention) + getSettledCount(messageHistory),
      });
      setSequenceViewCounts({
        upcoming: getSettledCount(sequenceUpcoming),
        attention: getSettledCount(sequenceAttention),
        history: getSettledCount(sequenceHistory),
        all: getSettledCount(sequenceUpcoming) + getSettledCount(sequenceAttention) + getSettledCount(sequenceHistory),
      });

      setCountsLoadError(hasCountError);
      if (hasCountError) {
        console.warn('[ScheduledMessages] algumas contagens não puderam ser atualizadas', results);
      }
    } catch (error) {
      if (requestId === countsRequestIdRef.current) {
        console.warn('[ScheduledMessages] error counting scheduled items', error);
        setCountsLoadError(true);
      }
    }
  }, [scheduleFilters]);

  useEffect(() => {
    void loadMessages();

    return () => {
      loadRequestIdRef.current += 1;
    };
  }, [loadMessages]);

  useEffect(() => {
    void loadViewCounts();

    return () => {
      countsRequestIdRef.current += 1;
    };
  }, [loadViewCounts]);

  const scheduledPhoneNumbers = useMemo(() => {
    const phoneNumbers = new Set<string>();
    const appendPhone = (value?: string | null) => {
      const normalized = String(value ?? '').trim();
      if (normalized) {
        phoneNumbers.add(normalized);
      }
    };

    messages.forEach((message) => {
      appendPhone(message.chat?.phone_digits || message.phone_digits);
      appendPhone(message.chat?.phone_number || message.phone_number);
    });
    sequences.forEach((sequence) => {
      appendPhone(sequence.chat?.phone_digits || sequence.phone_digits);
      appendPhone(sequence.chat?.phone_number || sequence.phone_number);
    });

    return Array.from(phoneNumbers);
  }, [messages, sequences]);

  useEffect(() => {
    if (scheduledPhoneNumbers.length === 0) {
      return;
    }

    const requestId = ++contactLookupRequestIdRef.current;
    let cancelled = false;
    const batches: string[][] = [];

    for (let index = 0; index < scheduledPhoneNumbers.length; index += 120) {
      batches.push(scheduledPhoneNumbers.slice(index, index + 120));
    }

    void Promise.all(batches.map((phoneNumbers) => commWhatsAppService.lookupSavedContactsByPhones({ phoneNumbers })))
      .then((contactsByBatch) => {
        if (cancelled || requestId !== contactLookupRequestIdRef.current) {
          return;
        }

        setSavedContactNamesByPhone(buildSavedContactNameMap(contactsByBatch.flat()));
      })
      .catch((error) => {
        if (!cancelled && requestId === contactLookupRequestIdRef.current) {
          console.warn('[ScheduledMessages] não foi possível atualizar nomes dos contatos', error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [scheduledPhoneNumbers]);

  const currentContactName = chatId ? conversation?.name : undefined;

  const resolveScheduledContactName = useCallback((scheduled: {
    chat?: { phone_number?: string | null; phone_digits?: string | null } | null;
    phone_number?: string | null;
    phone_digits?: string | null;
  }) => {
    const savedContactName = getSavedContactNameForPhone(
      scheduled.chat?.phone_digits
        || scheduled.chat?.phone_number
        || scheduled.phone_digits
        || scheduled.phone_number,
      savedContactNamesByPhone,
    );

    return savedContactName || currentContactName?.trim() || null;
  }, [currentContactName, savedContactNamesByPhone]);

  const getContactDisplayName = useCallback((scheduled: Parameters<typeof getScheduledContactDisplayName>[0]) => (
    getScheduledContactDisplayName(scheduled, resolveScheduledContactName(scheduled))
  ), [resolveScheduledContactName]);

  const refreshScheduledData = useCallback(async () => {
    await loadMessages();
    void loadViewCounts();
  }, [loadMessages, loadViewCounts]);

  const viewCounts = activeType === 'messages' ? messageViewCounts : sequenceViewCounts;

  const beginScheduledAction = useCallback((id: string) => {
    if (!scheduledActionLockRef.current.tryAcquire(id)) {
      return false;
    }

    setActiveActionIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
    return true;
  }, []);

  const endScheduledAction = useCallback((id: string) => {
    scheduledActionLockRef.current.release(id);
    setActiveActionIds((current) => {
      if (!current.has(id)) {
        return current;
      }

      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);

  const handleCancel = useCallback(async (id: string) => {
    if (!beginScheduledAction(id)) {
      return;
    }

    try {
      await commWhatsAppService.cancelScheduledMessage(id, 'Cancelado pelo usuário');
      toast.success('Mensagem agendada cancelada');
      await refreshScheduledData();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erro ao cancelar';
      toast.error(message);
    } finally {
      endScheduledAction(id);
    }
  }, [beginScheduledAction, endScheduledAction, refreshScheduledData]);

  const handleDelete = useCallback(async (id: string) => {
    if (!beginScheduledAction(id)) {
      return;
    }

    try {
      await commWhatsAppService.deleteScheduledMessage(id);
      toast.success('Mensagem agendada excluída');
      await refreshScheduledData();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erro ao excluir';
      toast.error(message);
    } finally {
      endScheduledAction(id);
    }
  }, [beginScheduledAction, endScheduledAction, refreshScheduledData]);

  const handleCancelSequence = useCallback(async (id: string) => {
    if (!beginScheduledAction(id)) {
      return;
    }

    try {
      await commWhatsAppService.cancelScheduledSequence(id, 'Cancelada pelo usuário');
      toast.success('Sequência cancelada');
      await refreshScheduledData();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erro ao cancelar sequência';
      toast.error(message);
    } finally {
      endScheduledAction(id);
    }
  }, [beginScheduledAction, endScheduledAction, refreshScheduledData]);

  const handleRetrySequence = useCallback(async (id: string) => {
    if (!beginScheduledAction(id)) {
      return;
    }

    try {
      await commWhatsAppService.retryScheduledSequence(id);
      toast.success('Sequência retomada');
      await refreshScheduledData();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erro ao retomar sequência';
      toast.error(message);
    } finally {
      endScheduledAction(id);
    }
  }, [beginScheduledAction, endScheduledAction, refreshScheduledData]);

  const viewTabs: TabItem<ScheduledMessagesView>[] = useMemo(() => [
    { id: 'upcoming', label: 'Próximas', badge: countsLoadError ? undefined : viewCounts.upcoming },
    { id: 'attention', label: 'Atenção', badge: countsLoadError ? undefined : viewCounts.attention },
    { id: 'history', label: 'Histórico', badge: countsLoadError ? undefined : viewCounts.history },
    { id: 'all', label: 'Todas', badge: countsLoadError ? undefined : viewCounts.all },
  ], [countsLoadError, viewCounts]);

  const visibleMessages = useMemo(() => {
    const normalizedQuery = normalizeSearchTerm(searchQuery.trim());
    const allowedStatuses = VIEW_STATUSES[activeView];
    const startDateTime = startDate ? getDateRangeBoundary(startDate, 'start') : null;
    const endDateTime = endDate ? getDateRangeBoundary(endDate, 'end') : null;

    return messages
      .filter((message) => {
        if (!allowedStatuses.includes(message.status)) return false;
        const scheduleTime = new Date(message.next_run_at ?? message.scheduled_at).getTime();
        if (startDateTime !== null && scheduleTime < startDateTime) return false;
        if (endDateTime !== null && scheduleTime > endDateTime) return false;
        if (!normalizedQuery) return true;

        return normalizeSearchTerm([
          message.text_content,
          getContactDisplayName(message),
          message.phone_number,
          message.phone_digits,
          message.label,
          STATUS_LABELS[message.status],
        ].filter(Boolean).join(' ')).includes(normalizedQuery);
      })
      .sort((first, second) => {
        const firstDate = new Date(first.next_run_at ?? first.scheduled_at).getTime();
        const secondDate = new Date(second.next_run_at ?? second.scheduled_at).getTime();
        return activeView === 'upcoming' ? firstDate - secondDate : secondDate - firstDate;
      });
  }, [activeView, endDate, getContactDisplayName, messages, searchQuery, startDate]);

  const visibleSequences = useMemo(() => {
    const normalizedQuery = normalizeSearchTerm(searchQuery.trim());
    const allowedStatuses = VIEW_SEQUENCE_STATUSES[activeView];
    const startDateTime = startDate ? getDateRangeBoundary(startDate, 'start') : null;
    const endDateTime = endDate ? getDateRangeBoundary(endDate, 'end') : null;

    return sequences
      .filter((sequence) => {
        if (!allowedStatuses.includes(sequence.status)) return false;
        const scheduleTime = new Date(sequence.scheduled_at).getTime();
        if (startDateTime !== null && scheduleTime < startDateTime) return false;
        if (endDateTime !== null && scheduleTime > endDateTime) return false;
        if (!normalizedQuery) return true;

        return normalizeSearchTerm([
          sequence.label,
          getContactDisplayName(sequence),
          sequence.phone_number,
          sequence.phone_digits,
          SEQUENCE_STATUS_LABELS[sequence.status],
        ].filter(Boolean).join(' ')).includes(normalizedQuery);
      })
      .sort((first, second) => {
        const firstDate = new Date(first.scheduled_at).getTime();
        const secondDate = new Date(second.scheduled_at).getTime();
        return activeView === 'upcoming' ? firstDate - secondDate : secondDate - firstDate;
      });
  }, [activeView, endDate, getContactDisplayName, searchQuery, sequences, startDate]);

  const hasListFilters = Boolean(searchQuery || startDate || endDate);
  const isSequenceView = activeType === 'sequences';
  const currentListFailed = loadError === 'all' || loadError === activeType;
  const activeTitle = isSequenceView ? 'Sequências' : 'Mensagens';
  const rowCount = isSequenceView ? visibleSequences.length : visibleMessages.length;
  const listKey = JSON.stringify([activeView, searchQuery, startDate, endDate]);
  const returnPath = getInboxConversationPath(originChatId ?? chatId);

  function handleCreated(mode: 'single' | 'sequence') {
    setCreating(false);
    setActiveType(mode === 'sequence' ? 'sequences' : 'messages');
    setActiveView('upcoming');
    setSearchQuery('');
    setStartDate('');
    setEndDate('');
    onCreated?.();
    if (activeView === 'upcoming') void refreshScheduledData();
    else void loadViewCounts();
  }

  return (
    <PageContainer size="wide" spacing="sm" className="whatsapp-scheduled-page">
      <PageHeader
        title="Agendamentos do WhatsApp"
        description={chatId
          ? (currentContactName ? `Conversa com ${currentContactName}` : 'Agendamentos desta conversa')
          : 'Acompanhe mensagens com horário marcado e sequências de follow-up.'}
        descriptionPlacement="visible"
        breadcrumbs={(
          <Link to={returnPath} className={getPanelButtonClass({ variant: 'ghost', size: 'sm' })}>
            <ArrowLeft className="kds-control-icon" aria-hidden="true" /> Voltar ao Inbox
          </Link>
        )}
        actions={(
          <>
            {chatId && (
              <Link to={getInboxSchedulesPath(originChatId ?? chatId)} aria-label="Ver todos os agendamentos" className={getPanelButtonClass({ variant: 'secondary', size: 'md' })}>
                Ver todos
              </Link>
            )}
            {conversation ? (
              <Button onClick={() => setCreating(true)}>
                <Plus className="kds-control-icon" aria-hidden="true" />
                {isSequenceView ? 'Nova sequência' : 'Agendar mensagem'}
              </Button>
            ) : !originChatId && !chatId ? (
              <Link to={returnPath} className={getPanelButtonClass({ variant: 'secondary', size: 'md' })}>
                Escolher conversa para agendar
              </Link>
            ) : null}
          </>
        )}
      />

      {retryConversation && (
        <Alert
          tone="warning"
          title="Não foi possível carregar os dados da conversa para criar um agendamento."
          action={<Button variant="secondary" size="sm" onClick={retryConversation}>Tentar novamente</Button>}
        >
          Você ainda pode consultar os envios já programados.
        </Alert>
      )}

      <div className="whatsapp-scheduled-workspace">
        <Tabs
          items={SCHEDULED_ITEM_TABS}
          value={activeType}
          onChange={setActiveType}
          ariaLabel="Tipo de agendamento"
          panelId="inbox-scheduled-items"
          className="whatsapp-scheduled-type-tabs"
        />

        <TabPanel id="inbox-scheduled-items" value={activeType} className="whatsapp-scheduled-view">
          <div className="whatsapp-scheduled-toolbar">
            <SegmentedControl
              items={viewTabs}
              value={activeView}
              onChange={setActiveView}
              size="sm"
              ariaLabel="Situação do agendamento"
              listClassName="whatsapp-scheduled-status-filters"
            />

            <div className="whatsapp-inbox-scheduled-filters">
              <div className="space-y-1">
                <FieldLabel htmlFor="scheduled-messages-search">Buscar</FieldLabel>
                <Input
                  id="scheduled-messages-search"
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  leftIcon={Search}
                  placeholder={isSequenceView ? 'Contato ou nome da sequência' : 'Contato, mensagem ou etiqueta'}
                />
              </div>
              <div className="space-y-1">
                <FieldLabel htmlFor="scheduled-messages-start-date">De</FieldLabel>
                <DateTimePicker
                  id="scheduled-messages-start-date"
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  max={endDate || undefined}
                  placeholder="Selecionar"
                />
              </div>
              <div className="space-y-1">
                <FieldLabel htmlFor="scheduled-messages-end-date">Até</FieldLabel>
                <DateTimePicker
                  id="scheduled-messages-end-date"
                  type="date"
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                  min={startDate || undefined}
                  placeholder="Selecionar"
                />
              </div>
              {hasListFilters && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSearchQuery('');
                    setStartDate('');
                    setEndDate('');
                  }}
                >
                  Limpar filtros
                </Button>
              )}
            </div>
          </div>

          <div className="whatsapp-scheduled-results" aria-busy={loading}>
            {countsLoadError && !currentListFailed && (
              <Alert
                tone="warning"
                action={<Button variant="secondary" size="sm" onClick={() => void loadViewCounts()}>Atualizar totais</Button>}
              >
                Os totais por situação estão indisponíveis.
              </Alert>
            )}
            {loading ? (
              <LoadingState label="Carregando agendamentos" placeholder={<RecordListSkeleton />} />
            ) : currentListFailed ? (
              <Alert
                tone="danger"
                title={isSequenceView ? 'Não foi possível carregar as sequências.' : 'Não foi possível carregar as mensagens.'}
                action={(
                  <Button variant="secondary" size="sm" onClick={() => void refreshScheduledData()}>
                    <RotateCcw className="kds-control-icon" aria-hidden="true" /> Tentar novamente
                  </Button>
                )}
              >
                Confira sua conexão e tente carregar a lista novamente.
              </Alert>
            ) : rowCount === 0 ? (
              <EmptyState
                icon={isSequenceView ? <Repeat aria-hidden="true" /> : <CalendarClock aria-hidden="true" />}
                title={hasListFilters
                  ? 'Nenhum resultado para estes filtros'
                  : isSequenceView ? 'Nenhuma sequência nesta situação' : 'Nenhuma mensagem nesta situação'}
                description={hasListFilters
                  ? 'Ajuste a busca ou o período para encontrar outros agendamentos.'
                  : 'Escolha outra situação para consultar os demais agendamentos.'}
              />
            ) : isSequenceView ? (
              <ScheduledItemsSection
                key={`${activeType}:${listKey}`}
                title={activeTitle}
                contentLabel="Sequência"
                dateLabel="Início programado"
                items={visibleSequences}
                renderItem={(sequence) => (
                  <ScheduledSequenceItem
                    key={sequence.id}
                    sequence={sequence}
                    currentContactName={resolveScheduledContactName(sequence)}
                    cancelling={activeActionIds.has(sequence.id)}
                    onEdit={() => setEditingSequence(sequence)}
                    onCancel={() => void handleCancelSequence(sequence.id)}
                    onRetry={() => void handleRetrySequence(sequence.id)}
                  />
                )}
              />
            ) : (
              <ScheduledItemsSection
                key={`${activeType}:${listKey}`}
                title={activeTitle}
                contentLabel="Mensagem"
                dateLabel={activeView === 'upcoming' ? 'Próximo envio' : 'Data programada'}
                items={visibleMessages}
                renderItem={(message) => (
                  <ScheduledMessageItem
                    key={message.id}
                    message={message}
                    currentContactName={resolveScheduledContactName(message)}
                    cancelling={activeActionIds.has(message.id)}
                    onEdit={() => setEditingMessage(message)}
                    onCancel={() => void handleCancel(message.id)}
                    onDelete={() => void handleDelete(message.id)}
                  />
                )}
              />
            )}
          </div>
        </TabPanel>
      </div>

      {creating && conversation && (
        <WhatsAppScheduleMessageModal
          isOpen
          onClose={() => setCreating(false)}
          channelId={conversation.chat.channel_id}
          chatId={conversation.chat.id}
          phoneDigits={conversation.chat.phone_digits}
          contactDisplayName={conversation.name}
          leadId={conversation.chat.lead_id}
          initialText={initialText}
          initialMode={isSequenceView ? 'sequence' : 'single'}
          onScheduled={handleCreated}
        />
      )}

      {editingMessage ? (
        <WhatsAppScheduleMessageModal
          key={editingMessage.id}
          isOpen
          onClose={() => setEditingMessage(null)}
          channelId={editingMessage.channel_id}
          chatId={editingMessage.chat_id}
          phoneDigits={editingMessage.phone_digits}
          contactDisplayName={resolveScheduledContactName(editingMessage)}
          leadId={editingMessage.lead_id}
          contractId={editingMessage.contract_id}
          scheduledMessage={editingMessage}
          onScheduled={() => {
            setEditingMessage(null);
            void refreshScheduledData();
          }}
        />
      ) : null}

      {editingSequence ? (
        <WhatsAppScheduleMessageModal
          key={editingSequence.id}
          isOpen
          onClose={() => setEditingSequence(null)}
          channelId={editingSequence.channel_id}
          chatId={editingSequence.chat_id}
          phoneDigits={editingSequence.phone_digits}
          contactDisplayName={resolveScheduledContactName(editingSequence)}
          leadId={editingSequence.lead_id}
          contractId={editingSequence.contract_id}
          scheduledSequence={editingSequence}
          onScheduled={() => {
            setEditingSequence(null);
            void refreshScheduledData();
          }}
        />
      ) : null}
    </PageContainer>
  );
}

type ScheduledMessageItemProps = {
  message: CommWhatsAppScheduledMessage;
  currentContactName?: string | null;
  cancelling: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onDelete: () => void;
};

function ScheduledMessageItem({ message, currentContactName, cancelling, onEdit, onCancel, onDelete }: ScheduledMessageItemProps) {
  const isActive = message.status === 'scheduled' || message.status === 'failed';
  const scheduledAt = message.next_run_at ?? message.scheduled_at;
  const contactDisplayName = getScheduledContactDisplayName(message, currentContactName);

  return (
    <ScheduledRow
      contactDisplayName={contactDisplayName}
      phone={message.phone_digits}
      summary={message.text_content ?? 'Mensagem com mídia'}
      detail={[message.label, RECURRENCE_LABELS[message.recurrence]].filter(Boolean).join(' · ')}
      error={message.error_message}
      scheduledAt={scheduledAt}
      status={<Badge tone={STATUS_BADGE_TONES[message.status]} size="sm">{STATUS_LABELS[message.status] ?? message.status}</Badge>}
      actions={isActive && <ButtonGroup size="sm" aria-label="Ações da mensagem agendada">
        {message.status === 'scheduled' && <>
          <IconButton size="sm" onClick={onEdit} disabled={cancelling} aria-label="Editar mensagem agendada" title="Editar mensagem agendada"><Pencil className="kds-control-icon" /></IconButton>
          <IconButton size="sm" loading={cancelling} onClick={onCancel} disabled={cancelling} aria-label="Cancelar agendamento" title="Cancelar agendamento"><X className="kds-control-icon" /></IconButton>
        </>}
        {message.status === 'failed' && <IconButton size="sm" loading={cancelling} onClick={onDelete} disabled={cancelling} aria-label="Excluir mensagem" title="Excluir mensagem"><Trash2 className="kds-control-icon" /></IconButton>}
      </ButtonGroup>}
    />
  );
}

type ScheduledSequenceItemProps = {
  sequence: CommWhatsAppScheduledSequence;
  currentContactName?: string | null;
  cancelling: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onRetry: () => void;
};

function ScheduledSequenceItem({ sequence, currentContactName, cancelling, onEdit, onCancel, onRetry }: ScheduledSequenceItemProps) {
  const canCancel = sequence.status === 'scheduled' || sequence.status === 'running' || sequence.status === 'paused';
  const canRetry = sequence.status === 'paused';
  const stepCount = sequence.steps?.length;
  const canEdit = sequence.status === 'scheduled'
    && sequence.current_step_index === 0
    && Boolean(stepCount)
    && sequence.steps?.every((step) => step.status === 'pending' && step.actions.every((action) => action.status === 'pending'));
  const contactDisplayName = getScheduledContactDisplayName(sequence, currentContactName);

  return (
    <ScheduledRow
      contactDisplayName={contactDisplayName}
      phone={sequence.phone_digits}
      summary={sequence.label || 'Sequência de mensagens'}
      detail={`Etapa ${sequence.current_step_index + 1}${stepCount ? ` de ${stepCount}` : ''}`}
      error={sequence.last_error}
      scheduledAt={sequence.scheduled_at}
      status={<Badge tone={SEQUENCE_STATUS_BADGE_TONES[sequence.status]} size="sm">{SEQUENCE_STATUS_LABELS[sequence.status]}</Badge>}
      actions={(canCancel || canRetry) && <ButtonGroup size="sm" aria-label="Ações da sequência agendada">
        {canEdit && <IconButton size="sm" onClick={onEdit} disabled={cancelling} aria-label="Editar sequência agendada" title="Editar sequência agendada"><Pencil className="kds-control-icon" /></IconButton>}
        {canRetry && <IconButton size="sm" loading={cancelling} onClick={onRetry} disabled={cancelling} aria-label="Retomar sequência" title="Retomar sequência"><RotateCcw className="kds-control-icon" /></IconButton>}
        {canCancel && <IconButton size="sm" loading={cancelling} onClick={onCancel} disabled={cancelling} aria-label="Cancelar sequência" title="Cancelar sequência"><X className="kds-control-icon" /></IconButton>}
      </ButtonGroup>}
    />
  );
}

type ScheduledRowProps = {
  contactDisplayName?: string | null;
  phone: string;
  summary: string;
  detail: string;
  error?: string | null;
  scheduledAt: string;
  status: ReactNode;
  actions: ReactNode;
};

function ScheduledRow({ contactDisplayName, phone, summary, detail, error, scheduledAt, status, actions }: ScheduledRowProps) {
  const phoneLabel = formatCommWhatsAppPhoneLabel(phone);
  return (
    <TableRow className="whatsapp-inbox-scheduled-item">
      <TableCell>
        <Text weight="semibold">{contactDisplayName || phoneLabel}</Text>
        {contactDisplayName && contactDisplayName !== phoneLabel && <Text size="sm" tone="muted">{phoneLabel}</Text>}
      </TableCell>
      <TableCell>
        <Text className="whatsapp-inbox-scheduled-text">{summary}</Text>
        {detail && <Text size="sm" tone="muted">{detail}</Text>}
        {error && <Text size="sm" tone="danger">{error}</Text>}
      </TableCell>
      <TableCell>
        <Text size="sm" weight="medium">{getScheduleTimingLabel(scheduledAt)}</Text>
        <Text size="sm" tone="muted">{formatDateTimeFullBR(scheduledAt)}</Text>
      </TableCell>
      <TableCell>{status}</TableCell>
      <TableCell align="right">{actions}</TableCell>
    </TableRow>
  );
}
