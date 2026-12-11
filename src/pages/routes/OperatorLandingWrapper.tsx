import {
  getOperatorLandingByPath,
  getRenamedOperatorLandingPath,
  OperatorLandingScreen,
} from '../../features/operator-landings';

import { Navigate, useLocation, useParams } from 'react-router-dom';

export default function OperatorLandingWrapper() {
  const { slug, variant } = useParams();
  const { search } = useLocation();
  const renamed = variant ? null : getRenamedOperatorLandingPath(slug);
  if (renamed) return <Navigate replace to={`${renamed}${search}`} />;
  return <OperatorLandingScreen page={getOperatorLandingByPath(slug, variant)} />;
}
