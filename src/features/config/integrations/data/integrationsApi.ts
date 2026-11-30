import { databaseClient } from '../../../../infrastructure/supabase';
import type { AiProvider } from '../shared/integrationsSettings';

export type WebhookDiagnosticStatus =
  | 'error'
  | 'message_event_missing'
  | 'receiving_messages'
  | 'waiting_first_event';

export type WhatsAppProvider = 'whapi' | 'zapi' | 'uazapi';
export type WhatsAppAdminAction = 'getConfig' | 'refreshHealth' | 'switchProvider' | 'connectUazapi' | 'disconnectUazapi' | 'recoverHistory';
export type WhatsAppAdminOptions = { provider?: WhatsAppProvider; revision?: number; transferPending?: boolean; pairWithChannelPhone?: boolean };

type ProviderDiagnostics = {
  configured: boolean;
  capabilities?: {
    remoteHistory: boolean;
    recoveryAfterReconnect: boolean;
    forward: boolean;
    star: boolean;
  };
  webhookConfigured: boolean;
  webhookVerified?: boolean | null;
  connected: boolean | null;
  phone: string | null;
  checkedAt: string | null;
  error: string | null;
  lastWebhookAt?: string | null;
  lastInboundAt?: string | null;
  webhookUrl?: string;
  outageStartedAt?: string | null;
  recoveredConnectionAt?: string | null;
  recoveryStatus?: 'offline' | 'recovering' | 'available_history_imported' | null;
  lastRecoveryAt?: string | null;
};

export type ChannelAdminState = {
  pairing?: { qr: string | null; pairCode: string | null };
  transport?: {
    activeProvider: WhatsAppProvider;
    revision: number;
    uncertainAttempts?: number;
    providers: Record<'whapi' | 'zapi', ProviderDiagnostics> & Partial<Record<'uazapi', ProviderDiagnostics>>;
  };
  channel: {
    connection_status?: string | null;
    phone_number?: string | null;
    last_health_check_at?: string | null;
  };
  config: {
    tokenConfigured?: boolean;
    webhookUrl?: string;
    webhookAuthentication?: 'header' | 'legacy_query';
    webhookHeaderName?: string | null;
    webhookDiagnostics?: {
      status?: WebhookDiagnosticStatus;
      lastWebhookAt?: string | null;
      lastMessageWebhookAt?: string | null;
      lastInboundMessageAt?: string | null;
      lastError?: string | null;
    };
  };
};

export async function loadAiProviderModels(provider: AiProvider): Promise<unknown> {
  const { data, error } = await databaseClient.functions.invoke('list-ai-models', {
    body: { provider },
  });
  if (error) throw new Error(error.message || 'Não foi possível carregar os modelos.');
  return data;
}

export async function loadWhatsAppChannelState(
  action: WhatsAppAdminAction,
  options: WhatsAppAdminOptions = {},
): Promise<ChannelAdminState> {
  const { data, error } = await databaseClient.functions.invoke('comm-whatsapp-admin', {
    body: { action, ...options },
  });
  if (error) {
    const context = 'context' in error ? error.context : undefined;
    const detail: unknown = context instanceof Response ? await context.json().catch(() => null) : null;
    if (detail && typeof detail === 'object' && 'error' in detail && typeof detail.error === 'string') {
      throw new Error(detail.error);
    }
    throw error;
  }
  return (data ?? {}) as ChannelAdminState;
}
