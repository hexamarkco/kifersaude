import { listOperatorLandingPages } from '../../features/operator-landings';
import { PlansScreen, type PlanOperatorLink } from '../../features/public-content';

const operators: PlanOperatorLink[] = listOperatorLandingPages()
  .filter((page) => !page.variantSlug)
  .map((page) => ({ name: page.name, path: page.path, logoPath: page.logoPath }));

export default function PlansPage() {
  return <PlansScreen operators={operators} />;
}
