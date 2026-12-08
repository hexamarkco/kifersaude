import {
  getSupabaseErrorMessage,
  isSupabaseFunctionFetchError,
  supabase,
  supabaseFunctionsUrl,
  waitForSupabaseSession,
} from '../../../../infrastructure/supabase';
import type { Contract } from '../../../contracts';
import { loadInboxConversations } from '../domain/inboxExport';
import type {
  CommWhatsAppChannel,
  CommWhatsAppChat,
  CommWhatsAppGroupContext,
  CommWhatsAppMessage,
  CommWhatsAppPhoneContact,
  CommWhatsAppPresenceStatus,
  CommWhatsAppScheduledMessage,
  CommWhatsAppScheduledSequence,
  CommWhatsAppScheduledSequenceAction,
  CommWhatsAppScheduledSequenceStep,
} from '../domain/types';
import { canSearchWhatsAppMessages } from '../domain/messageSearch';
import { normalizeInboxSearchText } from '../domain/messagePresentation';
import { resolveWhatsAppGroupDisplayName } from '../domain/chatPresentation';
import { applyCanonicalSavedContactNames, collectPhoneLookupKeys, mergeSavedContactPages, selectPreferredSavedContacts } from '../domain/contactLookup';
import { pollForCompletedFollowUp } from './commWhatsAppFollowUpRecovery';
import { createLocalMediaPreviewCache } from './localMediaPreviewCache';
import { createMediaObjectUrlFailureCache } from './mediaObjectUrlFailureCache';

export { formatCommWhatsAppPhoneLabel } from '../domain/phonePresentation';

const SCHEDULED_MEDIA_BUCKET = 'comm-whatsapp-scheduled-media';
const SCHEDULED_MEDIA_URL_PREFIX = `storage://${SCHEDULED_MEDIA_BUCKET}/`;
const MAX_SCHEDULED_MEDIA_BYTES = 20 * 1024 * 1024;
const SCHEDULED_READ_RETRY_DELAYS_MS = [250, 750] as const;
const INBOX_CHAT_LIST_RETRY_DELAYS_MS = [100, 300] as const;
const SCHEDULED_MEDIA_MIME_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'video/mp4', 'video/webm', 'video/quicktime',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4',
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'text/csv',
]);

const SCHEDULED_CHAT_SELECT = 'chat:comm_whatsapp_chats!left(display_name,phone_number,phone_digits,saved_contact_name,push_name,lead_id,is_group)';
const SCHEDULED_MESSAGE_SELECT = [
  'id',
  'channel_id',
  'chat_id',
  SCHEDULED_CHAT_SELECT,
  'phone_digits',
  'phone_number',
  'display_name',
  'message_type',
  'text_content',
  'media_url',
  'media_mime_type',
  'media_file_name',
  'scheduled_at',
  'recurrence',
  'recurrence_config',
  'next_run_at',
  'recurrence_ends_at',
  'cancel_on_inbound_message',
  'status',
  'error_message',
  'lead_id',
  'contract_id',
  'label',
].join(',');
const SCHEDULED_MESSAGE_FALLBACK_SELECT = SCHEDULED_MESSAGE_SELECT
  .replace(`${SCHEDULED_CHAT_SELECT},`, '');

function isRetryableScheduledReadError(error: unknown): boolean {
  const candidate = error && typeof error === 'object'
    ? error as {
      code?: unknown;
      message?: unknown;
      name?: unknown;
      status?: unknown;
      context?: unknown;
    }
    : null;
  const context = candidate?.context && typeof candidate.context === 'object'
    ? candidate.context as { message?: unknown; status?: unknown }
    : null;
  const status = Number(candidate?.status ?? context?.status);
  const code = String(candidate?.code ?? '').toLowerCase();
  const name = String(candidate?.name ?? '').toLowerCase();
  const message = String(candidate?.message ?? context?.message ?? error ?? '').toLowerCase();

  if ([408, 425, 429].includes(status) || (status >= 500 && status <= 599)) {
    return true;
  }

  if (code === '57014' || name === 'aborterror') {
    return true;
  }

  return [
    'falha de rede ao conectar com o supabase',
    'tempo limite atingido',
    'tempo limite',
    'timed out',
    'timeout',
    'failed to fetch',
    'networkerror',
    'network error',
    'network request failed',
    'fetch failed',
    'temporarily unavailable',
    'service unavailable',
    'bad gateway',
    'gateway timeout',
    'connection reset',
    'connection refused',
    'econnreset',
    'etimedout',
    'socket hang up',
    'aborted',
  ].some((fragment) => message.includes(fragment));
}

function isScheduledNestedSelectError(error: unknown): boolean {
  const candidate = error && typeof error === 'object'
    ? error as { code?: unknown; message?: unknown; status?: unknown }
    : null;
  const status = Number(candidate?.status);
  const code = String(candidate?.code ?? '').toUpperCase();
  const message = String(candidate?.message ?? error ?? '').toLowerCase();

  if (status !== 400 && !code.startsWith('PGRST2')) {
    return false;
  }

  return [
    'column',
    'relationship',
    'schema cache',
    'embedded',
    'could not find',
    'does not exist',
    'failed to parse',
  ].some((fragment) => message.includes(fragment));
}

async function executeScheduledRead<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt <= SCHEDULED_READ_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const retryDelayMs = SCHEDULED_READ_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs === undefined || !isRetryableScheduledReadError(error)) {
        throw error;
      }

      await new Promise<void>((resolve) => window.setTimeout(resolve, retryDelayMs));
    }
  }

  throw new Error('Não foi possível concluir a leitura dos agendamentos.');
}

function isRetryableInboxChatListError(error: unknown): boolean {
  const candidate = error && typeof error === 'object'
    ? error as { code?: unknown; status?: unknown; message?: unknown; context?: unknown }
    : null;
  const status = typeof candidate?.status === 'number'
    ? candidate.status
    : candidate?.context && typeof candidate.context === 'object' && 'status' in candidate.context
      ? Number((candidate.context as { status?: unknown }).status)
      : null;
  const code = typeof candidate?.code === 'string' ? candidate.code.toLowerCase() : '';
  const message = String(candidate?.message ?? error ?? '').toLowerCase();

  if (typeof status === 'number' && status >= 500 && status <= 599) {
    return true;
  }

  if (code === '57014' || code.startsWith('08')) {
    return true;
  }

  return [
    'canceling statement',
    'statement timeout',
    'timeout',
    'failed to fetch',
    'networkerror',
    'network error',
    'fetch failed',
  ].some((fragment) => message.includes(fragment));
}

async function executeInboxChatListRpc(
  rpcName: 'comm_whatsapp_list_chats_with_presence' | 'comm_whatsapp_list_chats_with_groups',
  args: never,
  options: { signal?: AbortSignal; retry?: boolean } = {},
) {
  const retryDelays = options.retry === false ? [] : INBOX_CHAT_LIST_RETRY_DELAYS_MS;
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    options.signal?.throwIfAborted();
    const retryDelayMs = retryDelays[attempt];

    try {
      const query = supabase.rpc(rpcName as never, args);
      const result = await (options.signal ? query.abortSignal(options.signal) : query);
      if (!result.error) {
        return result;
      }

      if (retryDelayMs === undefined || !isRetryableInboxChatListError(result.error)) {
        return result;
      }
    } catch (error) {
      // The custom Supabase fetch turns network timeouts into rejected
      // promises, so they do not arrive in `result.error`. Keep these
      // transient failures on the same retry path as RPC errors.
      if (retryDelayMs === undefined || !isRetryableInboxChatListError(error)) {
        throw error;
      }
    }

    await new Promise<void>((resolve) => window.setTimeout(resolve, retryDelayMs));
  }

  throw new Error('Não foi possível concluir a leitura das conversas do WhatsApp.');
}

const SCHEDULED_SEQUENCE_SELECT = [
  'id',
  'channel_id',
  'chat_id',
  SCHEDULED_CHAT_SELECT,
  'phone_digits',
  'phone_number',
  'display_name',
  'lead_id',
  'contract_id',
  'reminder_id',
  'label',
  'status',
  'scheduled_at',
  'current_step_index',
  'cancel_on_inbound_message',
  'last_error',
  'paused_at',
  'cancelled_at',
  'completed_at',
  'created_at',
  'updated_at',
  'steps:comm_whatsapp_scheduled_sequence_steps(id,step_index,delay_seconds,due_at,reminder_id,message_type,text_content,media_url,media_mime_type,media_file_name,status,last_error,actions:comm_whatsapp_scheduled_sequence_actions(id,action_index,action_type,config,status,error_message))',
].join(',');
const SCHEDULED_SEQUENCE_FALLBACK_SELECT = SCHEDULED_SEQUENCE_SELECT
  .replace(`${SCHEDULED_CHAT_SELECT},`, '');

const SAVED_CONTACT_CACHE_SELECT = [
  'id',
  'channel_id',
  'contact_id',
  'phone_number',
  'phone_digits',
  'display_name',
  'short_name',
  'push_name',
  'saved',
  'manual_override',
  'manual_override_name',
  'last_synced_at',
  'created_at',
  'updated_at',
].join(',');

const lookupSavedContactsFromCache = async (phoneNumbers: string[]) => {
  const phoneKeys = Array.from(new Set(
    phoneNumbers.flatMap((phoneNumber) => collectPhoneLookupKeys(phoneNumber)),
  )).slice(0, 500);

  if (phoneKeys.length === 0) {
    return {
      contacts: [] as CommWhatsAppPhoneContact[],
      error: null,
    };
  }

  const { data, error } = await supabase
    .from('comm_whatsapp_phone_contacts_cache')
    .select(SAVED_CONTACT_CACHE_SELECT)
    .eq('saved', true)
    .in('phone_digits', phoneKeys)
    .order('manual_override', { ascending: false })
    .order('updated_at', { ascending: false })
    .order('id', { ascending: true })
    .limit(500)
    .overrideTypes<CommWhatsAppPhoneContact[]>();

  if (error) {
    console.warn('[WhatsAppInbox] consulta canônica do cache de contatos indisponível', error);
    return {
      contacts: [] as CommWhatsAppPhoneContact[],
      error,
    };
  }

  return {
    contacts: data ?? [],
    error: null,
  };
};

type ScheduledMediaUpload = {
  url: string;
  type: 'image' | 'video' | 'document' | 'audio';
  mimeType: string;
  filename: string;
  sizeBytes: number;
};

export type CreateScheduledSequenceInput = {
  channelId: string;
  chatId?: string | null;
  phoneDigits: string;
  scheduledAt: string;
  leadId?: string | null;
  contractId?: string | null;
  reminderId?: string | null;
  label?: string | null;
  cancelOnInboundMessage?: boolean;
  steps: Array<{
    delaySeconds: number;
    reminderId?: string | null;
    message?: {
      messageType: string;
      textContent?: string | null;
      mediaUrl?: string | null;
      mediaMimeType?: string | null;
      mediaFileName?: string | null;
    } | null;
    actions: Array<{
      actionType: string;
      config: Record<string, unknown>;
    }>;
  }>;
};

type UpdateScheduledSequenceInput = Pick<
  CreateScheduledSequenceInput,
  'scheduledAt' | 'label' | 'cancelOnInboundMessage' | 'steps'
>;

type ScheduledSequenceRow = Omit<CommWhatsAppScheduledSequence, 'steps'> & {
  steps?: Array<{
    id: string;
    step_index: number;
    delay_seconds: number;
    due_at: string | null;
    reminder_id: string | null;
    message_type: CommWhatsAppScheduledSequenceStep['messageType'];
    text_content: string | null;
    media_url: string | null;
    media_mime_type: string | null;
    media_file_name: string | null;
    status: CommWhatsAppScheduledSequenceStep['status'];
    last_error: string | null;
    actions?: Array<{
      id: string;
      action_index: number;
      action_type: CommWhatsAppScheduledSequenceAction['actionType'];
      config: Record<string, unknown>;
      status: CommWhatsAppScheduledSequenceAction['status'];
      error_message: string | null;
    }>;
  }>;
};

function serializeScheduledSequenceSteps(steps: CreateScheduledSequenceInput['steps']) {
  return steps.map((step) => ({
    delay_seconds: Math.max(0, Math.floor(step.delaySeconds || 0)),
    reminder_id: step.reminderId ?? null,
    message: step.message
      ? {
          message_type: step.message.messageType,
          text_content: step.message.textContent ?? null,
          media_url: step.message.mediaUrl ?? null,
          media_mime_type: step.message.mediaMimeType ?? null,
          media_file_name: step.message.mediaFileName ?? null,
        }
      : null,
    actions: step.actions.map((action) => ({
      type: action.actionType,
      ...action.config,
    })),
  }));
}

function mapScheduledSequenceRow(row: ScheduledSequenceRow): CommWhatsAppScheduledSequence {
  const { steps, ...sequence } = row;
  return {
    ...sequence,
    steps: steps
      ?.map((step) => ({
        id: step.id,
        stepIndex: step.step_index,
        delaySeconds: step.delay_seconds,
        dueAt: step.due_at,
        reminderId: step.reminder_id,
        messageType: step.message_type,
        textContent: step.text_content,
        mediaUrl: step.media_url,
        mediaMimeType: step.media_mime_type,
        mediaFileName: step.media_file_name,
        status: step.status,
        lastError: step.last_error,
        actions: (step.actions ?? [])
          .map((action) => ({
            id: action.id,
            actionIndex: action.action_index,
            actionType: action.action_type,
            config: action.config,
            status: action.status,
            errorMessage: action.error_message,
          }))
          .sort((left, right) => left.actionIndex - right.actionIndex),
      }))
      .sort((left, right) => left.stepIndex - right.stepIndex),
  };
}

function scheduledMediaUploadDescriptor(file: File): Omit<ScheduledMediaUpload, 'url' | 'sizeBytes' | 'filename'> {
  const declaredMimeType = file.type.trim().toLowerCase();
  const extension = file.name.split('.').pop()?.trim().toLowerCase() ?? '';
  const inferredMimeType = new Map([
    ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp'], ['gif', 'image/gif'],
    ['mp4', 'video/mp4'], ['mov', 'video/quicktime'], ['webm', 'video/webm'],
    ['mp3', 'audio/mpeg'], ['ogg', 'audio/ogg'], ['wav', 'audio/wav'], ['m4a', 'audio/mp4'],
    ['pdf', 'application/pdf'], ['doc', 'application/msword'], ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['xls', 'application/vnd.ms-excel'], ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['txt', 'text/plain'], ['csv', 'text/csv'],
  ]).get(extension) ?? '';
  const mimeType = SCHEDULED_MEDIA_MIME_TYPES.has(declaredMimeType) ? declaredMimeType : inferredMimeType;
  if (!SCHEDULED_MEDIA_MIME_TYPES.has(mimeType)) {
    throw new Error('Formato não suportado. Anexe imagem, vídeo, áudio, PDF ou documento Office.');
  }
  if (mimeType.startsWith('image/')) return { type: 'image', mimeType };
  if (mimeType.startsWith('video/')) return { type: 'video', mimeType };
  if (mimeType.startsWith('audio/')) return { type: 'audio', mimeType };
  return { type: 'document', mimeType };
}

export type CommWhatsAppOperationalState = {
  channel: CommWhatsAppChannel | null;
  configEnabled: boolean;
};

export type CommWhatsAppDashboardRecentChat = {
  id: string;
  displayName: string;
  phoneNumber: string;
  leadId?: string | null;
  leadStatus?: string | null;
  unreadCount: number;
  manualUnread: boolean;
  isArchived: boolean;
  isMuted: boolean;
  isPinned: boolean;
  lastMessageAt?: string | null;
  lastMessageDirection?: string | null;
  lastMessageStatus?: string | null;
  lastMessageText?: string | null;
};

export type CommWhatsAppDashboardMetrics = {
  generatedAt?: string | null;
  channel: Pick<
    CommWhatsAppChannel,
    | 'id'
    | 'name'
    | 'enabled'
    | 'connection_status'
    | 'health_status'
    | 'phone_number'
    | 'connected_user_name'
    | 'last_health_check_at'
    | 'last_webhook_received_at'
    | 'last_error'
    | 'updated_at'
  > | null;
  chatMetrics: {
    totalChats: number;
    activeChats: number;
    archivedChats: number;
    unreadChats: number;
    unreadMessages: number;
    linkedLeadChats: number;
    activeUnlinkedChats: number;
    pinnedChats: number;
    mutedChats: number;
    staleUnreadChats: number;
    oldestUnreadAt?: string | null;
    lastInboundAt?: string | null;
    lastOutboundAt?: string | null;
  };
  messageMetrics: {
    messages24h: number;
    inbound24h: number;
    outbound24h: number;
    pendingOutbound: number;
    failedOutbound24h: number;
  };
  reminderMetrics: {
    overdueReminders: number;
    upcomingReminders24h: number;
  };
  recentChats: CommWhatsAppDashboardRecentChat[];
};

export type CommWhatsAppMarkChatReadResult = {
  id: string;
  unreadCount: number;
  lastReadAt?: string | null;
};

export type CommWhatsAppFollowUpIntensity = 'leve' | 'moderada' | 'direta' | 'ultima_tentativa';

type ListChatsParams = {
  signal?: AbortSignal;
  search?: string;
  activityFilter?: 'all' | 'unread';
  leadFilter?: 'all' | 'with_lead' | 'without_lead';
  savedFilter?: 'all' | 'saved' | 'unsaved';
  archivedFilter?: 'all' | 'active' | 'archived';
  leadStatusFilters?: string[];
  leadResponsavelFilters?: string[];
  onlyUnread?: boolean;
  limit?: number;
  offset?: number;
};

type MessageCursor = {
  messageAt: string;
  id: string;
};

type ListMessagesPageParams = {
  limit?: number;
  before?: MessageCursor | null;
};

type SearchMessagesParams = {
  signal?: AbortSignal;
  search: string;
  chatIds?: string[];
  archivedFilter?: 'all' | 'active' | 'archived';
  limit?: number;
};

type CommWhatsAppSendResult = {
  messageId: string | null;
  status: string;
  duplicate?: boolean;
};

export type CommWhatsAppMediaType = 'all' | 'image' | 'video' | 'document' | 'audio' | 'link';

type ListChatMediaPageParams = ListMessagesPageParams & {
  mediaType?: CommWhatsAppMediaType;
};

type CommWhatsAppSendResponsePayload = {
  messageId?: string | null;
  status?: string;
  duplicate?: boolean;
};

export class CommWhatsAppMediaSendTimeoutError extends Error {
  constructor() {
    super('Tempo limite excedido ao enviar a midia no WhatsApp. Confirmando envio...');
    this.name = 'CommWhatsAppMediaSendTimeoutError';
  }
}

// Lançado quando não há confirmação de que a mensagem NÃO foi entregue (ex.: erro
// 5xx da Whapi, ou a conexão caiu antes da resposta chegar). Nesses casos o envio
// pode ter sido concluído do outro lado, então a UI não deve oferecer reenvio
// imediato do mesmo conteúdo — isso arriscaria duplicar a mensagem para o contato.
export class CommWhatsAppAmbiguousSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommWhatsAppAmbiguousSendError';
  }
}

export type CommWhatsAppMessagesPage = {
  messages: CommWhatsAppMessage[];
  hasMore: boolean;
};

export type CommWhatsAppChatThread = {
  chat: CommWhatsAppChat;
  lead: CommWhatsAppLeadPanel | null;
  messages: CommWhatsAppMessage[];
  hasMore: boolean;
  generatedAt?: string | null;
  group?: CommWhatsAppGroupContext | null;
};

export type CommWhatsAppPresenceSyncResult = {
  presence: {
    status: CommWhatsAppPresenceStatus;
    last_seen_at: string | null;
    observed_at: string | null;
  } | null;
  subscriptionStatus: string;
  subscriptionError: string | null;
};

export type CommWhatsAppRefreshedMessageStatus = {
  id: string;
  external_message_id: string;
  previous_status: string;
  delivery_status: string;
  whapi_delivery_status?: string;
  updated: boolean;
};

export type CommWhatsAppRefreshMessageStatusResult = {
  refreshed: CommWhatsAppRefreshedMessageStatus[];
  checked: number;
  updated: number;
};

export type CommWhatsAppSyncAllChatsBatchResult = {
  totalKnownChats: number | null;
  processedChats: number;
  discoveredChats: number;
  importedMessages: number;
  updatedMessages: number;
  identityConflicts: number;
  hasMoreChats: boolean;
  nextChatOffset: number | null;
  timeTo: number | null;
  chats: Array<{
    externalChatId: string;
    imported: number;
    updated: number;
    discovered: boolean;
    error: string | null;
  }>;
};

const SYNC_ALL_CHAT_COUNT = 4;
const SYNC_ALL_PAGES_PER_CHAT = 1;
const SYNC_ALL_MESSAGES_PER_PAGE = 25;
const SYNC_ALL_MAX_BATCHES = 1_000;

export type CommWhatsAppMessageSearchResult = {
  message: CommWhatsAppMessage;
  chat: CommWhatsAppChat;
};

export type CommWhatsAppInboxExportProgress = {
  chatsLoaded: number;
  chatsExported: number;
  messagesExported: number;
};

export type CommWhatsAppInboxExportPayload = {
  schema: 'kifer.comm_whatsapp_inbox_export.v1';
  generatedAt: string;
  summary: {
    chats: number;
    messages: number;
  };
  conversations: Array<{
    chat: CommWhatsAppChat;
    messages: CommWhatsAppMessage[];
  }>;
};

export type CommWhatsAppLeadSearchResult = {
  id: string;
  nome_completo: string;
  telefone: string;
  status_nome?: string | null;
  status_value?: string | null;
  responsavel_label?: string | null;
  responsavel_value?: string | null;
  favorito?: boolean | null;
};

export type CommWhatsAppLeadPanel = {
  id: string;
  nome_completo: string;
  telefone: string;
  observacoes?: string | null;
  status_nome?: string | null;
  status_value?: string | null;
  responsavel_label?: string | null;
  responsavel_value?: string | null;
  favorito?: boolean | null;
};

export type CommWhatsAppLeadContractSummary = Pick<
  Contract,
  'id' | 'codigo_contrato' | 'status' | 'modalidade' | 'operadora' | 'produto_plano' | 'mensalidade_total'
>;

export type CommWhatsAppStartChatResult = {
  chat: CommWhatsAppChat;
};

export type CommWhatsAppSavedContactsPage = {
  contacts: CommWhatsAppPhoneContact[];
  total: number;
  hasMore: boolean;
};

export type CommWhatsAppSavedContactResult = {
  id: string;
  channel_id: string;
  contact_id: string;
  phone_number: string;
  phone_digits: string;
  display_name: string;
  short_name: string | null;
  saved: boolean;
  last_synced_at: string;
  updated_at: string;
};

const persistManualContactOverride = async (params: {
  channelId: string;
  phoneNumber: string;
  displayName: string;
}): Promise<CommWhatsAppSavedContactResult> => {
  const { data, error } = await supabase.rpc('comm_whatsapp_save_manual_contact_override', {
    p_channel_id: params.channelId,
    p_phone_number: params.phoneNumber,
    p_display_name: params.displayName,
  });

  if (error) {
    throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível fixar o nome salvo do contato no CRM.'));
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    throw new Error('O nome salvo não retornou um registro persistido.');
  }

  return row as CommWhatsAppSavedContactResult;
};

export type CommWhatsAppTranscriptionResult = {
  transcription_text: string;
  transcription_status: 'completed';
  transcription_provider?: string | null;
  transcription_model?: string | null;
  fallback_used?: boolean;
};

export type CommWhatsAppFollowUpVariation = {
  label: string;
  text: string;
};

export type CommWhatsAppFollowUpEmotionalContext = {
  detected: boolean;
  guidance: string | null;
};

export type CommWhatsAppFollowUpStage =
  | 'qualificacao'
  | 'cotacao_apresentada'
  | 'avaliando_opcoes'
  | 'objecao'
  | 'aguardando_decisor'
  | 'sinal_de_compra'
  | 'aguardando_acao'
  | 'proposta_em_andamento'
  | 'reativacao'
  | 'pos_venda'
  | 'outro';

export type CommWhatsAppFollowUpBlocker =
  | 'preco'
  | 'inseguranca'
  | 'comparacao'
  | 'terceiro_decisor'
  | 'sem_urgencia'
  | 'falta_de_informacao'
  | 'acao_nao_executada'
  | 'silencio'
  | 'contexto_pessoal'
  | 'nao_identificado';

export type CommWhatsAppFollowUpGoal =
  | 'retomar_conversa'
  | 'obter_preferencia'
  | 'reduzir_objecao'
  | 'descobrir_bloqueio'
  | 'confirmar_decisao'
  | 'solicitar_documentos'
  | 'avancar_proposta'
  | 'definir_vigencia'
  | 'envolver_decisor'
  | 'reativar_oportunidade'
  | 'encerrar_sem_pressao';

// stage/blocker/goal sao metadados internos da leitura comercial da IA —
// hoje nao aparecem no modal, mas voltam no endpoint para permitir
// analytics futuro (quais combinacoes tem melhor taxa de resposta/conversao).
export type CommWhatsAppFollowUpAiContext = {
  stage: CommWhatsAppFollowUpStage | null;
  blocker: CommWhatsAppFollowUpBlocker | null;
  goal: CommWhatsAppFollowUpGoal | null;
  emotionalContext?: CommWhatsAppFollowUpEmotionalContext | null;
  rationale?: string | null;
  commercialFunction?: CommWhatsAppCommercialFunction | null;
  nextActionOwner?: CommWhatsAppNextActionOwner | null;
  pendingMicrodecision?: string | null;
  lastCommercialCommitment?: string | null;
  decisionMaker?: string | null;
};

export type CommWhatsAppCommercialFunction = 'retomar_contexto' | 'obter_microdecisao' | 'reduzir_opcoes' | 'remover_atrito' | 'esclarecer_objecao' | 'diagnosticar_bloqueio' | 'cobrar_acao_combinada' | 'confirmar_decisao' | 'facilitar_documentacao' | 'retomar_em_data_combinada' | 'obter_posicionamento' | 'reativar' | 'encerrar_elegantemente' | 'nenhuma';
export type CommWhatsAppNextActionOwner = 'client' | 'seller' | 'third_party' | 'operator' | 'date' | 'none';
export type CommWhatsAppScheduleRecommendation = {
  action: 'schedule' | 'no_schedule';
  suggestedDate: string | null;
  reason: string;
  confidence: 'high' | 'medium' | 'low';
};

export type CommWhatsAppFollowUpNextAction = {
  type: 'schedule' | 'wait' | 'mark_lost_recommended';
  suggestedDateTime: string | null;
  priority: 'baixa' | 'normal' | 'alta';
  title: string;
  reason: string;
  attemptNumber: number;
  maxAttempts: number;
  dayLoad: number | null;
  dailyCapacity: number;
  giveUpRecommendation: string;
};

export type CommWhatsAppFollowUpV3Meta = {
  analysisModel?: string | null;
  copyModel?: string | null;
  validation?: { valid: boolean; issues: string[] } | null;
  regenerationCount?: number;
};

export type CommWhatsAppFollowUpSuggestion = {
  text: string | null;
  variations?: CommWhatsAppFollowUpVariation[];
  aiContext?: CommWhatsAppFollowUpAiContext;
  currentAction?: 'send' | 'wait' | null;
  currentActionReason?: string | null;
  opportunityRecommendation?: 'continue' | 'pause' | 'mark_lost_recommended' | null;
  scheduleRecommendation?: CommWhatsAppScheduleRecommendation | null;
  generationId?: string | null;
  /** @deprecated V2 consumers use currentAction and scheduleRecommendation. */
  nextAction?: CommWhatsAppFollowUpNextAction | null;
  provider?: string | null;
  model?: string | null;
  fallback_used?: boolean;
  v3?: CommWhatsAppFollowUpV3Meta;
};

type CommWhatsAppFollowUpAuditRecoveryRow = {
  id: string;
  generated_text: string | null;
  text_content: string | null;
  current_action: string | null;
  current_action_reason: string | null;
  opportunity_recommendation: string | null;
  schedule_action: string | null;
  schedule_suggested_date: string | null;
  schedule_reason: string | null;
  schedule_confidence: string | null;
  stage: string | null;
  blocker: string | null;
  goal: string | null;
  rationale: string | null;
  commercial_function: string | null;
  next_action_owner: string | null;
  pending_microdecision: string | null;
  last_commercial_commitment: string | null;
  decision_maker: string | null;
  provider: string | null;
  model: string | null;
  v3_analysis: Record<string, unknown> | null;
  v3_validation: Record<string, unknown> | null;
  v3_regeneration_count: number | null;
  v3_analysis_model: string | null;
  v3_copy_model: string | null;
};

const toNullableRecoveryString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const toRecoveryStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : [];

const mapFollowUpAuditRecovery = (
  row: CommWhatsAppFollowUpAuditRecoveryRow,
): CommWhatsAppFollowUpSuggestion => {
  const analysis = row.v3_analysis && typeof row.v3_analysis === 'object' ? row.v3_analysis : {};
  const validation = row.v3_validation && typeof row.v3_validation === 'object' ? row.v3_validation : {};
  const emotionalContextRaw = analysis.emotionalContext;
  const emotionalContext = emotionalContextRaw && typeof emotionalContextRaw === 'object'
    ? emotionalContextRaw as Record<string, unknown>
    : null;
  const currentAction = row.current_action === 'wait' ? 'wait' : 'send';
  const generatedText = toNullableRecoveryString(row.generated_text)
    ?? (currentAction === 'send' ? toNullableRecoveryString(row.text_content) : null);
  const scheduleAction = row.schedule_action === 'schedule' ? 'schedule' : 'no_schedule';
  const opportunityRecommendation = row.opportunity_recommendation === 'pause'
    || row.opportunity_recommendation === 'mark_lost_recommended'
    ? row.opportunity_recommendation
    : 'continue';
  const recordedIssues = toRecoveryStringList(validation.issues);
  const validationIssues = recordedIssues.length > 0
    ? recordedIssues
    : toRecoveryStringList(validation.failedCriteria);

  return {
    text: generatedText,
    aiContext: {
      stage: toNullableRecoveryString(row.stage) as CommWhatsAppFollowUpStage | null,
      blocker: toNullableRecoveryString(row.blocker) as CommWhatsAppFollowUpBlocker | null,
      goal: toNullableRecoveryString(row.goal) as CommWhatsAppFollowUpGoal | null,
      emotionalContext: emotionalContext
        ? {
            detected: emotionalContext.detected === true,
            guidance: toNullableRecoveryString(emotionalContext.guidance),
          }
        : null,
      rationale: toNullableRecoveryString(row.rationale),
      commercialFunction: toNullableRecoveryString(row.commercial_function) as CommWhatsAppCommercialFunction | null,
      nextActionOwner: toNullableRecoveryString(row.next_action_owner) as CommWhatsAppNextActionOwner | null,
      pendingMicrodecision: toNullableRecoveryString(row.pending_microdecision),
      lastCommercialCommitment: toNullableRecoveryString(row.last_commercial_commitment),
      decisionMaker: toNullableRecoveryString(row.decision_maker),
    },
    currentAction,
    currentActionReason: toNullableRecoveryString(row.current_action_reason),
    opportunityRecommendation,
    scheduleRecommendation: {
      action: scheduleAction,
      suggestedDate: toNullableRecoveryString(row.schedule_suggested_date),
      reason: toNullableRecoveryString(row.schedule_reason) ?? 'Recomendação recuperada após a conclusão da geração.',
      confidence: row.schedule_confidence === 'high' || row.schedule_confidence === 'low'
        ? row.schedule_confidence
        : 'medium',
    },
    generationId: row.id,
    nextAction: null,
    provider: toNullableRecoveryString(row.provider),
    model: toNullableRecoveryString(row.model),
    fallback_used: false,
    v3: {
      analysisModel: toNullableRecoveryString(row.v3_analysis_model),
      copyModel: toNullableRecoveryString(row.v3_copy_model),
      validation: {
        valid: validation.valid === true || validation.passed === true,
        issues: validationIssues,
      },
      regenerationCount: typeof row.v3_regeneration_count === 'number' ? row.v3_regeneration_count : 0,
    },
  };
};

const recoverCompletedFollowUpGeneration = async (
  chatId: string,
  batchId: string,
  invocationStartedAt: string,
): Promise<CommWhatsAppFollowUpSuggestion | null> =>
  pollForCompletedFollowUp(async () => {
    const { data, error } = await supabase
      .from('comm_follow_up_audit_log')
      .select([
        'id',
        'generated_text',
        'text_content',
        'current_action',
        'current_action_reason',
        'opportunity_recommendation',
        'schedule_action',
        'schedule_suggested_date',
        'schedule_reason',
        'schedule_confidence',
        'stage',
        'blocker',
        'goal',
        'rationale',
        'commercial_function',
        'next_action_owner',
        'pending_microdecision',
        'last_commercial_commitment',
        'decision_maker',
        'provider',
        'model',
        'v3_analysis',
        'v3_validation',
        'v3_regeneration_count',
        'v3_analysis_model',
        'v3_copy_model',
      ].join(', '))
      .eq('chat_id', chatId)
      .eq('batch_id', batchId)
      .gte('sent_at', invocationStartedAt)
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return mapFollowUpAuditRecovery(data as unknown as CommWhatsAppFollowUpAuditRecoveryRow);
  });

export type FollowUpAgendaOrganizerMode = 'balanced' | 'urgency' | 'minimal_changes';

export type FollowUpAgendaOrganizerOptions = {
  dailyLimit: number;
  queueTime: string;
  startDate: string;
  weekdaysOnly: boolean;
  includeOverdue: boolean;
  preserveToday: boolean;
  priorityMode: FollowUpAgendaOrganizerMode;
};

export type FollowUpAgendaOrganizerChange = {
  reminderId: string;
  leadId: string | null;
  leadName: string;
  title: string;
  currentDateTime: string;
  newDateTime: string;
  priority: string;
  score: number;
  reasons: string[];
  changed: boolean;
};

export type FollowUpAgendaOrganizerPreview = {
  options: FollowUpAgendaOrganizerOptions;
  generatedAt: string;
  totalCandidates: number;
  totalChanges: number;
  groupedDays: Record<string, number>;
  changes: FollowUpAgendaOrganizerChange[];
  ai?: { provider?: string | null; model?: string | null; fallback_used?: boolean } | null;
};

export type FollowUpAgendaOrganizerApplyResult = {
  applied: number;
  skipped: number;
};

export type CommWhatsAppRewriteTone = 'grammar' | 'professional' | 'friendly' | 'shorter' | 'assertive' | 'adapt_context';

export type CommWhatsAppPendingFollowUpChat = {
  chat_id: string;
  external_chat_id: string;
  lead_id: string;
  lead_name: string | null;
  lead_phone: string | null;
  reminder_id: string;
  reminder_title: string;
  reminder_due_at: string;
  reminder_priority: string | null;
  last_message_at: string | null;
  last_message_text: string | null;
  lead_favorito?: boolean | null;
};

export type CommWhatsAppFollowUpRefinementSuggestion = CommWhatsAppFollowUpSuggestion;

export type CommWhatsAppRewriteSuggestion = {
  text: string;
  provider?: string | null;
  model?: string | null;
  fallback_used?: boolean;
};

export type CommWhatsAppReplySuggestion = {
  text: string;
  mode?: 'suggest_reply' | 'complete_draft' | string;
  provider?: string | null;
  model?: string | null;
  fallback_used?: boolean;
};

export type CommWhatsAppAttendanceCritique = {
  id: string;
  chatId: string;
  generatedBy: string | null;
  generatedAt: string;
  provider: string;
  model: string;
  sessionStartedAt: string;
  sessionEndedAt: string;
  messageCount: number;
  resumo: string;
  avaliacaoGeral: 'excelente' | 'boa' | 'regular' | 'precisa_melhorar';
  pontosFortes: string[];
  pontosDeAtencao: string[];
  erros: string[];
};

export type CommWhatsAppMediaSendKind = 'image' | 'video' | 'document' | 'audio' | 'voice';

type MediaObjectUrlCacheEntry = {
  promise: Promise<string>;
  objectUrl: string | null;
  referenceCount: number;
  releaseTimer: number | null;
};

const mediaObjectUrlCache = new Map<string, MediaObjectUrlCacheEntry>();
const MEDIA_OBJECT_URL_RELEASE_GRACE_MS = 30_000;
const localMediaPreviewCache = createLocalMediaPreviewCache();
const mediaObjectUrlFailureCache = createMediaObjectUrlFailureCache();
const MEDIA_PENDING_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 18_000, 24_000, 27_000];

const isUnavailableMediaError = (error: unknown) => {
  const candidate = error && typeof error === 'object'
    ? error as { message?: unknown; status?: unknown }
    : null;
  const status = Number(candidate?.status);
  if (status === 400 || status === 404) {
    return true;
  }

  const message = String(candidate?.message ?? error ?? '').toLowerCase();
  return [
    'specified media not found',
    'media not found',
    'object not found',
    'no such object',
    'arquivo indisponível',
  ].some((fragment) => message.includes(fragment));
};

const sanitizeSearch = (value: string) =>
  normalizeInboxSearchText(value.replace(/[,%]/g, ' '));

const getFunctionInvokeErrorMessage = async (error: unknown, fallbackMessage: string): Promise<string> => {
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null;

  if (context instanceof Response) {
    const payload = await context.clone().json().catch(() => null) as { error?: unknown; message?: unknown } | null;
    const message = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : '';

    if (message) {
      return message;
    }
  }

  return await getSupabaseErrorMessage(error, fallbackMessage);
};

// Igual a getFunctionInvokeErrorMessage, mas também repassa a flag `ambiguous` que
// as functions de envio/reenvio retornam quando não dá para confirmar se a
// mensagem anterior realmente não foi entregue.
const getSendInvokeErrorDetails = async (
  error: unknown,
  fallbackMessage: string,
): Promise<{ message: string; ambiguous: boolean }> => {
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null;

  if (context instanceof Response) {
    const payload = await context.clone().json().catch(() => null) as { error?: unknown; message?: unknown; ambiguous?: unknown } | null;
    const message = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : '';

    if (message) {
      return { message, ambiguous: payload?.ambiguous === true };
    }
  }

  return { message: await getFunctionInvokeErrorMessage(error, fallbackMessage), ambiguous: false };
};

const throwSendInvokeError = async (error: unknown, fallbackMessage: string): Promise<never> => {
  const { message, ambiguous } = await getSendInvokeErrorDetails(error, fallbackMessage);
  throw ambiguous ? new CommWhatsAppAmbiguousSendError(message) : new Error(message);
};

const parseSendResponse = (data: unknown, fallbackStatus = 'pending'): CommWhatsAppSendResult => {
  const payload = (data ?? {}) as CommWhatsAppSendResponsePayload;
  const messageId = typeof payload.messageId === 'string' && payload.messageId.trim()
    ? payload.messageId.trim()
    : null;
  const status = typeof payload.status === 'string' && payload.status.trim()
    ? payload.status.trim()
    : fallbackStatus;

  return { messageId, status, duplicate: payload.duplicate === true };
};

export type CommWhatsAppChatMediaPage = CommWhatsAppMessagesPage;

const toRecord = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
);

const readNumber = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

const readString = (value: unknown): string => (typeof value === 'string' ? value : '');

const normalizeDashboardRecentChat = (value: unknown): CommWhatsAppDashboardRecentChat => {
  const row = toRecord(value);
  return {
    id: readString(row.id),
    displayName: readString(row.displayName) || readString(row.display_name) || readString(row.phoneNumber) || readString(row.phone_number),
    phoneNumber: readString(row.phoneNumber) || readString(row.phone_number),
    leadId: readString(row.leadId) || readString(row.lead_id) || null,
    leadStatus: readString(row.leadStatus) || readString(row.lead_status) || null,
    unreadCount: readNumber(row.unreadCount ?? row.unread_count),
    manualUnread: row.manualUnread === true || row.manual_unread === true,
    isArchived: row.isArchived === true || row.is_archived === true,
    isMuted: row.isMuted === true || row.is_muted === true,
    isPinned: row.isPinned === true || row.is_pinned === true,
    lastMessageAt: readString(row.lastMessageAt) || readString(row.last_message_at) || null,
    lastMessageDirection: readString(row.lastMessageDirection) || readString(row.last_message_direction) || null,
    lastMessageStatus: readString(row.lastMessageStatus) || readString(row.last_message_status) || readString(row.last_message_delivery_status) || null,
    lastMessageText: readString(row.lastMessageText) || readString(row.last_message_text) || null,
  };
};

const normalizeDashboardMetrics = (value: unknown): CommWhatsAppDashboardMetrics => {
  const payload = toRecord(value);
  const channel = toRecord(payload.channel);
  const chatMetrics = toRecord(payload.chatMetrics ?? payload.chat_metrics);
  const messageMetrics = toRecord(payload.messageMetrics ?? payload.message_metrics);
  const reminderMetrics = toRecord(payload.reminderMetrics ?? payload.reminder_metrics);
  const rawRecentChats = payload.recentChats ?? payload.recent_chats;
  const recentChats = Array.isArray(rawRecentChats) ? rawRecentChats : [];

  return {
    generatedAt: readString(payload.generatedAt) || readString(payload.generated_at) || null,
    channel: Object.keys(channel).length > 0
      ? {
          id: readString(channel.id),
          name: readString(channel.name),
          enabled: channel.enabled === true,
          connection_status: readString(channel.connection_status),
          health_status: readString(channel.health_status),
          phone_number: readString(channel.phone_number) || null,
          connected_user_name: readString(channel.connected_user_name) || null,
          last_health_check_at: readString(channel.last_health_check_at) || null,
          last_webhook_received_at: readString(channel.last_webhook_received_at) || null,
          last_error: readString(channel.last_error) || null,
          updated_at: readString(channel.updated_at),
        }
      : null,
    chatMetrics: {
      totalChats: readNumber(chatMetrics.totalChats ?? chatMetrics.total_chats),
      activeChats: readNumber(chatMetrics.activeChats ?? chatMetrics.active_chats),
      archivedChats: readNumber(chatMetrics.archivedChats ?? chatMetrics.archived_chats),
      unreadChats: readNumber(chatMetrics.unreadChats ?? chatMetrics.unread_chats),
      unreadMessages: readNumber(chatMetrics.unreadMessages ?? chatMetrics.unread_messages),
      linkedLeadChats: readNumber(chatMetrics.linkedLeadChats ?? chatMetrics.linked_lead_chats),
      activeUnlinkedChats: readNumber(chatMetrics.activeUnlinkedChats ?? chatMetrics.active_unlinked_chats),
      pinnedChats: readNumber(chatMetrics.pinnedChats ?? chatMetrics.pinned_chats),
      mutedChats: readNumber(chatMetrics.mutedChats ?? chatMetrics.muted_chats),
      staleUnreadChats: readNumber(chatMetrics.staleUnreadChats ?? chatMetrics.stale_unread_chats),
      oldestUnreadAt: readString(chatMetrics.oldestUnreadAt) || readString(chatMetrics.oldest_unread_at) || null,
      lastInboundAt: readString(chatMetrics.lastInboundAt) || readString(chatMetrics.last_inbound_at) || null,
      lastOutboundAt: readString(chatMetrics.lastOutboundAt) || readString(chatMetrics.last_outbound_at) || null,
    },
    messageMetrics: {
      messages24h: readNumber(messageMetrics.messages24h ?? messageMetrics.messages_24h),
      inbound24h: readNumber(messageMetrics.inbound24h ?? messageMetrics.inbound_24h),
      outbound24h: readNumber(messageMetrics.outbound24h ?? messageMetrics.outbound_24h),
      pendingOutbound: readNumber(messageMetrics.pendingOutbound ?? messageMetrics.pending_outbound),
      failedOutbound24h: readNumber(messageMetrics.failedOutbound24h ?? messageMetrics.failed_outbound_24h),
    },
    reminderMetrics: {
      overdueReminders: readNumber(reminderMetrics.overdueReminders ?? reminderMetrics.overdue_reminders),
      upcomingReminders24h: readNumber(reminderMetrics.upcomingReminders24h ?? reminderMetrics.upcoming_reminders_24h),
    },
    recentChats: recentChats.map(normalizeDashboardRecentChat),
  };
};

// Resolver o id canonico de um chat (apos fusoes de variantes de telefone) exige um
// RPC dedicado antes de qualquer outra chamada. Como fusoes sao raras, cacheamos o
// resultado por um curto periodo para evitar essa ida-e-volta extra a cada abertura
// de conversa ja vista nesta sessao, sem manter a resposta indefinidamente caso o
// chat venha a ser fundido em outro logo em seguida.
const CANONICAL_CHAT_UUID_CACHE_TTL_MS = 3 * 60 * 1000;
const canonicalChatUuidCache = new Map<string, { resolvedChatId: string; expiresAt: number }>();

const resolveCanonicalCommWhatsAppChatUuid = async (chatId: string): Promise<string> => {
  const cached = canonicalChatUuidCache.get(chatId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.resolvedChatId;
  }

  const { data, error } = await supabase.rpc('comm_whatsapp_resolve_chat_uuid' as never, {
    p_chat_id: chatId,
  } as never);
  if (error) {
    throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel resolver a conversa canonica.'));
  }

  const resolvedChatId = readString(data);
  if (!resolvedChatId) {
    throw new Error('Conversa do WhatsApp nao encontrada.');
  }

  canonicalChatUuidCache.set(chatId, { resolvedChatId, expiresAt: Date.now() + CANONICAL_CHAT_UUID_CACHE_TTL_MS });

  return resolvedChatId;
};

const invokeFollowUpAgendaOrganizer = async (body: Record<string, unknown>) => {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();

  if (sessionError) {
    throw new Error(await getSupabaseErrorMessage(sessionError, 'Nao foi possivel autenticar a organizacao da agenda.'));
  }

  if (!session?.access_token) {
    throw new Error('Sua sessao expirou. Entre novamente para organizar a agenda.');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 60000);

  try {
    const response = await fetch(`${supabaseFunctionsUrl}/organize-follow-up-agenda`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : 'Nao foi possivel organizar a agenda de follow-ups.';
      throw new Error(message);
    }

    return payload;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('A organizacao da agenda demorou mais que 60 segundos. Tente reduzir o volume de follow-ups.');
    }

    throw error instanceof Error ? error : new Error('Nao foi possivel organizar a agenda de follow-ups.');
  } finally {
    window.clearTimeout(timeoutId);
  }
};

async function readGroupContext(chatId: string): Promise<CommWhatsAppGroupContext | null> {
  const { data, error } = await supabase.rpc('comm_whatsapp_get_group_context', { p_chat_id: chatId });
  if (error) {
    if (error.code === 'P0002') return null;
    throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível carregar os participantes do grupo.'));
  }
  const payload = toRecord(data);
  const group = toRecord(payload.group);
  if (!group.id) return null;
  return {
    group: group as unknown as CommWhatsAppGroupContext['group'],
    participants: Array.isArray(payload.participants) ? payload.participants as CommWhatsAppGroupContext['participants'] : [],
    events: Array.isArray(payload.events) ? payload.events as CommWhatsAppGroupContext['events'] : [],
  };
}

export const commWhatsAppService = {
  async getGroupContext(chatId: string): Promise<CommWhatsAppGroupContext | null> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para consultar o grupo.' });
    return readGroupContext(chatId);
  },

  async getUnreadChatsCount(params: { includeArchived?: boolean } = {}): Promise<number> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar as conversas não lidas do WhatsApp.' });

    let query = supabase
      .from('comm_whatsapp_chats')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .is('merged_into_chat_id', null)
      .or('unread_count.gt.0,manual_unread.eq.true');

    if (!params.includeArchived) {
      query = query.eq('is_archived', false);
    }

    const { count, error } = await query;

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar a contagem de conversas nao lidas do WhatsApp.'));
    }

    return count ?? 0;
  },

  async getArchivedChatsCount(): Promise<number> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar a contagem de conversas arquivadas do WhatsApp.' });

    const { count, error } = await supabase
      .from('comm_whatsapp_chats')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .is('merged_into_chat_id', null)
      .eq('is_archived', true);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar a contagem de conversas arquivadas do WhatsApp.'));
    }

    return count ?? 0;
  },

  rememberLocalMediaPreview(messageId: string, objectUrl: string) {
    localMediaPreviewCache.remember(messageId, objectUrl);
  },

  getRememberedLocalMediaPreview(messageId?: string | null) {
    return localMediaPreviewCache.get(messageId);
  },

  retainLocalMediaPreview(messageId?: string | null) {
    return localMediaPreviewCache.retain(messageId);
  },

  releaseLocalMediaPreview(messageId?: string | null) {
    localMediaPreviewCache.release(messageId);
  },

  async getOperationalState(): Promise<CommWhatsAppOperationalState | null> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para verificar o status do WhatsApp.' });

    const { data, error } = await supabase.rpc('comm_whatsapp_get_operational_state');

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar o status operacional do WhatsApp.'));
    }

    const rows = Array.isArray(data) ? data : [];
    const row = (rows[0] ?? null) as (CommWhatsAppChannel & {
      config_enabled?: boolean | null;
    }) | null;

    if (!row) {
      return null;
    }

    return {
      channel: {
        id: row.id,
        slug: row.slug,
        name: row.name,
        enabled: row.enabled,
        whapi_channel_id: row.whapi_channel_id,
        connection_status: row.connection_status,
        health_status: row.health_status,
        phone_number: row.phone_number,
        connected_user_name: row.connected_user_name,
        last_health_check_at: row.last_health_check_at,
        last_webhook_received_at: row.last_webhook_received_at,
        last_error: row.last_error,
        health_snapshot: row.health_snapshot,
        limits_snapshot: row.limits_snapshot,
        created_at: row.created_at,
        updated_at: row.updated_at,
      },
      configEnabled: row.config_enabled === true,
    };
  },

  async getDashboardMetrics(): Promise<CommWhatsAppDashboardMetrics> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para visualizar o Painel WhatsApp.' });

    const { data, error } = await supabase.rpc('comm_whatsapp_get_dashboard_metrics' as never);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar as metricas do Painel WhatsApp.'));
    }

    const payload = toRecord(data);
    if (payload.authorized === false) {
      throw new Error('Permissao insuficiente para visualizar o Painel WhatsApp.');
    }

    return normalizeDashboardMetrics(payload);
  },

  async listChats(params: ListChatsParams = {}): Promise<CommWhatsAppChat[]> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar as conversas do WhatsApp.' });

    const limit = Math.min(Math.max(params.limit ?? 80, 1), 500);
    const offset = Math.max(params.offset ?? 0, 0);
    const activityFilter = params.activityFilter ?? (params.onlyUnread ? 'unread' : 'all');
    const leadFilter = params.leadFilter ?? 'all';
    const savedFilter = params.savedFilter ?? 'all';
    const archivedFilter = params.archivedFilter ?? 'all';
    const leadStatusFilters = (params.leadStatusFilters ?? []).map((value) => value.trim()).filter(Boolean);
    const leadResponsavelFilters = (params.leadResponsavelFilters ?? []).map((value) => value.trim()).filter(Boolean);

    const search = sanitizeSearch(params.search ?? '');

    const readOptions = { signal: params.signal, retry: !search };

    const listArgs = {
      p_search: search || null,
      p_activity_filter: activityFilter,
      p_lead_filter: leadFilter,
      p_saved_filter: savedFilter,
      p_archived_filter: archivedFilter,
      p_lead_status_filters: leadStatusFilters.length > 0 ? leadStatusFilters : null,
      p_lead_responsavel_filters: leadResponsavelFilters.length > 0 ? leadResponsavelFilters : null,
      p_limit: limit,
      p_offset: offset,
    } as never;

    let data;
    let error;
    let fallbackAttempted = false;
    try {
      ({ data, error } = await executeInboxChatListRpc(
        'comm_whatsapp_list_chats_with_presence',
        listArgs,
        readOptions,
      ));
    } catch (requestError) {
      if (search || params.signal?.aborted) throw requestError;
      // A network failure can reject the RPC promise before Supabase returns
      // its usual `{ data, error }` object. Still try the compatibility RPC so
      // a transient failure in the primary path does not blank the Inbox.
      fallbackAttempted = true;
      const fallback = await executeInboxChatListRpc(
        'comm_whatsapp_list_chats_with_groups',
        listArgs,
        readOptions,
      );
      data = fallback.data;
      error = fallback.error;
    }
    if (error && !fallbackAttempted && !params.signal?.aborted
      && (!search || error.code === 'PGRST202' || error.code === '42883')) {
      // Mantém o Inbox funcional durante a janela em que o frontend pode ser
      // publicado antes da migration de presença no projeto Supabase.
      const fallback = await executeInboxChatListRpc(
        'comm_whatsapp_list_chats_with_groups',
        listArgs,
        readOptions,
      );
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar as conversas do WhatsApp.'));
    }

    const chats = (Array.isArray(data) ? data : []) as CommWhatsAppChat[];
    const groupChats = chats.filter((chat) => chat.is_group);
    if (groupChats.length === 0) return chats;

    const groupQuery = supabase
      .from('comm_whatsapp_groups')
      .select('chat_id, name')
      .in('chat_id', groupChats.map((chat) => chat.id));
    const { data: groupMetadata, error: groupMetadataError } = await (
      params.signal ? groupQuery.abortSignal(params.signal) : groupQuery
    ).overrideTypes<Array<{ chat_id: string; name: string }>, { merge: false }>();
    if (groupMetadataError) {
      console.warn('[WhatsAppInbox] não foi possível carregar os nomes salvos dos grupos', groupMetadataError.message);
      return chats;
    }

    const groupNamesByChatId = new Map((groupMetadata ?? []).map((group) => [group.chat_id, group.name]));
    return chats.map((chat) => {
      if (!chat.is_group) return chat;
      const displayName = resolveWhatsAppGroupDisplayName(groupNamesByChatId.get(chat.id), chat.display_name);
      return displayName === chat.display_name ? chat : { ...chat, display_name: displayName };
    });
  },

  async exportInboxConversations(params: {
    onProgress?: (progress: CommWhatsAppInboxExportProgress) => void;
  } = {}): Promise<CommWhatsAppInboxExportPayload> {
    const chats: CommWhatsAppChat[] = [];
    let offset = 0;

    while (true) {
      const page = await this.listChats({
        archivedFilter: 'all',
        limit: 500,
        offset,
      });

      chats.push(...page);
      params.onProgress?.({
        chatsLoaded: chats.length,
        chatsExported: 0,
        messagesExported: 0,
      });

      if (page.length < 500) {
        break;
      }

      offset += page.length;
    }

    const { conversations, messagesExported } = await loadInboxConversations({
      chats,
      concurrency: 4,
      loadMessages: (chat) => this.listAllMessages(chat.id),
      onProgress: (progress) => {
        params.onProgress?.({
          chatsLoaded: chats.length,
          chatsExported: progress.chatsExported,
          messagesExported: progress.messagesExported,
        });
      },
    });

    return {
      schema: 'kifer.comm_whatsapp_inbox_export.v1',
      generatedAt: new Date().toISOString(),
      summary: {
        chats: conversations.length,
        messages: messagesExported,
      },
      conversations,
    };
  },

  async updateChatInboxState(chatId: string, options: {
    isArchived?: boolean | null;
    isMuted?: boolean | null;
    isPinned?: boolean | null;
    markAsUnread?: boolean | null;
  }): Promise<CommWhatsAppChat> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para atualizar esta conversa.' });

    const { data, error } = await supabase.rpc('comm_whatsapp_update_chat_inbox_state', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_is_archived: typeof options.isArchived === 'boolean' ? options.isArchived : null,
      p_is_muted: typeof options.isMuted === 'boolean' ? options.isMuted : null,
      p_is_pinned: typeof options.isPinned === 'boolean' ? options.isPinned : null,
      p_mark_as_unread: typeof options.markAsUnread === 'boolean' ? options.markAsUnread : null,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel atualizar o estado desta conversa.'));
    }

    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] as CommWhatsAppChat | undefined;
    if (!row) {
      throw new Error('A conversa atualizada nao foi retornada.');
    }

    return row;
  },

  async setAutonomousAttendanceStatus(
    chatId: string,
    status: 'inactive' | 'active' | 'handed_off',
  ): Promise<CommWhatsAppChat> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para atualizar esta conversa.' });

    const { data, error } = await supabase.rpc('comm_whatsapp_set_autonomous_attendance_status', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_status: status,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel atualizar o atendimento autonomo desta conversa.'));
    }

    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] as CommWhatsAppChat | undefined;
    if (!row) {
      throw new Error('A conversa atualizada nao foi retornada.');
    }

    return row;
  },

  async deleteChat(chatId: string): Promise<CommWhatsAppChat> {
    const { data, error } = await supabase.rpc('comm_whatsapp_delete_chat', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel excluir esta conversa.'));
    }

    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] as CommWhatsAppChat | undefined;
    if (!row) {
      throw new Error('A conversa excluida nao foi retornada.');
    }

    return row;
  },

  async searchMessages(params: SearchMessagesParams): Promise<CommWhatsAppMessageSearchResult[]> {
    const search = sanitizeSearch(params.search ?? '');
    if (!canSearchWhatsAppMessages(search)) {
      return [];
    }

    const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);
    const chatIds = Array.from(new Set((params.chatIds ?? []).filter(Boolean)));
    if (params.chatIds && chatIds.length === 0) {
      return [];
    }

    const query = supabase.rpc('comm_whatsapp_search_messages', {
      p_search: search,
      p_chat_ids: chatIds.length > 0 ? chatIds : null,
      p_archived_filter: params.archivedFilter ?? 'all',
      p_limit: limit,
    });
    const { data, error } = await (params.signal ? query.abortSignal(params.signal) : query);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel buscar mensagens do WhatsApp.'));
    }

    return (Array.isArray(data) ? data : []).flatMap((row) => {
      const candidate = row as { message?: unknown; chat?: unknown };
      if (!candidate.message || !candidate.chat) {
        return [];
      }

      return [{
        message: candidate.message as CommWhatsAppMessage,
        chat: candidate.chat as CommWhatsAppChat,
      }];
    });
  },

  async searchCrmLeads(params: { query?: string; phoneNumbers?: string[]; limit?: number } = {}): Promise<CommWhatsAppLeadSearchResult[]> {
    const { data, error } = await supabase.rpc('comm_whatsapp_search_crm_leads', {
      p_query: params.query?.trim() || null,
      p_phone_numbers: params.phoneNumbers && params.phoneNumbers.length > 0 ? params.phoneNumbers : null,
      p_limit: params.limit ?? 20,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel buscar leads do CRM.'));
    }

    return (Array.isArray(data) ? data : []) as CommWhatsAppLeadSearchResult[];
  },

  async getChatLeadPanel(chatId: string): Promise<CommWhatsAppLeadPanel | null> {
    const { data, error } = await supabase.rpc('comm_whatsapp_get_chat_lead_panel', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar o lead vinculado ao chat.'));
    }

    const rows = Array.isArray(data) ? data : [];
    return (rows[0] as CommWhatsAppLeadPanel | undefined) ?? null;
  },

  async getChatThread(chatId: string, params: { limit?: number } = {}): Promise<CommWhatsAppChatThread> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar esta conversa do WhatsApp.' });

    const safeLimit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const { data, error } = await supabase.rpc('comm_whatsapp_get_chat_thread_with_groups' as never, {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_limit: safeLimit,
    } as never);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar a conversa do WhatsApp.'));
    }

    const payload = toRecord(data);
    const chat = toRecord(payload.chat) as CommWhatsAppChat;
    if (!chat.id) {
      throw new Error('A conversa do WhatsApp nao retornou dados suficientes.');
    }

    const leadPayload = toRecord(payload.lead);
    const lead = leadPayload.id ? (leadPayload as CommWhatsAppLeadPanel) : null;
    const messages = Array.isArray(payload.messages) ? payload.messages as CommWhatsAppMessage[] : [];
    // Group metadata is optional; its absence must not hide the conversation.
    const group = chat.is_group ? await readGroupContext(chat.id).catch(() => null) : null;

    return {
      chat,
      lead,
      messages,
      hasMore: payload.hasMore === true || payload.has_more === true,
      generatedAt: readString(payload.generatedAt) || readString(payload.generated_at) || null,
      group,
    };
  },

  async ensureChatPresence(chatId: string): Promise<CommWhatsAppPresenceSyncResult> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para ativar a presença desta conversa.' });
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-presence', {
      body: { chatId },
    });

    if (error) {
      const context = (error as { context?: unknown }).context;
      if (context instanceof Response) {
        const payload = await context.clone().json().catch(() => null) as { error?: unknown } | null;
        if (typeof payload?.error === 'string' && payload.error.trim()) {
          throw new Error(payload.error.trim());
        }
      }
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel ativar a presenca desta conversa.'));
    }

    const payload = toRecord(data);
    const subscription = toRecord(payload.subscription);
    const presence = toRecord(payload.presence);
    const status = readString(presence.status) as CommWhatsAppPresenceStatus;

    return {
      presence: status
        ? {
            status,
            last_seen_at: readString(presence.last_seen_at) || null,
            observed_at: readString(presence.observed_at) || null,
          }
        : null,
      subscriptionStatus: readString(subscription.status) || 'unknown',
      subscriptionError: readString(subscription.error) || null,
    };
  },

  async listLeadContracts(leadId: string): Promise<CommWhatsAppLeadContractSummary[]> {
    const { data, error } = await supabase.rpc('comm_whatsapp_list_lead_contracts', {
      p_lead_id: leadId,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar os contratos do lead.'));
    }

    return (Array.isArray(data) ? data : []) as CommWhatsAppLeadContractSummary[];
  },

  async linkChatLead(chatId: string, leadId: string): Promise<CommWhatsAppChat> {
    const { data, error } = await supabase.rpc('comm_whatsapp_link_chat_lead', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_lead_id: leadId,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel vincular o lead ao chat.'));
    }

    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] as CommWhatsAppChat | undefined;
    if (!row) {
      throw new Error('O vinculo do lead nao retornou a conversa atualizada.');
    }

    return row;
  },

  async unlinkChatLead(chatId: string): Promise<CommWhatsAppChat> {
    const { data, error } = await supabase.rpc('comm_whatsapp_unlink_chat_lead', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel desvincular o lead do chat.'));
    }

    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] as CommWhatsAppChat | undefined;
    if (!row) {
      throw new Error('A conversa atualizada nao foi retornada apos desvincular o lead.');
    }

    return row;
  },

  async updateLinkedLeadStatus(chatId: string, newStatus: string): Promise<void> {
    const { error } = await supabase.rpc('comm_whatsapp_update_linked_lead_status', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_new_status: newStatus,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel atualizar o status do lead.'));
    }
  },

  async updateLinkedLeadResponsavel(chatId: string, responsavelValue: string): Promise<void> {
    const { error } = await supabase.rpc('comm_whatsapp_update_linked_lead_responsavel', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_new_responsavel_value: responsavelValue,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel atualizar o responsavel do lead.'));
    }
  },

  async listSavedContacts(params: { query?: string; forceSync?: boolean; page?: number; pageSize?: number } = {}): Promise<CommWhatsAppSavedContactsPage> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-contacts', {
      body: {
        action: 'listContacts',
        query: params.query?.trim() || '',
        forceSync: params.forceSync === true,
        page: params.page ?? 1,
        pageSize: params.pageSize ?? 50,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar os contatos salvos do WhatsApp.'));
    }

    const payload = (data ?? {}) as { contacts?: CommWhatsAppPhoneContact[]; total?: number; hasMore?: boolean };
    const providerContacts = (payload.contacts ?? []) as CommWhatsAppPhoneContact[];
    const canonicalLookup = await lookupSavedContactsFromCache(
      providerContacts.flatMap((contact) => (
        [contact.phone_number, contact.phone_digits]
          .filter((value): value is string => Boolean(value))
      )),
    );
    const reconciledContacts = canonicalLookup.error
      ? providerContacts
      : applyCanonicalSavedContactNames(providerContacts, canonicalLookup.contacts);
    const contacts = mergeSavedContactPages([], reconciledContacts);

    return {
      contacts,
      total: typeof payload.total === 'number' ? payload.total : 0,
      hasMore: payload.hasMore === true,
    };
  },

  async lookupSavedContactsByPhones(params: { phoneNumbers: string[]; forceSync?: boolean }): Promise<CommWhatsAppPhoneContact[]> {
    // As duas fontes são independentes. Consultá-las em paralelo evita que um
    // atraso da Edge Function também atrase o cache local, que é a fonte capaz
    // de preservar imediatamente um nome manual já conhecido.
    const databaseContactsPromise = lookupSavedContactsFromCache(params.phoneNumbers);
    let edgeFunctionContacts: CommWhatsAppPhoneContact[] = [];
    let edgeFunctionError: Error | null = null;

    try {
      const { data, error, response } = await supabase.functions.invoke('comm-whatsapp-contacts', {
        body: {
          action: 'lookupContactsByPhones',
          phoneNumbers: params.phoneNumbers,
          forceSync: params.forceSync === true,
        },
      });

      if (error) {
        // FunctionsHttpError.context is the raw Response — try to read the body for the actual error
        let actualError = '';
        if (response && typeof (response as Response).json === 'function') {
          try {
            const body = await (response as Response).clone().json() as { error?: string };
            if (body?.error) actualError = body.error;
          } catch {
            // response body may already be consumed or not parseable
          }
        }
        throw new Error(actualError || await getSupabaseErrorMessage(error, 'Nao foi possivel localizar contatos salvos do WhatsApp.'));
      }

      const payload = (data ?? {}) as { contacts?: CommWhatsAppPhoneContact[] };
      edgeFunctionContacts = (payload.contacts ?? []) as CommWhatsAppPhoneContact[];
    } catch (error) {
      edgeFunctionError = error instanceof Error
        ? error
        : new Error('Nao foi possivel localizar contatos salvos do WhatsApp.');
    }

    // A versão publicada da Edge Function pode ficar temporariamente atrás
    // do frontend. Ler também o cache exposto pelo banco garante que linhas
    // antigas com manual_override=true continuem vencendo o nome sincronizado.
    const databaseLookup = await databaseContactsPromise;
    const databaseContacts = databaseLookup.contacts;

    // Se o cache canônico falhar, a resposta antiga da Edge Function pode
    // carregar o nome do provedor e sobrescrever visualmente um nome manual.
    // Nesse cenário, só aceitamos uma resposta que já prove ser manual; é
    // preferível manter o nome atual até o cache voltar do que fazê-lo piscar.
    const safeEdgeFunctionContacts = databaseLookup.error
      ? edgeFunctionContacts.filter((contact) => (
        contact.manual_override === true || contact.contact_id.startsWith('manual:')
      ))
      : edgeFunctionContacts;

    const contacts = selectPreferredSavedContacts([
      ...safeEdgeFunctionContacts,
      ...databaseContacts,
    ]);

    // Uma falha transitória da função não deve esconder um nome manual que já
    // está persistido no cache. Se nenhuma fonte conseguiu responder com um
    // contato, mantemos o erro original para o chamador aplicar seu retry e
    // feedback normais.
    if (contacts.length === 0 && edgeFunctionError) {
      throw edgeFunctionError;
    }

    return contacts;
  },

  async startChat(params:
    | { source: 'saved_contact'; phoneNumber: string; displayName?: string | null; contactId?: string | null }
    | { source: 'crm'; leadId: string }
    | { source: 'manual'; phoneNumber: string }): Promise<CommWhatsAppStartChatResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-contacts', {
      body: {
        action: 'startChat',
        ...params,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel iniciar a conversa no WhatsApp.'));
    }

    const payload = (data ?? {}) as { chat?: CommWhatsAppChat };
    if (!payload.chat) {
      throw new Error('A conversa iniciada nao retornou dados suficientes.');
    }

    return { chat: payload.chat };
  },

  async saveContact(params: { phoneNumber: string; displayName: string }): Promise<CommWhatsAppSavedContactResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-contacts', {
      body: {
        action: 'saveContact',
        phoneNumber: params.phoneNumber,
        displayName: params.displayName,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel salvar o contato do WhatsApp.'));
    }

    const payload = (data ?? {}) as { contact?: CommWhatsAppSavedContactResult };
    if (!payload.contact) {
      throw new Error('O contato salvo nao retornou dados suficientes.');
    }

    return persistManualContactOverride({
      channelId: payload.contact.channel_id,
      phoneNumber: payload.contact.phone_digits || payload.contact.phone_number || params.phoneNumber,
      displayName: params.displayName,
    });
  },

  async renameContact(params: { phoneNumber: string; displayName: string }): Promise<CommWhatsAppSavedContactResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-contacts', {
      body: {
        action: 'renameContact',
        phoneNumber: params.phoneNumber,
        displayName: params.displayName,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel renomear o contato do WhatsApp.'));
    }

    const payload = (data ?? {}) as { contact?: CommWhatsAppSavedContactResult };
    if (!payload.contact) {
      throw new Error('O contato renomeado nao retornou dados suficientes.');
    }

    return persistManualContactOverride({
      channelId: payload.contact.channel_id,
      phoneNumber: payload.contact.phone_digits || payload.contact.phone_number || params.phoneNumber,
      displayName: params.displayName,
    });
  },

  async findExistingChat(params: { leadId?: string | null; phoneDigits?: string[] }): Promise<CommWhatsAppChat | null> {
    const normalizedLeadId = params.leadId?.trim() || null;
    const normalizedPhoneDigits = Array.from(new Set((params.phoneDigits ?? []).map((value) => value.trim()).filter(Boolean)));

    if (normalizedLeadId) {
      const { data, error } = await supabase
        .from('comm_whatsapp_chats')
        .select('*')
        .eq('lead_id', normalizedLeadId)
        .is('merged_into_chat_id', null)
        .is('deleted_at', null)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel localizar a conversa existente deste lead.'));
      }

      if (data) {
        return data as CommWhatsAppChat;
      }
    }

    if (normalizedPhoneDigits.length === 0) {
      return null;
    }

    const { data, error } = await supabase
      .from('comm_whatsapp_chats')
      .select('*')
      .in('phone_digits', normalizedPhoneDigits)
      .is('merged_into_chat_id', null)
      .is('deleted_at', null)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('updated_at', { ascending: false })
      .limit(1);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel localizar a conversa existente deste numero.'));
    }

    return ((data ?? [])[0] as CommWhatsAppChat | undefined) ?? null;
  },

  async listMessagesPage(chatId: string, params: ListMessagesPageParams = {}): Promise<CommWhatsAppMessagesPage> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar as mensagens do WhatsApp.' });

    const safeLimit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const { data, error } = await supabase.rpc('comm_whatsapp_list_messages_page', {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_before_message_at: params.before?.messageAt ?? null,
      p_before_id: params.before?.id ?? null,
      p_limit: safeLimit + 1,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar as mensagens do WhatsApp.'));
    }

    const rows = (data ?? []) as CommWhatsAppMessage[];
    const hasMore = rows.length > safeLimit;
    const page = rows.slice(0, safeLimit).reverse();

    return {
      messages: page,
      hasMore,
    };
  },

  async listChatMediaPage(chatId: string, params: ListChatMediaPageParams = {}): Promise<CommWhatsAppChatMediaPage> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar os arquivos do WhatsApp.' });

    const safeLimit = Math.min(Math.max(params.limit ?? 40, 1), 100);
    const { data, error } = await supabase.rpc('comm_whatsapp_list_chat_media_page' as never, {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_media_type: params.mediaType ?? 'all',
      p_before_message_at: params.before?.messageAt ?? null,
      p_before_id: params.before?.id ?? null,
      p_limit: safeLimit + 1,
    } as never);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar os arquivos do WhatsApp.'));
    }

    const rows = (data ?? []) as CommWhatsAppMessage[];
    return {
      messages: rows.slice(0, safeLimit),
      hasMore: rows.length > safeLimit,
    };
  },

  async listMessageContext(chatId: string, messageId: string): Promise<CommWhatsAppMessage[]> {
    const { data, error } = await supabase.rpc('comm_whatsapp_list_message_context' as never, {
      p_chat_id: await resolveCanonicalCommWhatsAppChatUuid(chatId),
      p_message_id: messageId,
      p_before_limit: 50,
      p_after_limit: 50,
    } as never);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar o contexto da mensagem.'));
    }

    return (Array.isArray(data) ? data : []) as CommWhatsAppMessage[];
  },

  async listAllMessages(chatId: string): Promise<CommWhatsAppMessage[]> {
    const messages: CommWhatsAppMessage[] = [];
    let before: MessageCursor | null = null;

    while (true) {
      const page = await this.listMessagesPage(chatId, {
        limit: 200,
        before,
      });

      if (page.messages.length === 0) {
        break;
      }

      messages.unshift(...page.messages);

      if (!page.hasMore) {
        break;
      }

      const oldestMessage = page.messages[0];
      before = oldestMessage
        ? {
            messageAt: oldestMessage.message_at,
            id: oldestMessage.id,
          }
        : null;
    }

    return messages;
  },

  async syncChatHistory(
    chatId: string,
    options: { offset?: number; count?: number; timeTo?: number } = {},
  ): Promise<{ imported: number; fetched: number; inserted: number; updated: number; hasMore: boolean; nextOffset: number | null; timeTo: number | null }> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-sync-chat', {
      body: { chatId, ...options },
    });

    if (error) {
      const context = (error as { context?: unknown }).context;
      if (context instanceof Response) {
        const payload = await context.clone().json().catch(() => null) as { error?: unknown } | null;
        const message = typeof payload?.error === 'string' ? payload.error.trim() : '';
        if (message) {
          throw new Error(message);
        }
      }

      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel sincronizar o historico da conversa.'));
    }

    const payload = (data ?? {}) as {
      imported?: number;
      fetched?: number;
      inserted?: number;
      updated?: number;
      hasMore?: boolean;
      nextOffset?: number | null;
      timeTo?: number | null;
    };
    return {
      imported: typeof payload.imported === 'number' ? payload.imported : 0,
      fetched: typeof payload.fetched === 'number' ? payload.fetched : 0,
      inserted: typeof payload.inserted === 'number' ? payload.inserted : typeof payload.imported === 'number' ? payload.imported : 0,
      updated: typeof payload.updated === 'number' ? payload.updated : 0,
      hasMore: payload.hasMore === true,
      nextOffset: typeof payload.nextOffset === 'number' && payload.nextOffset >= 0 ? payload.nextOffset : null,
      timeTo: typeof payload.timeTo === 'number' && payload.timeTo > 0 ? payload.timeTo : null,
    };
  },

  async syncAllChatsBatch(
    options: {
      chatOffset?: number;
      chatCount?: number;
      pagesPerChat?: number;
      messagesPerPage?: number;
      timeTo?: number;
    } = {},
  ): Promise<CommWhatsAppSyncAllChatsBatchResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-sync-all-chats', {
      body: options,
    });

    if (error) {
      const context = (error as { context?: unknown }).context;
      if (context instanceof Response) {
        const payload = await context.clone().json().catch(() => null) as { error?: unknown } | null;
        const message = typeof payload?.error === 'string' ? payload.error.trim() : '';
        if (message) {
          throw new Error(message);
        }
      }

      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel sincronizar todas as conversas.'));
    }

    const payload = (data ?? {}) as {
      totalKnownChats?: number | null;
      processedChats?: number;
      discoveredChats?: number;
      importedMessages?: number;
      updatedMessages?: number;
      identityConflicts?: number;
      hasMoreChats?: boolean;
      nextChatOffset?: number | null;
      timeTo?: number | null;
      chats?: Array<{ externalChatId?: string; imported?: number; updated?: number; discovered?: boolean; error?: string }>;
    };

    return {
      totalKnownChats: typeof payload.totalKnownChats === 'number' ? payload.totalKnownChats : null,
      processedChats: typeof payload.processedChats === 'number' ? payload.processedChats : 0,
      discoveredChats: typeof payload.discoveredChats === 'number' ? payload.discoveredChats : 0,
      importedMessages: typeof payload.importedMessages === 'number' ? payload.importedMessages : 0,
      updatedMessages: typeof payload.updatedMessages === 'number' ? payload.updatedMessages : 0,
      identityConflicts: typeof payload.identityConflicts === 'number' ? payload.identityConflicts : 0,
      hasMoreChats: payload.hasMoreChats === true,
      nextChatOffset: typeof payload.nextChatOffset === 'number' && payload.nextChatOffset >= 0 ? payload.nextChatOffset : null,
      timeTo: typeof payload.timeTo === 'number' && payload.timeTo > 0 ? payload.timeTo : null,
      chats: Array.isArray(payload.chats)
        ? payload.chats.map((chat) => ({
            externalChatId: typeof chat.externalChatId === 'string' ? chat.externalChatId : '',
            imported: typeof chat.imported === 'number' ? chat.imported : 0,
            updated: typeof chat.updated === 'number' ? chat.updated : 0,
            discovered: chat.discovered === true,
            error: typeof chat.error === 'string' ? chat.error : null,
          }))
        : [],
    };
  },

  async syncAllChats(
    options: {
      pagesPerChat?: number;
      onProgress?: (progress: { chatsProcessed: number; importedMessages: number; discoveredChats: number }) => void;
    } = {},
  ): Promise<{ chatsProcessed: number; importedMessages: number; updatedMessages: number; discoveredChats: number; identityConflicts: number }> {
    let chatOffset = 0;
    let chatsProcessed = 0;
    let importedMessages = 0;
    let updatedMessages = 0;
    let discoveredChats = 0;
    let identityConflicts = 0;
    let hasMoreChats = true;
    let batches = 0;
    const timeTo = Math.floor(Date.now() / 1000);

    while (hasMoreChats && batches < SYNC_ALL_MAX_BATCHES) {
      const batch = await this.syncAllChatsBatch({
        chatOffset,
        chatCount: SYNC_ALL_CHAT_COUNT,
        pagesPerChat: options.pagesPerChat ?? SYNC_ALL_PAGES_PER_CHAT,
        messagesPerPage: SYNC_ALL_MESSAGES_PER_PAGE,
        timeTo,
      });

      chatsProcessed += batch.processedChats;
      importedMessages += batch.importedMessages;
      updatedMessages += batch.updatedMessages;
      discoveredChats += batch.discoveredChats;
      identityConflicts += batch.identityConflicts;
      hasMoreChats = batch.hasMoreChats && batch.nextChatOffset !== null;
      chatOffset = batch.nextChatOffset ?? chatOffset;
      batches += 1;

      options.onProgress?.({ chatsProcessed, importedMessages, discoveredChats });

      if (batch.processedChats === 0 && !hasMoreChats) {
        break;
      }
    }

    return { chatsProcessed, importedMessages, updatedMessages, discoveredChats, identityConflicts };
  },

  async refreshMessageStatuses(params: {
    chatId?: string;
    externalMessageIds?: string[];
    limit?: number;
  }): Promise<CommWhatsAppRefreshMessageStatusResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-refresh-message-status', {
      body: {
        chatId: params.chatId?.trim() || '',
        externalMessageIds: params.externalMessageIds?.map((id) => id.trim()).filter(Boolean) ?? [],
        limit: params.limit,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel atualizar o status das mensagens.'));
    }

    const payload = (data ?? {}) as Partial<CommWhatsAppRefreshMessageStatusResult>;
    return {
      refreshed: Array.isArray(payload.refreshed) ? payload.refreshed : [],
      checked: typeof payload.checked === 'number' ? payload.checked : 0,
      updated: typeof payload.updated === 'number' ? payload.updated : 0,
    };
  },

  async markChatRead(chatId: string, cursor: { messageAt?: string | null; messageId?: string | null } = {}): Promise<CommWhatsAppMarkChatReadResult> {
    await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para marcar a conversa como lida.' });
    const canonicalChatId = await resolveCanonicalCommWhatsAppChatUuid(chatId);

    console.debug('[WhatsAppInbox][mark-read][service] rpc:start', {
      chatId,
      cursor,
    });

    const { data, error } = await supabase.rpc('comm_whatsapp_mark_chat_read', {
      p_chat_id: canonicalChatId,
      p_last_seen_message_at: cursor.messageAt ?? null,
      p_last_seen_message_id: cursor.messageId ?? null,
    });

    console.debug('[WhatsAppInbox][mark-read][service] rpc:result', {
      chatId,
      data,
      error,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel marcar a conversa como lida.'));
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') {
      console.warn('[WhatsAppInbox][mark-read][service] rpc:empty-result:retry', {
        chatId,
        cursor,
        data,
      });

      // Retry the RPC once — the empty result is often a PostgREST serialization
      // issue with data-modifying CTEs, not a logical failure.
      const { data: retryData, error: retryError } = await supabase.rpc('comm_whatsapp_mark_chat_read', {
        p_chat_id: canonicalChatId,
        p_last_seen_message_at: cursor.messageAt ?? null,
        p_last_seen_message_id: cursor.messageId ?? null,
      });

      if (!retryError) {
        const retryRow = Array.isArray(retryData) ? retryData[0] : retryData;
        if (retryRow && typeof retryRow === 'object') {
          const retryPayload = retryRow as { id?: unknown; unread_count?: unknown; last_read_at?: unknown };
          const retryResult = {
            id: typeof retryPayload.id === 'string' ? retryPayload.id : chatId,
            unreadCount: typeof retryPayload.unread_count === 'number' && Number.isFinite(retryPayload.unread_count) ? retryPayload.unread_count : 0,
            lastReadAt: typeof retryPayload.last_read_at === 'string' ? retryPayload.last_read_at : null,
          };
          console.debug('[WhatsAppInbox][mark-read][service] retry:success', retryResult);
          return retryResult;
        }
      }

      console.warn('[WhatsAppInbox][mark-read][service] rpc:empty-result:fallback-optimistic', {
        chatId,
        cursor,
        retryError,
        retryData,
      });

      // Both RPC attempts returned empty.  The UPDATEs likely executed (PostgREST
      // serialization issue) or the function truly failed.  Trust the optimistic
      // state (unreadCount: 0) to avoid stuck unreads; the next poll or refresh
      // will reconcile any discrepancy.
      return {
        id: chatId,
        unreadCount: 0,
        lastReadAt: cursor.messageAt ?? null,
      };
    }

    const payload = row as { id?: unknown; unread_count?: unknown; unreadCount?: unknown; last_read_at?: unknown; lastReadAt?: unknown };
    const resultId = typeof payload.id === 'string' ? payload.id : chatId;
    const unreadCountRaw = payload.unread_count ?? payload.unreadCount;
    const unreadCount = typeof unreadCountRaw === 'number' && Number.isFinite(unreadCountRaw) ? unreadCountRaw : 0;
    const lastReadAtRaw = payload.last_read_at ?? payload.lastReadAt;

    const result = {
      id: resultId,
      unreadCount,
      lastReadAt: typeof lastReadAtRaw === 'string' ? lastReadAtRaw : null,
    };

    console.debug('[WhatsAppInbox][mark-read][service] rpc:return', result);
    return result;
  },

  async sendTextMessage(chatId: string, text: string, options: {
    clientRequestId?: string;
    quotedMessageId?: string;
    quotedPreviewText?: string;
    quotedType?: string;
    quotedAuthorPhone?: string;
  } = {}): Promise<CommWhatsAppSendResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-send', {
      body: {
        chatId,
        text,
        clientRequestId: options.clientRequestId?.trim() || '',
        quotedMessageId: options.quotedMessageId?.trim() || '',
        quotedPreviewText: options.quotedPreviewText?.trim() || '',
        quotedType: options.quotedType?.trim() || '',
        quotedAuthorPhone: options.quotedAuthorPhone?.trim() || '',
      },
    });

    if (error) {
      await throwSendInvokeError(error, 'Nao foi possivel enviar a mensagem no WhatsApp.');
    }

    return parseSendResponse(data);
  },

  async transcribeMessage(messageId: string, options: { force?: boolean } = {}): Promise<CommWhatsAppTranscriptionResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-transcribe', {
      body: {
        messageId,
        force: options.force === true,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel transcrever o audio do WhatsApp.'));
    }

    const payload = (data ?? {}) as CommWhatsAppTranscriptionResult;
    if (!payload.transcription_text?.trim()) {
      throw new Error('A transcricao nao retornou texto.');
    }

    return payload;
  },

  async generateFollowUp(chatId: string, options: { customInstructions?: string; sourceReminderId?: string; batchId?: string; triggerSource?: 'individual' | 'batch' | 'refine' | 'other' } = {}): Promise<CommWhatsAppFollowUpSuggestion> {
    const invocationStartedAt = new Date().toISOString();
    const requestBody = {
      chatId,
      customInstructions: options.customInstructions?.trim() || '',
      sourceReminderId: options.sourceReminderId,
      batchId: options.batchId,
      triggerSource: options.triggerSource,
    };
    console.debug('[FollowUpAI][service] invoke request', requestBody);

    const { data, error } = await supabase.functions.invoke('comm-whatsapp-generate-follow-up', {
      body: requestBody,
    });

    console.debug('[FollowUpAI][service] invoke response', { data, error });

    if (error) {
      if (options.batchId && isSupabaseFunctionFetchError(error)) {
        const recovered = await recoverCompletedFollowUpGeneration(chatId, options.batchId, invocationStartedAt);
        if (recovered) {
          console.info('[FollowUpAI][service] recovered completed generation after invoke failure', {
            chatId,
            batchId: options.batchId,
            generationId: recovered.generationId,
          });
          return recovered;
        }
      }

      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel gerar o follow-up com IA.'));
    }

    const payload = (data ?? {}) as CommWhatsAppFollowUpSuggestion;
    const variations = Array.isArray(payload.variations)
      ? payload.variations
          .map((variation, index) => ({
            label: variation.label?.trim() || `Variação ${index + 1}`,
            text: variation.text?.trim() || '',
          }))
          .filter((variation) => variation.text)
      : [];
    const text = payload.text?.trim() || variations[0]?.text || '';

    if (!text && payload.currentAction !== 'wait') {
      throw new Error('A IA nao retornou uma sugestao de follow-up.');
    }

    return {
      text: text || null,
      variations: variations.length > 0 ? variations : undefined,
      aiContext: payload.aiContext,
      currentAction: payload.currentAction ?? 'send',
      currentActionReason: payload.currentActionReason ?? null,
      opportunityRecommendation: payload.opportunityRecommendation ?? 'continue',
      scheduleRecommendation: payload.scheduleRecommendation ?? null,
      generationId: payload.generationId ?? null,
      nextAction: payload.nextAction ?? null,
      provider: payload.provider ?? null,
      model: payload.model ?? null,
      fallback_used: payload.fallback_used === true,
      v3: payload.v3 ?? undefined,
    };
  },

  async getPendingFollowUpChats(): Promise<CommWhatsAppPendingFollowUpChat[]> {
    const { data, error } = await supabase.rpc('comm_whatsapp_pending_follow_up_chats');
    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar os follow-ups pendentes.'));
    }
    return (Array.isArray(data) ? data : []) as CommWhatsAppPendingFollowUpChat[];
  },

  async refineFollowUp(chatId: string, options: {
    currentMessage: string;
    adjustmentInstruction: string;
  }): Promise<CommWhatsAppFollowUpRefinementSuggestion> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-generate-follow-up', {
      body: {
        chatId,
        mode: 'refine',
        currentMessage: options.currentMessage,
        adjustmentInstruction: options.adjustmentInstruction.trim(),
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel refinar o follow-up com IA.'));
    }

    const payload = (data ?? {}) as CommWhatsAppFollowUpRefinementSuggestion;
    if (!payload.text?.trim()) {
      throw new Error('A IA nao retornou um refinamento de follow-up valido.');
    }

    return {
      text: payload.text.trim(),
      provider: payload.provider ?? null,
      model: payload.model ?? null,
      fallback_used: payload.fallback_used === true,
    };
  },

  async previewFollowUpAgendaOrganization(options: FollowUpAgendaOrganizerOptions): Promise<FollowUpAgendaOrganizerPreview> {
    const payload = await invokeFollowUpAgendaOrganizer({ action: 'preview', options }) as { preview?: FollowUpAgendaOrganizerPreview };
    if (!payload.preview || !Array.isArray(payload.preview.changes)) {
      throw new Error('A organizacao da agenda nao retornou uma previa valida.');
    }

    return payload.preview;
  },

  async applyFollowUpAgendaOrganization(changes: FollowUpAgendaOrganizerChange[]): Promise<FollowUpAgendaOrganizerApplyResult> {
    const payload = await invokeFollowUpAgendaOrganizer({
      action: 'apply',
      changes: changes.map((change) => ({
        reminderId: change.reminderId,
        leadId: change.leadId,
        newDateTime: change.newDateTime,
      })),
    }) as Partial<FollowUpAgendaOrganizerApplyResult>;
    return {
      applied: typeof payload.applied === 'number' ? payload.applied : 0,
      skipped: typeof payload.skipped === 'number' ? payload.skipped : 0,
    };
  },

  async rewriteMessage(options: {
    message: string;
    chatId?: string | null;
    tone?: CommWhatsAppRewriteTone;
    customInstructions?: string;
  }): Promise<CommWhatsAppRewriteSuggestion> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-rewrite-message', {
      body: {
        message: options.message,
        chatId: options.chatId ?? null,
        tone: options.tone ?? 'grammar',
        customInstructions: options.customInstructions?.trim() || '',
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel reescrever a mensagem com IA.'));
    }

    const payload = (data ?? {}) as CommWhatsAppRewriteSuggestion;
    if (!payload.text?.trim()) {
      throw new Error('A IA nao retornou uma reescrita valida.');
    }

    return {
      text: payload.text.trim(),
      provider: payload.provider ?? null,
      model: payload.model ?? null,
      fallback_used: payload.fallback_used === true,
    };
  },

  async suggestReply(options: {
    chatId: string;
    composerDraft?: string;
    mode?: 'suggest_reply' | 'complete_draft';
  }): Promise<CommWhatsAppReplySuggestion> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-suggest-reply', {
      body: {
        chatId: options.chatId,
        composerDraft: options.composerDraft ?? '',
        mode: options.mode,
      },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel sugerir uma resposta com IA.'));
    }

    const payload = (data ?? {}) as CommWhatsAppReplySuggestion;
    if (!payload.text?.trim()) {
      throw new Error('A IA nao retornou uma sugestao valida.');
    }

    return {
      text: payload.text.trim(),
      mode: payload.mode ?? options.mode,
      provider: payload.provider ?? null,
      model: payload.model ?? null,
      fallback_used: payload.fallback_used === true,
    };
  },

  async critiqueAttendance(options: { chatId: string }): Promise<CommWhatsAppAttendanceCritique> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-critique-attendance', {
      body: { chatId: options.chatId },
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel gerar a analise do atendimento.'));
    }

    const payload = (data ?? {}) as { critique?: CommWhatsAppAttendanceCritique };
    if (!payload.critique) {
      throw new Error('A IA nao retornou uma analise valida.');
    }

    return payload.critique;
  },

  async listAttendanceCritiques(chatId: string, limit = 5): Promise<CommWhatsAppAttendanceCritique[]> {
    const { data, error } = await supabase
      .from('comm_whatsapp_attendance_critiques')
      .select('id, chat_id, generated_by, generated_at, provider, model, session_started_at, session_ended_at, message_count, critique')
      .eq('chat_id', chatId)
      .order('generated_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel carregar as analises deste atendimento.'));
    }

    return (data ?? []).map((row: Record<string, unknown>) => {
      const critique = (row.critique ?? {}) as Record<string, unknown>;
      return {
        id: row.id as string,
        chatId: row.chat_id as string,
        generatedBy: (row.generated_by as string | null) ?? null,
        generatedAt: row.generated_at as string,
        provider: row.provider as string,
        model: row.model as string,
        sessionStartedAt: row.session_started_at as string,
        sessionEndedAt: row.session_ended_at as string,
        messageCount: Number(row.message_count ?? 0),
        resumo: (critique.resumo as string) ?? '',
        avaliacaoGeral: (critique.avaliacao_geral as CommWhatsAppAttendanceCritique['avaliacaoGeral']) ?? 'regular',
        pontosFortes: Array.isArray(critique.pontos_fortes) ? (critique.pontos_fortes as string[]) : [],
        pontosDeAtencao: Array.isArray(critique.pontos_de_atencao) ? (critique.pontos_de_atencao as string[]) : [],
        erros: Array.isArray(critique.erros) ? (critique.erros as string[]) : [],
      };
    });
  },

  async retryMediaMessage(messageId: string, options: { clientRequestId?: string } = {}): Promise<{ messageId: string | null; status: string }> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-retry-message', {
      body: { messageId, clientRequestId: options.clientRequestId?.trim() || '' },
    });

    if (error) {
      await throwSendInvokeError(error, 'Nao foi possivel reenviar a midia no WhatsApp.');
    }

    const payload = (data ?? {}) as { messageId?: string | null; status?: string };
    return {
      messageId: payload.messageId ?? null,
      status: payload.status ?? 'pending',
    };
  },

  async sendMediaMessage(params: {
    chatId: string;
    kind: CommWhatsAppMediaSendKind;
    file: File;
    caption?: string;
    durationSeconds?: number;
    waveform?: string;
    clientRequestId?: string;
    quotedMessageId?: string;
    quotedPreviewText?: string;
    quotedType?: string;
    quotedAuthorPhone?: string;
    onUploadProgress?: (progress: number | null) => void;
    signal?: AbortSignal;
  }): Promise<CommWhatsAppSendResult> {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError) {
      throw new Error(await getSupabaseErrorMessage(sessionError, 'Nao foi possivel autenticar o envio de midia.'));
    }

    if (!session?.access_token) {
      throw new Error('Sua sessao expirou. Entre novamente para enviar midia.');
    }

    const form = new FormData();
    form.append('chatId', params.chatId);
    form.append('type', params.kind);
    form.append('clientRequestId', params.clientRequestId?.trim() || '');
    form.append('caption', params.caption?.trim() || '');
    form.append('quotedMessageId', params.quotedMessageId?.trim() || '');
    form.append('quotedPreviewText', params.quotedPreviewText?.trim() || '');
    form.append('quotedType', params.quotedType?.trim() || '');
    form.append('quotedAuthorPhone', params.quotedAuthorPhone?.trim() || '');
    if (typeof params.durationSeconds === 'number' && Number.isFinite(params.durationSeconds)) {
      form.append('durationSeconds', String(Math.max(0, Math.round(params.durationSeconds))));
    }
    if (params.waveform?.trim()) {
      form.append('waveform', params.waveform.trim());
    }
    form.append('file', params.file, params.file.name);

    return await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;

      const finalize = (callback: () => void) => {
        if (settled) return;
        settled = true;
        params.signal?.removeEventListener('abort', handleAbort);
        callback();
      };

      const handleAbort = () => {
        if (xhr.readyState !== XMLHttpRequest.DONE) {
          xhr.abort();
        }
      };

      if (params.signal?.aborted) {
        reject(new Error('Envio de midia cancelado.'));
        return;
      }

      params.signal?.addEventListener('abort', handleAbort, { once: true });

      xhr.open('POST', `${supabaseFunctionsUrl}/comm-whatsapp-send`);
      xhr.setRequestHeader('Authorization', `Bearer ${session.access_token}`);
      xhr.responseType = 'text';
      xhr.timeout = 120000;

      xhr.upload.onprogress = (event) => {
        if (!params.onUploadProgress) {
          return;
        }

        if (event.lengthComputable && event.total > 0) {
          params.onUploadProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        } else {
          params.onUploadProgress(null);
        }
      };

      xhr.onload = () => {
        params.onUploadProgress?.(100);

        let payload: Record<string, unknown> = {};
        try {
          payload = xhr.responseText ? (JSON.parse(xhr.responseText) as Record<string, unknown>) : {};
        } catch {
          payload = {};
        }

        if (xhr.status < 200 || xhr.status >= 300) {
          const message =
            typeof payload.error === 'string' && payload.error.trim()
              ? payload.error.trim()
              : 'Nao foi possivel enviar a midia no WhatsApp.';
          finalize(() => reject(payload.ambiguous === true
            ? new CommWhatsAppAmbiguousSendError(message)
            : new Error(message)));
          return;
        }

        try {
          const result = parseSendResponse(payload);
          finalize(() => resolve(result));
        } catch (error) {
          finalize(() => reject(error));
        }
      };

      xhr.onerror = () => {
        // A conexão pode ter caído depois que o servidor já processou o envio -
        // não dá para confirmar que a mídia não chegou ao WhatsApp.
        finalize(() => reject(new CommWhatsAppAmbiguousSendError('Falha de rede ao enviar a midia no WhatsApp. Confirmando envio...')));
      };

      xhr.ontimeout = () => {
        finalize(() => reject(new CommWhatsAppMediaSendTimeoutError()));
      };

      xhr.onabort = () => {
        finalize(() => reject(new Error('Envio de midia cancelado.')));
      };

      xhr.send(form);
    });
  },

  async sendRemoteMediaMessage(params: {
    chatId: string;
    kind: 'image' | 'video' | 'document';
    remoteUrl: string;
    fileName?: string;
    mimeType?: string;
    caption?: string;
    clientRequestId?: string;
    quotedMessageId?: string;
    quotedPreviewText?: string;
    quotedType?: string;
    quotedAuthorPhone?: string;
  }): Promise<CommWhatsAppSendResult> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-send', {
      body: {
        chatId: params.chatId,
        type: params.kind,
        caption: params.caption?.trim() || '',
        remoteUrl: params.remoteUrl,
        fileName: params.fileName?.trim() || '',
        mimeType: params.mimeType?.trim() || '',
        clientRequestId: params.clientRequestId?.trim() || '',
        quotedMessageId: params.quotedMessageId?.trim() || '',
        quotedPreviewText: params.quotedPreviewText?.trim() || '',
        quotedType: params.quotedType?.trim() || '',
        quotedAuthorPhone: params.quotedAuthorPhone?.trim() || '',
      },
    });

    if (error) {
      await throwSendInvokeError(error, 'Nao foi possivel enviar a midia remota no WhatsApp.');
    }

    return parseSendResponse(data);
  },

  async reactToMessage(params: { chatId: string; messageId: string; emoji?: string | null }): Promise<void> {
    const { error } = await supabase.functions.invoke('comm-whatsapp-react', {
      body: {
        chatId: params.chatId,
        messageId: params.messageId,
        emoji: params.emoji?.trim() || '',
      },
    });

    if (error) {
      throw new Error(await getFunctionInvokeErrorMessage(error, 'Não foi possível reagir à mensagem no WhatsApp.'));
    }
  },

  async starMessage(messageId: string, starred: boolean): Promise<{ starred: boolean; starredAt: string | null }> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-manage-message', {
      body: {
        messageId,
        action: 'star',
        starred,
      },
    });

    if (error) {
      throw new Error(await getFunctionInvokeErrorMessage(error, 'Nao foi possivel atualizar a estrela da mensagem no WhatsApp.'));
    }

    const payload = (data ?? {}) as { starred?: boolean; starredAt?: string | null };
    return {
      starred: payload.starred === true,
      starredAt: typeof payload.starredAt === 'string' ? payload.starredAt : null,
    };
  },

  async editMessage(messageId: string, text: string): Promise<{ editedText: string; editedAt: string | null }> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-manage-message', {
      body: {
        messageId,
        action: 'edit',
        text,
      },
    });

    if (error) {
      throw new Error(await getFunctionInvokeErrorMessage(error, 'Nao foi possivel editar a mensagem no WhatsApp.'));
    }

    const payload = (data ?? {}) as { editedText?: string; editedAt?: string | null };
    return {
      editedText: typeof payload.editedText === 'string' ? payload.editedText.trim() : text.trim(),
      editedAt: typeof payload.editedAt === 'string' ? payload.editedAt : null,
    };
  },

  async deleteMessage(messageId: string): Promise<{ deletedAt: string | null }> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-manage-message', {
      body: {
        messageId,
        action: 'delete',
      },
    });

    if (error) {
      throw new Error(await getFunctionInvokeErrorMessage(error, 'Nao foi possivel apagar a mensagem no WhatsApp.'));
    }

    const payload = (data ?? {}) as { deletedAt?: string | null };
    return {
      deletedAt: typeof payload.deletedAt === 'string' ? payload.deletedAt : null,
    };
  },

  async forwardMessage(messageId: string, targetChatId: string): Promise<{ messageId: string | null; status: string }> {
    const { data, error } = await supabase.functions.invoke('comm-whatsapp-manage-message', {
      body: {
        messageId,
        action: 'forward',
        targetChatId,
      },
    });

    if (error) {
      throw new Error(await getFunctionInvokeErrorMessage(error, 'Nao foi possivel encaminhar a mensagem no WhatsApp.'));
    }

    return parseSendResponse(data);
  },

  async forwardMessageToChats(messageId: string, targetChatIds: string[]): Promise<Array<{ targetChatId: string; messageId: string | null; status: string }>> {
    const uniqueTargets = Array.from(new Set(targetChatIds.map((value) => value.trim()).filter(Boolean)));

    if (uniqueTargets.length === 0) {
      return [];
    }

    const { data, error } = await supabase.functions.invoke('comm-whatsapp-manage-message', {
      body: {
        messageId,
        action: 'forward',
        targetChatIds: uniqueTargets,
      },
    });

    if (error) {
      throw new Error(await getFunctionInvokeErrorMessage(error, 'Nao foi possivel encaminhar a mensagem no WhatsApp.'));
    }

    const payload = (data ?? {}) as { forwarded?: Array<{ targetChatId?: string; messageId?: string | null; status?: string }> };
    return Array.isArray(payload.forwarded)
      ? payload.forwarded.map((item) => ({
          targetChatId: typeof item.targetChatId === 'string' ? item.targetChatId : '',
          messageId: typeof item.messageId === 'string' && item.messageId ? item.messageId : null,
          status: typeof item.status === 'string' ? item.status : 'pending',
        }))
      : [];
  },

  async resolveMediaObjectUrl(params: { mediaId?: string | null; mediaUrl?: string | null; forceRefresh?: boolean }): Promise<string | null> {
    const mediaId = params.mediaId?.trim();
    if (!mediaId) {
      return params.mediaUrl?.trim() || null;
    }

    if (params.forceRefresh) {
      mediaObjectUrlFailureCache.clear(mediaId);
    } else {
      const previousFailure = mediaObjectUrlFailureCache.get(mediaId);
      if (previousFailure) {
        throw previousFailure instanceof Error ? previousFailure : new Error('Nao foi possivel carregar a midia do WhatsApp.');
      }
    }

    const cached = mediaObjectUrlCache.get(mediaId);
    if (cached) {
      cached.referenceCount += 1;
      if (cached.releaseTimer !== null) {
        window.clearTimeout(cached.releaseTimer);
        cached.releaseTimer = null;
      }
      return cached.promise;
    }

    const entry: MediaObjectUrlCacheEntry = {
      promise: Promise.resolve(''),
      objectUrl: null,
      referenceCount: 1,
      releaseTimer: null,
    };
    const promise = (async () => {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError) {
        throw new Error(await getSupabaseErrorMessage(sessionError, 'Nao foi possivel autenticar a midia do WhatsApp.'));
      }

      if (!session?.access_token) {
        throw new Error('Sua sessao expirou. Entre novamente para carregar a midia.');
      }

      const fetchMedia = () => fetch(
        `${supabaseFunctionsUrl}/comm-whatsapp-media?mediaId=${encodeURIComponent(mediaId)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
          },
        },
      );

      let response = await fetchMedia();
      for (const delay of MEDIA_PENDING_RETRY_DELAYS_MS) {
        if (response.status !== 409) break;
        const payload = await response.clone().json().catch(() => null);
        if (payload?.code !== 'media_pending') break;
        await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
        response = await fetchMedia();
      }

      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        const responseError = new Error(
          typeof payload?.error === 'string' && payload.error.trim()
            ? payload.error.trim()
            : 'Nao foi possivel carregar a midia do WhatsApp.',
        );
        Object.assign(responseError, { status: response.status });
        throw responseError;
      }

      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      entry.objectUrl = objectUrl;
      return objectUrl;
    })().catch((error) => {
      if (mediaObjectUrlCache.get(mediaId) === entry) {
        mediaObjectUrlCache.delete(mediaId);
      }
      if (isUnavailableMediaError(error)) {
        mediaObjectUrlFailureCache.remember(mediaId, error);
      }
      throw error;
    });

    entry.promise = promise;
    mediaObjectUrlCache.set(mediaId, entry);

    return promise;
  },

  releaseMediaObjectUrl(mediaId?: string | null) {
    const normalizedMediaId = mediaId?.trim();
    if (!normalizedMediaId) {
      return;
    }

    const entry = mediaObjectUrlCache.get(normalizedMediaId);
    if (!entry) {
      return;
    }

    entry.referenceCount = Math.max(0, entry.referenceCount - 1);
    if (entry.referenceCount > 0 || entry.releaseTimer !== null) {
      return;
    }

    entry.releaseTimer = window.setTimeout(() => {
      entry.releaseTimer = null;
      if (mediaObjectUrlCache.get(normalizedMediaId) !== entry || entry.referenceCount > 0) {
        return;
      }

      mediaObjectUrlCache.delete(normalizedMediaId);
      if (entry.objectUrl) {
        URL.revokeObjectURL(entry.objectUrl);
        entry.objectUrl = null;
        return;
      }

      void entry.promise
        .then((objectUrl) => URL.revokeObjectURL(objectUrl))
        .catch(() => undefined);
    }, MEDIA_OBJECT_URL_RELEASE_GRACE_MS);
  },

  async uploadScheduledMessageMedia(file: File): Promise<ScheduledMediaUpload> {
    if (file.size <= 0 || file.size > MAX_SCHEDULED_MEDIA_BYTES) {
      throw new Error('O anexo deve ter entre 1 byte e 20 MB.');
    }
    const descriptor = scheduledMediaUploadDescriptor(file);
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      throw new Error('Sua sessão expirou. Entre novamente para anexar a mídia.');
    }
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'arquivo';
    const path = `ui/${userData.user.id}/${crypto.randomUUID()}-${safeName}`;
    const { error: uploadError } = await supabase.storage
      .from(SCHEDULED_MEDIA_BUCKET)
      .upload(path, file, { contentType: descriptor.mimeType, upsert: false });
    if (uploadError) {
      throw new Error(await getSupabaseErrorMessage(uploadError, 'Não foi possível enviar o anexo da mensagem agendada.'));
    }
    return {
      ...descriptor,
      url: `${SCHEDULED_MEDIA_URL_PREFIX}${path}`,
      filename: file.name,
      sizeBytes: file.size,
    };
  },

  async scheduleMessage(input: {
    channelId: string;
    chatId?: string | null;
    phoneDigits: string;
    scheduledAt: string;
    messageType?: string;
    textContent?: string | null;
    mediaUrl?: string | null;
    mediaMimeType?: string | null;
    mediaFileName?: string | null;
    recurrence?: string;
    recurrenceConfig?: Record<string, unknown>;
    recurrenceEndsAt?: string | null;
    leadId?: string | null;
    contractId?: string | null;
    label?: string | null;
    notes?: string | null;
    cancelOnInboundMessage?: boolean;
  }): Promise<string> {
    if (input.chatId) {
      const { data: chat } = await supabase
        .from('comm_whatsapp_chats')
        .select('id,is_group')
        .eq('id', input.chatId)
        .maybeSingle();
      if (chat?.is_group === true) {
        const { data, error } = await supabase.rpc('create_comm_whatsapp_group_scheduled_message' as never, {
          p_channel_id: input.channelId,
          p_chat_id: input.chatId,
          p_scheduled_at: input.scheduledAt,
          p_message_type: input.messageType ?? 'text',
          p_text_content: input.textContent ?? null,
          p_media_url: input.mediaUrl ?? null,
          p_media_mime_type: input.mediaMimeType ?? null,
          p_media_file_name: input.mediaFileName ?? null,
          p_recurrence: input.recurrence ?? 'none',
          p_recurrence_config: input.recurrenceConfig ?? {},
          p_recurrence_ends_at: input.recurrenceEndsAt ?? null,
          p_label: input.label ?? null,
          p_notes: input.notes ?? null,
          p_max_attempts: 3,
          p_cancel_on_inbound_message: input.cancelOnInboundMessage ?? false,
        } as never);
        if (error) {
          throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel agendar a mensagem no grupo.'));
        }
        return data as string;
      }
    }

    const { error, data } = await supabase.rpc('create_scheduled_message_for_chat', {
      p_channel_id: input.channelId,
      p_phone_digits: input.phoneDigits,
      p_scheduled_at: input.scheduledAt,
      p_message_type: input.messageType ?? 'text',
      p_text_content: input.textContent ?? null,
      p_media_url: input.mediaUrl ?? null,
      p_media_mime_type: input.mediaMimeType ?? null,
      p_media_file_name: input.mediaFileName ?? null,
      p_recurrence: input.recurrence ?? 'none',
      p_recurrence_config: input.recurrenceConfig ?? {},
      p_recurrence_ends_at: input.recurrenceEndsAt ?? null,
      p_lead_id: input.leadId ?? null,
      p_contract_id: input.contractId ?? null,
      p_label: input.label ?? null,
      p_notes: input.notes ?? null,
      p_max_attempts: 3,
      p_cancel_on_inbound_message: input.cancelOnInboundMessage ?? false,
      p_chat_id: input.chatId ?? null,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel agendar a mensagem.'));
    }

    return data as string;
  },

  async scheduleSequence(input: CreateScheduledSequenceInput): Promise<string> {
    const { data, error } = await supabase.rpc('create_scheduled_message_sequence' as never, {
      p_channel_id: input.channelId,
      p_phone_digits: input.phoneDigits,
      p_scheduled_at: input.scheduledAt,
      p_steps: serializeScheduledSequenceSteps(input.steps),
      p_chat_id: input.chatId ?? null,
      p_lead_id: input.leadId ?? null,
      p_contract_id: input.contractId ?? null,
      p_reminder_id: input.reminderId ?? null,
      p_label: input.label ?? null,
      p_cancel_on_inbound_message: input.cancelOnInboundMessage ?? true,
    } as never);
    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível criar a sequência de mensagens.'));
    }
    return data as string;
  },

  async updateScheduledSequence(sequenceId: string, input: UpdateScheduledSequenceInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('update_scheduled_message_sequence' as never, {
      p_sequence_id: sequenceId,
      p_scheduled_at: input.scheduledAt,
      p_steps: serializeScheduledSequenceSteps(input.steps),
      p_label: input.label ?? null,
      p_cancel_on_inbound_message: input.cancelOnInboundMessage ?? true,
    } as never);
    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível atualizar a sequência.'));
    }
    return data as boolean;
  },

  async listScheduledSequences(options?: {
    channelId?: string;
    chatId?: string;
    phoneDigits?: string;
    leadId?: string;
    status?: string;
    statuses?: readonly string[];
    limit?: number;
    offset?: number;
  }): Promise<CommWhatsAppScheduledSequence[]> {
    try {
      const data = await executeScheduledRead(async () => {
        await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar as sequências agendadas.' });

        const loadPage = async (select: string) => {
          let query = supabase
            .from('comm_whatsapp_scheduled_sequences' as never)
            .select(select)
            .order('scheduled_at', { ascending: false })
            .order('id', { ascending: true });
          if (options?.channelId) query = query.eq('channel_id', options.channelId);
          if (options?.chatId) query = query.eq('chat_id', options.chatId);
          if (options?.phoneDigits) query = query.eq('phone_digits', options.phoneDigits);
          if (options?.leadId) query = query.eq('lead_id', options.leadId);
          if (options?.statuses?.length) {
            query = query.in('status', [...options.statuses]);
          } else if (options?.status) {
            query = query.eq('status', options.status);
          }
          const from = options?.offset ?? 0;
          const to = options?.limit ? from + options.limit - 1 : from + 99;
          const result = await query.range(from, to);
          if (result.error) throw result.error;
          return result.data;
        };

        try {
          return await loadPage(SCHEDULED_SEQUENCE_SELECT);
        } catch (error) {
          if (!isScheduledNestedSelectError(error)) throw error;
          return loadPage(SCHEDULED_SEQUENCE_FALLBACK_SELECT);
        }
      });

      return ((data ?? []) as unknown as ScheduledSequenceRow[]).map(mapScheduledSequenceRow);
    } catch (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível listar as sequências.'));
    }
  },

  async countScheduledSequences(options?: {
    channelId?: string;
    chatId?: string;
    phoneDigits?: string;
    leadId?: string;
    statuses?: readonly string[];
  }): Promise<number> {
    try {
      return await executeScheduledRead(async () => {
        await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para contar as sequências agendadas.' });

        let query = supabase
          .from('comm_whatsapp_scheduled_sequences' as never)
          .select('id', { count: 'exact', head: true });
        if (options?.channelId) query = query.eq('channel_id', options.channelId);
        if (options?.chatId) query = query.eq('chat_id', options.chatId);
        if (options?.phoneDigits) query = query.eq('phone_digits', options.phoneDigits);
        if (options?.leadId) query = query.eq('lead_id', options.leadId);
        if (options?.statuses?.length) query = query.in('status', [...options.statuses]);
        const result = await query;
        if (result.error) throw result.error;
        return result.count ?? 0;
      });
    } catch (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível contar as sequências.'));
    }
  },

  async cancelScheduledSequence(sequenceId: string, reason?: string): Promise<boolean> {
    const { data, error } = await supabase.rpc('cancel_scheduled_message_sequence' as never, {
      p_sequence_id: sequenceId,
      p_reason: reason ?? null,
    } as never);
    if (error) throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível cancelar a sequência.'));
    return data as boolean;
  },

  async retryScheduledSequence(sequenceId: string): Promise<boolean> {
    const { data, error } = await supabase.rpc('retry_scheduled_message_sequence' as never, {
      p_sequence_id: sequenceId,
    } as never);
    if (error) throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível retomar a sequência.'));
    return data as boolean;
  },

  async listScheduledMessages(options?: {
    channelId?: string;
    chatId?: string;
    phoneDigits?: string;
    status?: string;
    statuses?: readonly string[];
    createdBy?: string;
    leadId?: string;
    limit?: number;
    offset?: number;
  }): Promise<CommWhatsAppScheduledMessage[]> {
    try {
      const data = await executeScheduledRead(async () => {
        await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para carregar as mensagens agendadas.' });

        const loadPage = async (select: string) => {
          let query = supabase
            .from('comm_whatsapp_scheduled_messages')
            .select(select)
            .order('scheduled_at', { ascending: false })
            .order('id', { ascending: true });

          if (options?.channelId) {
            query = query.eq('channel_id', options.channelId);
          }
          if (options?.chatId) {
            query = query.eq('chat_id', options.chatId);
          }
          if (options?.phoneDigits) {
            query = query.eq('phone_digits', options.phoneDigits);
          }
          if (options?.statuses?.length) {
            query = query.in('status', [...options.statuses]);
          } else if (options?.status) {
            query = query.eq('status', options.status);
          }
          if (options?.createdBy) {
            query = query.eq('created_by', options.createdBy);
          }
          if (options?.leadId) {
            query = query.eq('lead_id', options.leadId);
          }

          const from = options?.offset ?? 0;
          const to = options?.limit ? from + options.limit - 1 : from + 99;
          const result = await query.range(from, to);
          if (result.error) throw result.error;
          return result.data;
        };

        try {
          return await loadPage(SCHEDULED_MESSAGE_SELECT);
        } catch (error) {
          if (!isScheduledNestedSelectError(error)) throw error;
          return loadPage(SCHEDULED_MESSAGE_FALLBACK_SELECT);
        }
      });

      return (data ?? []) as unknown as CommWhatsAppScheduledMessage[];
    } catch (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel listar mensagens agendadas.'));
    }
  },

  async countScheduledMessages(options?: {
    channelId?: string;
    chatId?: string;
    phoneDigits?: string;
    statuses?: readonly string[];
    createdBy?: string;
    leadId?: string;
  }): Promise<number> {
    try {
      return await executeScheduledRead(async () => {
        await waitForSupabaseSession({ errorMessage: 'Sua sessão expirou. Entre novamente para contar as mensagens agendadas.' });

        let query = supabase
          .from('comm_whatsapp_scheduled_messages')
          .select('id', { count: 'exact', head: true });
        if (options?.channelId) query = query.eq('channel_id', options.channelId);
        if (options?.chatId) query = query.eq('chat_id', options.chatId);
        if (options?.phoneDigits) query = query.eq('phone_digits', options.phoneDigits);
        if (options?.statuses?.length) query = query.in('status', [...options.statuses]);
        if (options?.createdBy) query = query.eq('created_by', options.createdBy);
        if (options?.leadId) query = query.eq('lead_id', options.leadId);
        const result = await query;
        if (result.error) throw result.error;
        return result.count ?? 0;
      });
    } catch (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível contar as mensagens agendadas.'));
    }
  },

  async updateScheduledMessage(id: string, input: {
    scheduledAt: string;
    messageType: string;
    textContent: string | null;
    mediaUrl: string | null;
    mediaMimeType: string | null;
    mediaFileName: string | null;
    recurrence: string;
    recurrenceConfig: Record<string, unknown>;
    recurrenceEndsAt: string | null;
    label: string | null;
    cancelOnInboundMessage: boolean;
  }): Promise<void> {
    const { data, error } = await supabase
      .from('comm_whatsapp_scheduled_messages')
      .update({
        scheduled_at: input.scheduledAt,
        message_type: input.messageType,
        text_content: input.textContent,
        media_url: input.mediaUrl,
        media_mime_type: input.mediaMimeType,
        media_file_name: input.mediaFileName,
        recurrence: input.recurrence,
        recurrence_config: input.recurrenceConfig,
        recurrence_ends_at: input.recurrence === 'none' ? null : input.recurrenceEndsAt,
        next_run_at: input.recurrence === 'none' ? null : input.scheduledAt,
        label: input.label,
        cancel_on_inbound_message: input.cancelOnInboundMessage,
      })
      .eq('id', id)
      .eq('status', 'scheduled')
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel atualizar a mensagem agendada.'));
    }
    if (!data) {
      throw new Error('Esta mensagem não está mais disponível para edição.');
    }
  },

  async cancelScheduledMessage(id: string, reason?: string): Promise<boolean> {
    const { error, data } = await supabase.rpc('cancel_scheduled_message', {
      p_message_id: id,
      p_reason: reason ?? null,
    });

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel cancelar a mensagem agendada.'));
    }

    return data as boolean;
  },

  async deleteScheduledMessage(id: string): Promise<void> {
    const { error } = await supabase
      .from('comm_whatsapp_scheduled_messages')
      .delete()
      .eq('id', id);

    if (error) {
      throw new Error(await getSupabaseErrorMessage(error, 'Nao foi possivel excluir a mensagem agendada.'));
    }
  },
};
