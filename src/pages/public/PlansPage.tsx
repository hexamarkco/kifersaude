import { PlansScreen } from '../../features/public-content';
import { publicOperatorLinks } from './publicOperators';

export default function PlansPage() {
  return <PlansScreen operators={publicOperatorLinks} />;
}
