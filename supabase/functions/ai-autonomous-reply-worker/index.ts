import { splitIntoBubbles } from '../_shared/outgoing-bubbles.ts';
import { createWhatsAppDispatch, dispatchWhatsAppText, isWhatsAppDispatchPaused, readWhatsAppTransport } from '../_shared/comm-whatsapp/transport.ts';
import { getAutonomousFailureAction, getAutonomousRetryDelayMs } from '../_shared/ai-autonomous-reply-failure.ts';
import { getAiProviderFailure } from '../_shared/ai-provider-http.ts';
import { generateAttendanceTurn } from '../_shared/autonomous-attendance-v2/generate-turn.ts';
import { V2_DEPLOYMENT_VERSION, V2_MODEL_PROFILE, V2_ADVISOR_NAME, V2_STYLE_LIBRARY } from '../_shared/autonomous-attendance-v2/deployment.ts';
import { groupV2ReplyMessages } from '../_shared/autonomous-attendance-v2/domain/reply-messages.ts';
import { confirmed, initialState, isRecord } from '../_shared/autonomous-attendance-v2/domain/state.ts';
import { legacyEvidenceMessageIds, restoreV2State, runV2Turn } from '../_shared/autonomous-attendance-v2/domain/turn.ts';
import { generateTextForFeature } from '../_shared/ai-router.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { isServiceRoleRequest } from '../_shared/dashboard-auth.ts';
import { assertContactPermissionForSend } from '../_shared/contact-permissions.ts';
import { transcribeAudioWithRouting } from '../_shared/ai-router.ts';
import {
  cacheCommWhatsAppMedia,
  corsHeaders,
  extractPhoneFromChatId,
  extractWhapiMessageId,
  ensurePrimaryChannel,
  formatPhoneLabel,
  getNowIso,
  getWhapiToken,
  persistCommWhatsAppMessage,
  readResponsePayload,
  resolveCommWhatsAppCanonicalChatRouteByUuid,
  resolveWhapiOutboundDeliveryStatus,
  type CommWhatsAppCanonicalChatRoute,
} from '../_shared/comm-whatsapp.ts';
import { getMessageContent, type MessageRow } from '../_shared/comm-whatsapp-transcript.ts';
import { getLatestAutonomousInboundMessageId, isAutonomousReplyStale, orderAutonomousConversationalMessages } from '../_shared/ai-autonomous-reply-staleness.ts';
import type { HandoffCode, AutonomousMessageRow } from '../_shared/autonomous-attendance-v2/domain/types.ts';

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' };
const MAX_JOBS_PER_RUN = 10;
const CONVERSATION_HISTORY_LIMIT = 100;
const MESSAGE_SEND_DELAY_MS = 1200;
const INLINE_DUE_WAIT_LIMIT_MS = 20_000;
const AUTONOMOUS_WHAPI_REQUEST_TIMEOUT_MS = 20_000;

type WorkerRequestBody = {
  action?: string;
  sample?: string;
  source?: string;
  chatId?: string;
  waitUntilDue?: boolean;
};

type AutonomousHistoryMessageRow = MessageRow & {
  metadata: unknown;
  created_at: string;
  media_id: string | null;
  media_url: string | null;
  media_mime_type: string | null;
  media_file_name: string | null;
  transcription_status: string | null;
  transcription_error: string | null;
};

async function hasNewInboundMessageSincePrompt(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  chatId: string;
  promptInboundMessageId: string;
}): Promise<boolean> {
  const { supabaseAdmin, chatId, promptInboundMessageId } = params;
  const { data, error } = await supabaseAdmin
    .from('comm_whatsapp_messages')
    .select('id, direction, message_type, delivery_status, text_content, message_at, created_at, media_caption, transcription_text')
    .eq('chat_id', chatId)
    .eq('direction', 'inbound')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(CONVERSATION_HISTORY_LIMIT);

  if (error) throw new Error(`Erro ao verificar mensagem recebida mais recente: ${error.message}`);

  return isAutonomousReplyStale(promptInboundMessageId, getLatestAutonomousInboundMessageId((data ?? []) as MessageRow[]));
}

async function cancelStaleAutonomousReplyJob(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  jobId: string;
  chatId: string;
  promptInboundMessageId: string;
}): Promise<void> {
  const { supabaseAdmin, jobId, chatId, promptInboundMessageId } = params;
  const reason = 'Resposta descartada: o cliente enviou nova mensagem durante a geracao da IA.';
  const { error } = await supabaseAdmin
    .from('ai_autonomous_reply_jobs')
    .update({ status: 'cancelled', last_error: reason })
    .eq('id', jobId)
    .eq('status', 'processing');

  if (error) throw new Error(`Erro ao descartar resposta autonoma obsoleta: ${error.message}`);

  // Reconcile explicitly. A webhook may have persisted inbound but not yet
  // scheduled its job, or a competing worker may have claimed that job.
  const scheduled = await supabaseAdmin.rpc('schedule_ai_autonomous_reply_job', { p_chat_id: chatId, p_delay_seconds: 2 });
  if (scheduled.error) throw new Error('Erro ao reagendar turno atualizado.');

  console.log('[ai-autonomous-reply-worker] resposta obsoleta descartada', {
    jobId,
    chatId,
    promptInboundMessageId,
  });
}

// Handoff -> status do lead no CRM. QUALIFICACAO_COMPLETA e RECUSOU_COTACAO
// mudam o status; FORA_DE_ESCOPO e PRECISA_HUMANO deixam como esta (nao e
// venda nem perda, so exige um humano assumir a conversa dali pra frente).
const HANDOFF_STATUS_TARGET: Record<HandoffCode, string | null> = {
  QUALIFICACAO_COMPLETA: 'Aguardando cotação',
  RECUSOU_COTACAO: 'Perdido',
  PRECISA_HUMANO: null,
};

const createAdminClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Credenciais do Supabase nao configuradas.');
  return createClient(supabaseUrl, serviceRoleKey);
};

type AutonomousRpcResult = {
  data: unknown;
  error: { message: string } | null;
};

type AutonomousRpcClient = {
  rpc: (functionName: string, args: Record<string, unknown>) => Promise<AutonomousRpcResult>;
};

const callAutonomousRpc = async (
  supabaseAdmin: ReturnType<typeof createAdminClient>,
  functionName: string,
  args: Record<string, unknown>,
): Promise<AutonomousRpcResult> => {
  const client = supabaseAdmin as unknown as AutonomousRpcClient;
  return client.rpc(functionName, args);
};

const recordAutonomousAttendanceEvent = async (params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  chatId: string;
  leadId: string;
  eventType: string;
  correlationId: string;
  qualificationStatus?: string;
  decision?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}): Promise<void> => {
  const { supabaseAdmin, chatId, leadId, eventType, correlationId, qualificationStatus, decision, metadata } = params;
  const result = await callAutonomousRpc(supabaseAdmin, 'record_ai_autonomous_attendance_event', {
    p_chat_id: chatId,
    p_lead_id: leadId,
    p_event_type: eventType,
    p_correlation_id: correlationId,
    p_qualification_status: qualificationStatus ?? null,
    p_decision: decision ?? {},
    p_qualification_state: {},
    p_metadata: metadata ?? {},
  });
  if (result.error) {
    throw new Error(`Erro ao registrar evento do atendimento autonomo: ${result.error.message}`);
  }
};

async function completeAutonomousAttendanceHandoff(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  chatId: string;
  leadId: string;
  handoffCode: HandoffCode;
  jobId: string;
  sourceId: string;
}): Promise<boolean> {
  const { supabaseAdmin, chatId, leadId, handoffCode } = params;
  const { data, error } = await callAutonomousRpc(supabaseAdmin, 'complete_ai_autonomous_turn_handoff', {
    p_chat_id: chatId,
    p_lead_id: leadId,
    p_handoff_code: handoffCode,
    p_job_id: params.jobId,
    p_source_message_id: params.sourceId,
  });
  if (error) throw new Error(`Erro ao concluir handoff do atendimento autonomo: ${error.message}`);

  const result = (Array.isArray(data) ? data[0] : data) as { status_applied?: boolean } | null;
  if (HANDOFF_STATUS_TARGET[handoffCode] && !result?.status_applied) {
    console.error('[ai-autonomous-reply-worker] status de handoff nao encontrado', {
      chatId,
      leadId,
      handoffCode,
      targetStatusName: HANDOFF_STATUS_TARGET[handoffCode],
    });
  }
  return result?.status_applied === true;
}

async function prepareAutonomousAttendanceReply(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  chatId: string;
  leadId: string;
}): Promise<{ canReply: boolean; movedToAttendance: boolean }> {
  const { supabaseAdmin, chatId, leadId } = params;
  const { data, error } = await supabaseAdmin.rpc('prepare_ai_autonomous_attendance_reply', {
    p_chat_id: chatId,
    p_lead_id: leadId,
  });
  if (error) throw new Error(`Erro ao preparar resposta do atendimento autonomo: ${error.message}`);

  const result = Array.isArray(data) ? data[0] : data;
  if (!result || typeof result.can_reply !== 'boolean') {
    throw new Error('Resposta invalida ao preparar atendimento autonomo.');
  }

  return {
    canReply: result.can_reply,
    movedToAttendance: result.moved_to_attendance === true,
  };
}

const isAudioMessage = (messageType: string | null | undefined) => {
  const kind = (messageType ?? '').trim().toLowerCase();
  return kind === 'audio' || kind === 'voice';
};

async function ensureAudioTranscriptionForAutonomousReply(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  row: AutonomousHistoryMessageRow;
  jobId: string;
  chatId: string;
  leadId: string;
}): Promise<AutonomousHistoryMessageRow> {
  const { supabaseAdmin, row, jobId, chatId, leadId } = params;
  if (row.direction !== 'inbound' || !isAudioMessage(row.message_type) || row.transcription_text?.trim()) {
    return row;
  }

  const token = getWhapiToken();

  console.log('[ai-autonomous-reply-worker] transcricao automatica de audio iniciada', {
    jobId,
    chatId,
    leadId,
    messageId: row.id,
    messageType: row.message_type,
    transcriptionStatus: row.transcription_status ?? null,
  });

  await supabaseAdmin
    .from('comm_whatsapp_messages')
    .update({
      transcription_status: 'processing',
      transcription_error: null,
      transcription_updated_at: new Date().toISOString(),
    })
    .eq('id', row.id);

  try {
    const media = await cacheCommWhatsAppMedia(supabaseAdmin, {
      token,
      mediaId: row.media_id,
      mediaUrl: row.media_url,
      fallbackFileName: row.media_file_name,
      fallbackMimeType: row.media_mime_type,
    });

    const transcription = await transcribeAudioWithRouting({
      supabaseAdmin,
      audioBlob: media.blob,
      fileName: media.fileName,
      mimeType: media.mimeType,
      prompt: 'Transcreva o audio do WhatsApp em portugues do Brasil, preservando nomes, numeros e contexto comercial.',
    });

    await supabaseAdmin
      .from('comm_whatsapp_messages')
      .update({
        transcription_text: transcription.text,
        transcription_status: 'completed',
        transcription_provider: transcription.provider,
        transcription_model: transcription.model,
        transcription_error: null,
        transcription_updated_at: new Date().toISOString(),
      })
      .eq('id', row.id);

    console.log('[ai-autonomous-reply-worker] transcricao automatica de audio concluida', {
      jobId,
      chatId,
      leadId,
      messageId: row.id,
      provider: transcription.provider,
      model: transcription.model,
      fallbackUsed: transcription.fallbackUsed,
      transcriptionCharacters: transcription.text.length,
    });

    return {
      ...row,
      transcription_text: transcription.text,
      transcription_status: 'completed',
      transcription_error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await supabaseAdmin
      .from('comm_whatsapp_messages')
      .update({
        transcription_status: 'failed',
        transcription_error: message,
        transcription_updated_at: new Date().toISOString(),
      })
      .eq('id', row.id);

    console.error('[ai-autonomous-reply-worker] falha na transcricao automatica de audio', {
      jobId,
      chatId,
      leadId,
      messageId: row.id,
      error: message,
    });

    throw new Error(`Falha ao transcrever audio para resposta autonoma: ${message}`);
  }
}

async function sendAutonomousWhatsAppText(params: {
  supabaseAdmin: ReturnType<typeof createAdminClient>;
  channelId: string;
  chatRoute: CommWhatsAppCanonicalChatRoute;
  text: string;
  channelPhone: string | null;
  channelName: string | null;
  idempotencyKey: string;
  beforeSend: () => Promise<boolean>;
}): Promise<string> {
  const { supabaseAdmin, chatRoute, text, channelId, channelPhone, channelName } = params;

  const token = getWhapiToken();
  const transport = await readWhatsAppTransport(supabaseAdmin);
  if (transport.provider === 'whapi' && !token) throw new Error('Token do WhatsApp não configurado.');

  const chatId = chatRoute.externalChatId;
  const phoneDigits = chatRoute.phoneNumber || extractPhoneFromChatId(chatId);
  await assertContactPermissionForSend(supabaseAdmin, phoneDigits, 'service_reply');
  if (!await params.beforeSend()) return '';
  const turnChanged = new Error('O turno de atendimento mudou antes do envio.');
  const dispatch = await createWhatsAppDispatch(supabaseAdmin, {
    state: transport,
    key: `ai:${params.idempotencyKey}`,
    phone: phoneDigits,
    channelPhone,
    beforeAttempt: async () => {
      await assertContactPermissionForSend(supabaseAdmin, phoneDigits, 'service_reply');
      if (!await params.beforeSend()) throw turnChanged;
    },
  });
  const response = await dispatchWhatsAppText(dispatch, { chatId, text, token, timeoutMs: AUTONOMOUS_WHAPI_REQUEST_TIMEOUT_MS }).catch((error: unknown) => {
    if (error === turnChanged) return null;
    throw error;
  });
  if (!response) return '';

  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw new Error(`O provedor retornou erro HTTP ${response.status}. Conferir entrega antes de tentar novamente.`);
  }

  const externalMessageId = extractWhapiMessageId(payload);
  if (!externalMessageId) {
    throw new Error('O provedor não retornou o ID da mensagem enviada.');
  }

  const deliveryStatus = resolveWhapiOutboundDeliveryStatus(payload, externalMessageId);
  const nowIso = getNowIso();
  await persistCommWhatsAppMessage(supabaseAdmin, {
    channelId,
    externalChatId: chatId,
    phoneNumber: phoneDigits || null,
    displayName: chatRoute.displayName || formatPhoneLabel(phoneDigits),
    pushName: chatRoute.pushName,
    lastMessageText: text,
    lastMessageDirection: 'outbound',
    lastMessageAt: nowIso,
    incrementUnread: false,
    externalMessageId: externalMessageId || null,
    direction: 'outbound',
    messageType: 'text',
    deliveryStatus,
    textContent: text,
    createdBy: null,
    source: 'ai_autonomous',
    senderPhone: channelPhone,
    senderName: channelName,
    statusUpdatedAt: nowIso,
    errorMessage: null,
    mediaId: null,
    mediaUrl: null,
    mediaMimeType: null,
    mediaFileName: null,
    mediaSizeBytes: null,
    mediaDurationSeconds: null,
    mediaCaption: null,
    metadata: {
      provider: 'ai_autonomous',
      contact_permission_scope: 'service_reply',
      idempotency_key: params.idempotencyKey,
    },
  });

  return externalMessageId;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Metodo nao permitido' }), { status: 405, headers: jsonHeaders });
  }

  try {
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    if (!isServiceRoleRequest(req, serviceRoleKey)) {
      return new Response(JSON.stringify({ error: 'Acesso restrito.' }), { status: 401, headers: jsonHeaders });
    }

    const supabaseAdmin = createAdminClient();
    const body = await req.json().catch(() => ({})) as WorkerRequestBody;
    if (body.action === 'readiness') {
      // Authenticated, read-only smoke check. Never claims a job or invokes WhatsApp.
      const [catalog, guard] = await Promise.all([
        supabaseAdmin.from('ai_models').select('active, deprecated_at, capabilities')
          .eq('provider', 'openai').eq('model', V2_MODEL_PROFILE.model).maybeSingle(),
        supabaseAdmin.rpc('ai_autonomous_qualification_can_complete', { p_state: {} }),
      ]);
      const ready = !catalog.error && catalog.data?.active === true && !catalog.data.deprecated_at
        && Array.isArray(catalog.data.capabilities) && catalog.data.capabilities.includes('text')
        && !guard.error && guard.data === false;
      return new Response(JSON.stringify({ ready, deploymentVersion: V2_DEPLOYMENT_VERSION, modelProfile: V2_MODEL_PROFILE,
        styleLibraryVersion: V2_STYLE_LIBRARY.version, styleExampleCount: V2_STYLE_LIBRARY.examples.length,
        engine: 'v2', paused: Deno.env.get('AUTONOMOUS_ATTENDANCE_V2_PAUSED') === 'true' }),
        { status: ready ? 200 : 503, headers: jsonHeaders });
    }
    if (body.action === 'preview') {
      // Fixed synthetic inputs only; this path never loads chats, claims jobs, saves lead state or sends WhatsApp.
      const samples: Record<string, string> = {
        complete: 'Quero plano só para mim, tenho 35 anos, moro em Niterói, não tenho CNPJ nem MEI e não tenho plano. Quero uma boa rede de atendimento.',
        missing_age: 'Quero um plano só para mim, moro em Niterói e não tenho CNPJ nem MEI.',
        cancelled: 'Eu e minha esposa temos 38 e 40 anos, moramos em Niterói, sem CNPJ nem MEI. Cancelamos nosso plano há pouco e queremos uma boa rede.',
      };
      const resumeLegacy = body.sample === 'legacy_resume';
      const sample = resumeLegacy ? 'Tenho MEI' : typeof body.sample === 'string' ? samples[body.sample] : undefined;
      if (!sample) return new Response(JSON.stringify({ error: 'Cenário de teste inválido.' }), { status: 400, headers: jsonHeaders });
      const now = new Date().toISOString();
      const messages = [{ id: 'preview-input', role: 'lead' as const, content: sample, messageAt: now, receivedAt: now }];
      const oldMessages = [
        ['ai', 'O plano seria para quem?'], ['lead', 'Para mim e minha esposa'], ['ai', 'Quais são as idades?'], ['lead', '35 e 33 anos'],
        ['ai', 'Em que cidade vocês moram?'], ['lead', 'Niterói'], ['ai', 'Vocês têm CNPJ ou MEI?'],
      ].map(([role, content], index) => ({ id: `preview-old-${index}`, role: role as 'ai' | 'lead', content,
        messageAt: new Date(Date.parse(now) - (20 - index) * 1000).toISOString(), receivedAt: new Date(Date.parse(now) - (20 - index) * 1000).toISOString() }));
      const prior = resumeLegacy ? restoreV2State({ qualification: { lives: { countStatus: 'known', count: 2, items: [
        { id: 'b1', label: 'cliente', ageStatus: 'known', age: 36 }, { id: 'b2', label: 'esposa', ageStatus: 'known', age: 34 },
      ] }, location: { cityStatus: 'known', city: 'Rio de Janeiro', state: 'RJ' } } }, {}, now) : initialState();
      const turn = await runV2Turn({ messages: resumeLegacy ? [...oldMessages, ...messages] : messages,
        previous: prior, now, configVersion: 0, advisorName: V2_ADVISOR_NAME, styleLibrary: V2_STYLE_LIBRARY, allowSplitReplies: true,
        generate: async (request) => (await generateTextForFeature({ supabaseAdmin, featureKey: 'autonomous.reply', task: 'autonomous_attendance',
          edgeFunction: 'ai-autonomous-reply-worker:preview', runtimeModelProfile: V2_MODEL_PROFILE, systemPrompt: request.systemPrompt,
          userPrompt: request.userPrompt, maxTokens: request.stage === 'interpret' ? 3200 : 500, temperature: 0,
          maxAttempts: 2, maxProviderRequestsPerAttempt: 1, retrySameResolvedModel: true, attemptTimeoutMs: 60000,
          validateOutput: (text) => { try { request.validate(text); return { valid: true }; }
            catch { return { valid: false, stopReason: 'invalid_output', message: 'Corrija o formato JSON e as evidências.' }; } },
        })).text,
      });
      return new Response(JSON.stringify({ testOnly: true, deploymentVersion: V2_DEPLOYMENT_VERSION, modelProfile: V2_MODEL_PROFILE,
        messages: turn.text.split(/\n\s*\n/), decision: turn.decision, styleTrace: turn.styleTrace,
        qualification: { ages: confirmed(turn.state, 'beneficiaries')?.map((person) => person.age), city: confirmed(turn.state, 'city'),
          companyPresence: confirmed(turn.state, 'companyPresence') } }), { status: 200, headers: jsonHeaders });
    }
    if (await isWhatsAppDispatchPaused(supabaseAdmin)) {
      return Response.json({ success: true, processed: 0, paused: true }, { headers: jsonHeaders });
    }

    const requestedChatId = typeof body.chatId === 'string' && body.chatId.trim() ? body.chatId.trim() : null;
    let nowIso = new Date().toISOString();
    console.log('[ai-autonomous-reply-worker] run iniciado', {
      nowIso,
      source: body.source ?? null,
      requestedChatId,
      waitUntilDue: body.waitUntilDue === true,
    });

    if (requestedChatId && body.waitUntilDue === true) {
      const { data: pendingJob, error: pendingJobError } = await supabaseAdmin
        .from('ai_autonomous_reply_jobs')
        .select('id, scheduled_at')
        .eq('chat_id', requestedChatId)
        .eq('status', 'pending')
        .order('scheduled_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (pendingJobError) throw new Error(`Erro ao buscar job do chat para debounce: ${pendingJobError.message}`);

      const scheduledAtMs = pendingJob?.scheduled_at ? new Date(pendingJob.scheduled_at).getTime() : 0;
      const waitMs = Math.max(0, scheduledAtMs - Date.now());

      if (pendingJob && waitMs > 0 && waitMs <= INLINE_DUE_WAIT_LIMIT_MS) {
        console.log('[ai-autonomous-reply-worker] aguardando debounce curto do chat', {
          chatId: requestedChatId,
          jobId: pendingJob.id,
          scheduledAt: pendingJob.scheduled_at,
          waitMs,
        });
        await new Promise((resolve) => setTimeout(resolve, waitMs + 250));
        nowIso = new Date().toISOString();
      }
    }

    const recovery = await callAutonomousRpc(supabaseAdmin, 'recover_stalled_ai_autonomous_jobs', {});
    if (recovery.error) throw new Error('Erro ao recuperar fila interrompida.');

    let jobsQuery = supabaseAdmin
      .from('ai_autonomous_reply_jobs')
      .select('*')
      .eq('status', 'pending')
      .lte('scheduled_at', nowIso)
      .order('scheduled_at', { ascending: true })
      .limit(requestedChatId ? 1 : MAX_JOBS_PER_RUN);

    if (requestedChatId) {
      jobsQuery = jobsQuery.eq('chat_id', requestedChatId);
    }

    const { data: jobs, error: jobsError } = await jobsQuery;

    if (jobsError) throw new Error(`Erro ao buscar jobs pendentes: ${jobsError.message}`);
    if (!jobs || jobs.length === 0) {
      console.log('[ai-autonomous-reply-worker] nenhum job pendente vencido', { nowIso });
      return new Response(JSON.stringify({ success: true, processed: 0 }), { status: 200, headers: jsonHeaders });
    }
    console.log('[ai-autonomous-reply-worker] jobs pendentes encontrados', {
      count: jobs.length,
      jobIds: jobs.map((job: { id: string }) => job.id),
    });

    const channel = await ensurePrimaryChannel(supabaseAdmin);
    let processed = 0;

    for (const job of jobs) {
      const { data: claimed } = await supabaseAdmin
        .from('ai_autonomous_reply_jobs')
        .update({ status: 'processing', attempts: (job.attempts ?? 0) + 1 })
        .eq('id', job.id)
        .eq('status', 'pending')
        .lte('scheduled_at', nowIso)
        .select('id')
        .maybeSingle();

      // Reagendado (nova mensagem inbound empurrou scheduled_at) entre a
      // busca e a tentativa de captura deste job — pula, o job seguinte
      // (com o novo scheduled_at) sera pego numa proxima execucao do cron.
      if (!claimed) {
        console.log('[ai-autonomous-reply-worker] job nao capturado; possivelmente reagendado', {
          jobId: job.id,
          chatId: job.chat_id,
          scheduledAt: job.scheduled_at,
        });
        continue;
      }

      console.log('[ai-autonomous-reply-worker] job capturado', {
        jobId: job.id,
        chatId: job.chat_id,
        leadId: job.lead_id ?? null,
        scheduledAt: job.scheduled_at,
        attempts: (job.attempts ?? 0) + 1,
      });

      let conversationLockAcquired = false;
      const jobStartedAt = Date.now();
      let deliveryAttemptStarted = false;
      let failureLeadId: string | null = job.lead_id;
      let failureSourceId: string | null = null;
      try {
        const { data: chat, error: chatError } = await supabaseAdmin
          .from('comm_whatsapp_chats')
          .select('id, autonomous_attendance_status, lead_id, deleted_at, created_at, phone_digits')
          .eq('id', job.chat_id)
          .maybeSingle();
        if (chatError) throw new Error(`Erro ao carregar chat: ${chatError.message}`);

        if (!chat || chat.deleted_at || chat.autonomous_attendance_status !== 'active') {
          console.warn('[ai-autonomous-reply-worker] job cancelado: atendimento autonomo inativo', {
            jobId: job.id,
            chatId: job.chat_id,
            chatFound: Boolean(chat),
            autonomousAttendanceStatus: chat?.autonomous_attendance_status ?? null,
          });
          await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({ status: 'cancelled', last_error: 'Atendimento autonomo nao esta mais ativo neste chat.' })
            .eq('id', job.id);
          continue;
        }

        const leadId: string | null = chat.lead_id ?? job.lead_id;
        failureLeadId = leadId;
        if (!leadId) {
          console.warn('[ai-autonomous-reply-worker] job cancelado: chat sem lead vinculado', {
            jobId: job.id,
            chatId: chat.id,
          });
          await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({ status: 'cancelled', last_error: 'Chat sem lead vinculado.' })
            .eq('id', job.id);
          continue;
        }

        const [historyResult, leadResult] = await Promise.all([
          supabaseAdmin
            .from('comm_whatsapp_messages')
            .select('id, direction, message_type, delivery_status, text_content, message_at, created_at, media_caption, transcription_text, transcription_status, transcription_error, media_id, media_url, media_mime_type, media_file_name, metadata')
            .eq('chat_id', chat.id)
            .neq('delivery_status', 'failed')
            .neq('direction', 'system')
            // Process in persistence order: provider timestamps have second-level
            // precision and can predate a just-sent AI reply (Edna case).
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(CONVERSATION_HISTORY_LIMIT),
          supabaseAdmin
            .from('leads')
            .select('nome_completo, cidade, estado, operadora_atual, created_at')
            .eq('id', leadId)
            .maybeSingle(),
        ]);

        if (historyResult.error) throw new Error(`Erro ao carregar historico: ${historyResult.error.message}`);

        const fetchedHistoryRows = ((historyResult.data ?? []) as AutonomousHistoryMessageRow[])
          .filter((row) => Boolean(getMessageContent(row)));
        if (fetchedHistoryRows[0]) {
          fetchedHistoryRows[0] = await ensureAudioTranscriptionForAutonomousReply({
            supabaseAdmin,
            row: fetchedHistoryRows[0],
            jobId: job.id,
            chatId: chat.id,
            leadId,
          });
        }

        const recentHistoryRows = orderAutonomousConversationalMessages(fetchedHistoryRows);
        const history: AutonomousMessageRow[] = recentHistoryRows
          .map((row) => ({
            role: row.direction === 'inbound' ? ('lead' as const) : ('ai' as const),
            content: getMessageContent(row),
          }))
          .filter((row) => row.content.length > 0);

        if (history.length === 0 || history[history.length - 1].role !== 'lead') {
          const latestFetched = fetchedHistoryRows[0];
          console.warn('[ai-autonomous-reply-worker] job cancelado: sem mensagem pendente do lead no historico recente', {
            jobId: job.id,
            chatId: chat.id,
            leadId,
            fetchedRows: fetchedHistoryRows.length,
            usableHistoryRows: history.length,
            latestFetchedDirection: latestFetched?.direction ?? null,
            latestFetchedAt: latestFetched?.message_at ?? null,
            latestFetchedType: latestFetched?.message_type ?? null,
            latestFetchedTranscriptionStatus: latestFetched?.transcription_status ?? null,
            latestUsableRole: history.at(-1)?.role ?? null,
          });
          // Nada novo do lead pra responder (ex: a ultima mensagem ja e nossa) — nada a fazer.
          await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({ status: 'cancelled', last_error: 'Sem mensagem pendente do lead para responder.' })
            .eq('id', job.id);
          continue;
        }

        const lockResult = await callAutonomousRpc(supabaseAdmin, 'try_acquire_ai_autonomous_reply_lock', {
          p_chat_id: chat.id,
          p_owner_id: job.id,
          p_lease_seconds: 120,
        });
        if (lockResult.error) throw new Error(`Erro ao adquirir lock da conversa: ${lockResult.error.message}`);
        if (lockResult.data !== true) {
          await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({
              status: 'pending',
              scheduled_at: new Date(Date.now() + 5_000).toISOString(),
              last_error: 'Conversa ja esta sendo processada por outro worker.',
            })
            .eq('id', job.id)
            .eq('status', 'processing');
          console.log('[ai-autonomous-reply-worker] job devolvido para a fila por lock de conversa', {
            jobId: job.id,
            chatId: chat.id,
          });
          continue;
        }
        conversationLockAcquired = true;

        const promptInboundMessageId = getLatestAutonomousInboundMessageId(fetchedHistoryRows);
        if (!promptInboundMessageId) {
          throw new Error('Nao foi possivel identificar a mensagem recebida que embasou a resposta autonoma.');
        }
        failureSourceId = promptInboundMessageId;

        const correlationId = `${job.id}:${promptInboundMessageId}`;
        console.log('[ai-autonomous-reply-worker] contexto pronto para gerar resposta', {
          jobId: job.id,
          chatId: chat.id,
          leadId,
          historyRows: history.length,
        });
        const previousMemory = await supabaseAdmin.from('ai_autonomous_qualification_states')
          .select('state').eq('chat_id', chat.id).eq('lead_id', leadId).maybeSingle();
        if (previousMemory.error) throw new Error('Erro ao ler memoria do atendimento.');
        const paused = Deno.env.get('AUTONOMOUS_ATTENDANCE_V2_PAUSED') === 'true';
        const priorMemory = previousMemory.data?.state;
        const legacyStarted = isRecord(priorMemory) && !priorMemory.attendanceV2 && typeof priorMemory.source_message_id === 'string';
        // The only executable attendance engine is V2. Pausing never invokes V1.
        if (paused) {
          const reason = 'v2_paused';
          await supabaseAdmin.from('ai_autonomous_reply_jobs')
            .update({ status: 'cancelled', last_error: reason }).eq('id', job.id);
          await recordAutonomousAttendanceEvent({ supabaseAdmin, chatId: chat.id, leadId, eventType: 'reply_cancelled',
            correlationId, decision: { engine: 'v2', reason, deploymentVersion: V2_DEPLOYMENT_VERSION } });
          continue;
        }
        const promptRows = [...recentHistoryRows];
        if (legacyStarted) {
          const present = new Set(promptRows.map((row) => row.id));
          const missing = legacyEvidenceMessageIds(priorMemory).filter((id) => !present.has(id));
          if (missing.length) {
            const restored = await supabaseAdmin.from('comm_whatsapp_messages')
              .select('id, direction, message_type, delivery_status, text_content, message_at, created_at, media_caption, transcription_text, transcription_status, transcription_error, media_id, media_url, media_mime_type, media_file_name, metadata')
              .eq('chat_id', chat.id).in('id', missing).neq('delivery_status', 'failed').neq('direction', 'system');
            if (restored.error) throw new Error('Erro ao recuperar evidências do atendimento anterior.');
            promptRows.push(...((restored.data ?? []) as AutonomousHistoryMessageRow[]).filter((row) => Boolean(getMessageContent(row))));
            promptRows.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
          }
          await recordAutonomousAttendanceEvent({ supabaseAdmin, chatId: chat.id, leadId, eventType: 'v2_legacy_bootstrap', correlationId,
            decision: { historyRows: promptRows.length, restoredEvidenceRows: promptRows.length - recentHistoryRows.length } });
        }
        const promptMessages = groupV2ReplyMessages(promptRows.map((row) => {
          const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata as Record<string, unknown> : {};
          const key = typeof metadata.idempotency_key === 'string' ? metadata.idempotency_key : '';
          return { id: row.id, messageAt: row.message_at, receivedAt: row.created_at,
            role: row.direction === 'inbound' ? 'lead' as const : 'ai' as const, content: getMessageContent(row),
            deliveryGroup: /^autonomous:[a-f0-9-]{36}:[a-f0-9-]{36}:\d+$/.test(key) ? key.replace(/:\d+$/, '') : undefined };
        })).map(({ id, messageAt, receivedAt, role, content }) => ({ id, messageAt, receivedAt, role, content }));
        const turn = await generateAttendanceTurn({
          client: supabaseAdmin, chatId: chat.id, leadId, sourceId: promptInboundMessageId,
          previousMemory: previousMemory.data?.state, lead: leadResult.data ?? {},
          messages: promptMessages,
          advisorName: Deno.env.get('AUTONOMOUS_ATTENDANCE_V2_ADVISOR_NAME') || V2_ADVISOR_NAME,
          deployment: { version: V2_DEPLOYMENT_VERSION, modelProfile: V2_MODEL_PROFILE, styleLibrary: V2_STYLE_LIBRARY, splitReplies: true },
          record: (eventType, decision) => recordAutonomousAttendanceEvent({
            supabaseAdmin, chatId: chat.id, leadId, eventType, correlationId, decision,
          }),
        });
        const { handoffCode } = turn;
        const messages = turn.messages.flatMap((message) => splitIntoBubbles(message));
        const savedMemory = await callAutonomousRpc(supabaseAdmin, 'save_ai_autonomous_turn_memory', {
          p_chat_id: chat.id, p_lead_id: leadId, p_job_id: job.id,
          p_source_message_id: promptInboundMessageId, p_state: turn.memory,
        });
        if (savedMemory.error) throw new Error('Erro ao registrar memoria do atendimento.');
        if (savedMemory.data !== true) {
          await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
          continue;
        }

        if (messages.length === 0) throw new Error('A IA nao retornou uma resposta valida.');
        console.log('[ai-autonomous-reply-worker] resposta gerada', {
          jobId: job.id,
          chatId: chat.id,
          leadId,
          messageCount: messages.length,
          handoffCode: handoffCode ?? null,
        });

        await recordAutonomousAttendanceEvent({
          supabaseAdmin,
          chatId: chat.id,
          leadId,
          eventType: 'reply_generated',
          correlationId,
          decision: {
            handoffCode,
            messageCount: messages.length,
            visibleMessageLengths: messages.map((message) => message.length),
          },
          metadata: { source: 'ai-autonomous-reply-worker', generationDurationMs: turn.durationMs,
            retryCount: turn.retryCount, estimatedCostUsd: turn.estimatedCostUsd,
            queueDelayMs: Math.max(0, jobStartedAt - Date.parse(job.scheduled_at)) },
        }).catch((error) => {
          console.warn('[ai-autonomous-reply-worker] falha ao registrar resposta gerada', {
            jobId: job.id,
            chatId: chat.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });

        // A IA pode levar alguns segundos para gerar. Se o cliente escreveu
        // nesse intervalo, nao enviamos uma resposta baseada no turno anterior:
        // o webhook ja deixou um novo job pendente para responder ao conjunto.
        if (await hasNewInboundMessageSincePrompt({ supabaseAdmin, chatId: chat.id, promptInboundMessageId })) {
          await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
          await recordAutonomousAttendanceEvent({
            supabaseAdmin,
            chatId: chat.id,
            leadId,
            eventType: 'reply_cancelled',
            correlationId,
            decision: { reason: 'new_inbound_message_during_generation' },
          }).catch(() => undefined);
          continue;
        }

        const chatRoute = await resolveCommWhatsAppCanonicalChatRouteByUuid(supabaseAdmin, chat.id);
        if (!chatRoute || chatRoute.identityConflict) {
          throw new Error('Identidade do WhatsApp exige revisao manual antes do envio automatico.');
        }
        if (chatRoute.leadId && chatRoute.leadId !== leadId) {
          throw new Error('A identidade WhatsApp esta vinculada a outro lead.');
        }

        // Explicit inbound withdrawal is commercial opt-out, never an eligibility decision.
        // Persist it before the final service acknowledgement, so campaigns/follow-ups cannot restart.
        if (isRecord(turn.memory.v2Decision) && turn.memory.v2Decision.reason === 'customer_requested_exit') {
          const permission = await callAutonomousRpc(supabaseAdmin, 'record_autonomous_commercial_opt_out', {
            p_chat_id: chat.id, p_job_id: job.id, p_source_message_id: promptInboundMessageId,
            p_endpoint: chatRoute.phoneNumber || extractPhoneFromChatId(chatRoute.externalChatId),
          });
          if (permission.error) throw new Error('Erro ao registrar saída do contato.');
          if (permission.data !== true) {
            await recordAutonomousAttendanceEvent({ supabaseAdmin, chatId: chat.id, leadId, eventType: 'reply_cancelled',
              correlationId, decision: { reason: 'opt_out_permission_not_recorded' } });
            // A stale turn must not send anything. The next inbound job handles the latest reply.
            const current = await callAutonomousRpc(supabaseAdmin, 'ai_autonomous_turn_is_current', {
              p_chat_id: chat.id, p_job_id: job.id, p_source_message_id: promptInboundMessageId,
            });
            if (current.error) throw new Error('Erro ao validar saída do contato.');
            if (current.data !== true) {
              await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
              continue;
            }
            // Identity or a newer permission decision needs human review; do not retry the exit.
            const handedOff = await completeAutonomousAttendanceHandoff({
              supabaseAdmin, chatId: chat.id, leadId, handoffCode: 'PRECISA_HUMANO',
              jobId: job.id, sourceId: promptInboundMessageId,
            });
            if (!handedOff) {
              await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
              continue;
            }
            await supabaseAdmin.from('ai_autonomous_reply_jobs')
              .update({ status: 'completed', last_error: null }).eq('id', job.id);
            processed += 1;
            continue;
          }
        }

        // A primeira resposta automatica confirma que o lead entrou em
        // atendimento. A RPC tambem bloqueia este envio se um humano tiver
        // desativado a IA entre a leitura inicial do chat e este momento.
        const replyPreparation = await prepareAutonomousAttendanceReply({
          supabaseAdmin,
          chatId: chat.id,
          leadId,
        });
        if (!replyPreparation.canReply) {
          await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({ status: 'cancelled', last_error: 'Atendimento autonomo foi desativado antes do envio.' })
            .eq('id', job.id);
          continue;
        }
        if (replyPreparation.movedToAttendance) {
          console.log('[ai-autonomous-reply-worker] lead movido para Atendimento antes da resposta automatica', {
            chatId: chat.id,
            leadId,
          });
        }

        let replyWasDiscarded = false;
        for (let i = 0; i < messages.length; i++) {
          // Uma resposta pode conter mais de uma bolha. Revalida antes de
          // cada envio para nunca continuar uma sequencia apos nova mensagem.
          if (await hasNewInboundMessageSincePrompt({ supabaseAdmin, chatId: chat.id, promptInboundMessageId })) {
            await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
            replyWasDiscarded = true;
            break;
          }
          const sendPreparation = await prepareAutonomousAttendanceReply({
            supabaseAdmin,
            chatId: chat.id,
            leadId,
          });
          if (!sendPreparation.canReply) {
            await supabaseAdmin
              .from('ai_autonomous_reply_jobs')
              .update({ status: 'cancelled', last_error: 'Atendimento autonomo foi desativado antes de uma das bolhas.' })
              .eq('id', job.id)
              .eq('status', 'processing');
            replyWasDiscarded = true;
            break;
          }
          const idempotencyKey = `autonomous:${chat.id}:${promptInboundMessageId}:${i}`;
          const deliveryClaim = await callAutonomousRpc(supabaseAdmin, 'claim_ai_autonomous_reply_delivery_key', {
            p_idempotency_key: idempotencyKey,
            p_chat_id: chat.id,
            p_job_id: job.id,
            p_message_index: i,
          });
          if (deliveryClaim.error) {
            throw new Error(`Erro ao reservar envio autonomo: ${deliveryClaim.error.message}`);
          }
          if (deliveryClaim.data !== true) {
            if (await hasNewInboundMessageSincePrompt({ supabaseAdmin, chatId: chat.id, promptInboundMessageId })) {
              await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
            } else {
              await supabaseAdmin.from('ai_autonomous_reply_jobs')
                .update({ status: 'cancelled', last_error: 'Reserva de entrega recusada. Conferir turno ou entrega anterior.' })
                .eq('id', job.id).eq('status', 'processing');
            }
            console.warn('[ai-autonomous-reply-worker] envio ignorado por idempotencia', {
              jobId: job.id,
              chatId: chat.id,
              idempotencyKey,
            });
            replyWasDiscarded = true;
            break;
          }

          // Depois que a chave foi reservada, uma falha de rede pode significar
          // que a Whapi aceitou a mensagem e apenas perdeu a resposta. Nao
          // reencaminhar automaticamente esse job evita duplicidade no lead.
          deliveryAttemptStarted = true;

          const externalMessageId = await sendAutonomousWhatsAppText({
            supabaseAdmin,
            channelId: channel.id,
            chatRoute,
            text: messages[i],
            channelPhone: channel.phone_number,
            channelName: channel.connected_user_name,
            idempotencyKey,
            beforeSend: async () => {
              const gate = await callAutonomousRpc(supabaseAdmin, 'can_send_ai_autonomous_reply', {
                p_chat_id: chat.id, p_job_id: job.id, p_source_message_id: promptInboundMessageId,
                p_idempotency_key: idempotencyKey,
              });
              if (gate.error) throw new Error('Erro ao confirmar permissao do turno autonomo.');
              if (gate.data !== true) {
                await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
                return false;
              }
              return true;
            },
          });
          if (!externalMessageId) {
            deliveryAttemptStarted = false;
            replyWasDiscarded = true;
            break;
          }
          await callAutonomousRpc(supabaseAdmin, 'mark_ai_autonomous_reply_delivery_key_sent', {
            p_idempotency_key: idempotencyKey,
            p_job_id: job.id,
            p_external_message_id: externalMessageId,
          }).catch((error) => {
            console.warn('[ai-autonomous-reply-worker] envio persistido, mas chave de idempotencia nao foi marcada', {
              jobId: job.id,
              chatId: chat.id,
              idempotencyKey,
              error: error instanceof Error ? error.message : String(error),
            });
          });
          await recordAutonomousAttendanceEvent({
            supabaseAdmin, chatId: chat.id, leadId, eventType: 'reply_sent', correlationId,
            metadata: { messageIndex: i, totalDurationMs: Date.now() - jobStartedAt },
          }).catch(() => undefined);
          if (i < messages.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, MESSAGE_SEND_DELAY_MS));
          }
        }
        if (replyWasDiscarded) continue;

        const sentMemory = await callAutonomousRpc(supabaseAdmin, 'save_ai_autonomous_turn_memory', {
          p_chat_id: chat.id, p_lead_id: leadId, p_job_id: job.id,
          p_source_message_id: promptInboundMessageId, p_state: turn.memoryAfterSend,
        });
        if (sentMemory.error) throw new Error('Erro ao registrar continuidade após envio.');
        if (sentMemory.data !== true) {
          await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
          continue;
        }

        if (handoffCode) {
          const current = await callAutonomousRpc(supabaseAdmin, 'ai_autonomous_turn_is_current', {
            p_chat_id: chat.id, p_job_id: job.id, p_source_message_id: promptInboundMessageId,
          });
          if (current.error) throw new Error('Erro ao validar handoff do turno.');
          if (current.data !== true) {
            await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
            continue;
          }
          const handedOff = await completeAutonomousAttendanceHandoff({
            supabaseAdmin,
            chatId: chat.id,
            leadId,
            handoffCode,
            jobId: job.id, sourceId: promptInboundMessageId,
          });
          if (!handedOff) {
            await cancelStaleAutonomousReplyJob({ supabaseAdmin, jobId: job.id, chatId: chat.id, promptInboundMessageId });
            continue;
          }
          await recordAutonomousAttendanceEvent({
            supabaseAdmin,
            chatId: chat.id,
            leadId,
            eventType: 'handoff_completed',
            correlationId,
            decision: { handoffCode },
          }).catch(() => undefined);
        }

        await supabaseAdmin
          .from('ai_autonomous_reply_jobs')
          .update({ status: 'completed', last_error: null })
          .eq('id', job.id);

        processed += 1;
        console.log('[ai-autonomous-reply-worker] job concluido', {
          jobId: job.id,
          chatId: chat.id,
          leadId,
          sentMessages: messages.length,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[ai-autonomous-reply-worker] erro ao processar job', { jobId: job.id, error: message });
        const attemptNumber = (job.attempts ?? 0) + 1;
        const failureAction = getAutonomousFailureAction({ message, attemptNumber, deliveryAttemptStarted, error });
        const shouldRetry = failureAction === 'retry';

        if (shouldRetry) {
          const scheduledAt = new Date(Date.now() + getAutonomousRetryDelayMs(attemptNumber, error)).toISOString();
          const { error: retryError } = await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({
              status: 'pending',
              scheduled_at: scheduledAt,
              last_error: `Tentativa ${attemptNumber} falhou; nova tentativa agendada: ${message}`,
            })
            .eq('id', job.id)
            .eq('status', 'processing');

          if (!retryError) {
            console.warn('[ai-autonomous-reply-worker] job devolvido para nova tentativa', {
              jobId: job.id,
              chatId: job.chat_id,
              attemptNumber,
              scheduledAt,
              error: message,
            });
          } else {
            console.error('[ai-autonomous-reply-worker] falha ao reagendar job apos erro', {
              jobId: job.id,
              chatId: job.chat_id,
              retryError: retryError.message,
            });
            await supabaseAdmin
              .from('ai_autonomous_reply_jobs')
              .update({ status: 'failed', last_error: `${message} | Falha ao reagendar: ${retryError.message}` })
              .eq('id', job.id);
          }
        } else {
          const failedJob = await supabaseAdmin
            .from('ai_autonomous_reply_jobs')
            .update({ status: 'failed', last_error: message })
            .eq('id', job.id).eq('status', 'processing').select('id').maybeSingle();
          if (failedJob.error) throw new Error('Erro ao registrar falha do atendimento.');
          if (failureAction === 'handoff' && failureLeadId && failureSourceId && failedJob.data) {
            try {
              const handedOff = await completeAutonomousAttendanceHandoff({
                supabaseAdmin, chatId: job.chat_id, leadId: failureLeadId, handoffCode: 'PRECISA_HUMANO',
                jobId: job.id, sourceId: failureSourceId,
              });
              if (!handedOff) continue;
              await recordAutonomousAttendanceEvent({
                supabaseAdmin, chatId: job.chat_id, leadId: failureLeadId,
                eventType: 'handoff_completed', correlationId: job.id,
                decision: { handoffCode: 'PRECISA_HUMANO', reason: getAiProviderFailure(error)?.retryable === false ? 'provider_terminal_error' : 'generation_attempts_exhausted' },
                metadata: { jobId: job.id, attempts: attemptNumber, error: message },
              });
            } catch (handoffError) {
              console.error('[ai-autonomous-reply-worker] falha no handoff apos tentativas esgotadas', {
                jobId: job.id, error: handoffError instanceof Error ? handoffError.message : String(handoffError),
              });
            }
          }
        }
      } finally {
        if (conversationLockAcquired) {
          await callAutonomousRpc(supabaseAdmin, 'release_ai_autonomous_reply_lock', {
            p_chat_id: job.chat_id,
            p_owner_id: job.id,
          }).catch((error) => {
            console.error('[ai-autonomous-reply-worker] falha ao liberar lock da conversa', {
              jobId: job.id,
              chatId: job.chat_id,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }
      }
    }

    return new Response(JSON.stringify({ success: true, processed }), { status: 200, headers: jsonHeaders });
  } catch (error) {
    console.error('[ai-autonomous-reply-worker] erro inesperado', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno ao processar respostas autonomas.' }),
      { status: 500, headers: jsonHeaders },
    );
  }
});
