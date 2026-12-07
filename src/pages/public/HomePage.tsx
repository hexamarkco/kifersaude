import { HomeScreen } from '../../features/public-content';
import { publicOperatorLinks } from './publicOperators';

export default function HomePage() {
  return <HomeScreen operators={publicOperatorLinks} />;
}
