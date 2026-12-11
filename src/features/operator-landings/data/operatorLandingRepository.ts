import { operatorLandingPages } from '../domain/operatorLandingData';
import type { OperatorLandingContent } from '../domain/types';

export function listOperatorLandingPages(): readonly OperatorLandingContent[] {
  return operatorLandingPages;
}

export function getOperatorLandingBySlug(slug: string | undefined): OperatorLandingContent | null {
  return getOperatorLandingByPath(slug, undefined);
}

export function getOperatorLandingByPath(slug: string | undefined, variantSlug: string | undefined = undefined): OperatorLandingContent | null {
  if (!slug) {
    return null;
  }

  return operatorLandingPages.find((page) => page.slug === slug && page.variantSlug === variantSlug) ?? null;
}

export function getOperatorLandingPath(slug: string): string {
  return `/planos/${slug}`;
}

export function getOperatorQuotePath(slug: string): string {
  return `/cotacao?operadora=${encodeURIComponent(slug)}`;
}

/** Endereços antigos que continuam funcionando, levando para a página atual. */
const RENAMED_OPERATOR_SLUGS: Readonly<Record<string, string>> = {
  'hapvida-notredame': 'hapvida',
};

export function getRenamedOperatorLandingPath(slug: string | undefined): string | null {
  const current = slug ? RENAMED_OPERATOR_SLUGS[slug] : undefined;
  return current ? getOperatorLandingPath(current) : null;
}
