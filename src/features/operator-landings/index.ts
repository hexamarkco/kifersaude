export type {
  OperatorAccentTone,
  OperatorContractProfile,
  OperatorFaq,
  OperatorLandingContent,
  OperatorLandingSlug,
  OperatorSeo,
} from './domain/types';
export { OPERATOR_LANDING_SLUGS } from './domain/types';
export {
  getOperatorLandingBySlug,
  getOperatorLandingByPath,
  getOperatorLandingPath,
  getOperatorQuotePath,
  getRenamedOperatorLandingPath,
  listOperatorLandingPages,
} from './data/operatorLandingRepository';
export { default as OperatorLandingScreen } from './OperatorLandingScreen';
