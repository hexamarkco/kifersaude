import { listOperatorLandingPages } from '../../features/operator-landings';
import type { PlanOperatorLink } from '../../features/public-content';

/** Operadoras com página própria, na ordem do catálogo, para a home e /planos. */
export const publicOperatorLinks: PlanOperatorLink[] = listOperatorLandingPages()
  .filter((page) => !page.variantSlug)
  .map((page) => ({ name: page.name, path: page.path, logoPath: page.logoPath }));
