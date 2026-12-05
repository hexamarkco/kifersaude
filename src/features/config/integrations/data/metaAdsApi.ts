import { databaseClient, getSupabaseErrorMessage } from '../../../../infrastructure/supabase';
import type { MetaFunnelEventKind, MetaFunnelFilters, MetaFunnelReport, MetaReviewInput, MetaSnapshot } from '../domain/metaAds';

export async function loadMetaFunnel(filters: MetaFunnelFilters): Promise<MetaFunnelReport> {
  const { data, error } = await databaseClient.functions.invoke<MetaFunnelReport>('meta-ads-admin', {
    body: { action: 'funnelReport', ...filters },
  });
  if (error || !data) throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível consultar o funil comercial.'));
  return data;
}

export async function setMetaCapiPaused(paused: boolean): Promise<void> {
  const { data, error } = await databaseClient.functions.invoke<{ changed: boolean }>('meta-ads-admin', {
    body: { action: 'pauseCapi', paused },
  });
  if (error || data?.changed !== true) throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível atualizar a pausa do envio.'));
}

export async function correctMetaFunnel(attributionId: string, kind: MetaFunnelEventKind, reason: string): Promise<void> {
  const { data, error } = await databaseClient.functions.invoke<{ changed: boolean }>('meta-ads-admin', {
    body: { action: 'correctFunnel', attributionId, kind, reason },
  });
  if (error || data?.changed !== true) throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível corrigir o marco comercial.'));
}

export async function withdrawMetaCapiConsent(attributionId: string): Promise<void> {
  const { data, error } = await databaseClient.functions.invoke<{ changed: boolean }>('meta-ads-admin', {
    body: { action: 'withdrawCapiConsent', attributionId },
  });
  if (error || data?.changed !== true) {
    throw new Error(await getSupabaseErrorMessage(error, 'Não foi possível registrar a revogação do consentimento.'));
  }
}

export async function loadMetaAds(search = ''): Promise<MetaSnapshot> {
  const { data, error } = await databaseClient.functions.invoke<MetaSnapshot>('meta-ads-admin', { body: { action: 'snapshot',search } });
  if (error || !data) throw new Error('Não foi possível consultar a integração. Verifique seu acesso de administrador e a configuração do servidor.');
  return data;
}
export async function loadMetaHistory(before: string): Promise<MetaSnapshot['history']> {
  const { data, error } = await databaseClient.functions.invoke<MetaSnapshot['history']>('meta-ads-admin', { body: { action: 'history',before } });
  if (error || !data) throw new Error('Não foi possível consultar o histórico anterior.');
  return data;
}
export async function saveMetaReview(input: MetaReviewInput): Promise<void> {
  const { data, error } = await databaseClient.functions.invoke<{ reviewId?: string }>('meta-ads-admin', { body: { action: 'review', ...input } });
  if (error) {
    const fallback = 'Não foi possível salvar. Atualize a tela e confira os vínculos da oportunidade e do contrato.';
    const hasServerResponse = error instanceof Error && 'context' in error && error.context instanceof Response;
    throw new Error(hasServerResponse ? await getSupabaseErrorMessage(error, fallback) : fallback);
  }
  if (typeof data?.reviewId !== 'string' || !data.reviewId.trim()) throw new Error('A avaliação não foi confirmada. Atualize a consulta antes de tentar novamente.');
}
export async function requeueMetaReceipt(leadgenId: string): Promise<void> {
  const { error } = await databaseClient.functions.invoke('meta-ads-admin', { body: { action: 'requeue', leadgenId } });
  if (error) throw new Error('Não foi possível recolocar este recebimento na fila.');
}
export async function requeueMetaEvent(eventId: string): Promise<void> {
  const { error } = await databaseClient.functions.invoke('meta-ads-admin', { body: { action: 'requeueEvent', eventId } });
  if (error) throw new Error('Não foi possível revisar este sinal. Confira a avaliação comercial e o prazo de envio.');
}

export async function saveMetaForm(formId: string, commercialField: string, expectedField: string | null): Promise<void> {
  const { data, error } = await databaseClient.functions.invoke<{ changed?: boolean }>('meta-ads-admin', { body: { action: 'saveForm', formId, commercialField, expectedField } });
  if (error || data?.changed !== true) throw new Error('Não foi possível salvar o mapeamento. Atualize a tela e confira o ID e a chave comercial.');
}
