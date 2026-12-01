import { capiConfigurationIssue, isRecord, MetaError, type CapiApproval } from './domain.ts';

export function readCapiApproval(env: (key: string) => string): CapiApproval {
  return {
    enabled: env('META_CAPI_ENABLED') === 'true',
    complianceApproved: env('META_CAPI_COMPLIANCE_APPROVED') === 'true',
    authorizationReference: env('META_CAPI_AUTHORIZATION_REFERENCE'),
    datasetId: env('META_CAPI_DATASET_ID'),
    qualifiedEvent: env('META_CAPI_QUALIFIED_EVENT'),
    contractEvent: env('META_CAPI_CONTRACT_EVENT'),
    token: env('META_CAPI_ACCESS_TOKEN'),
  };
}

export function capiGateArgs(approval: CapiApproval) {
  return {
    p_reference: approval.authorizationReference, p_dataset: approval.datasetId,
    p_qualified: approval.qualifiedEvent, p_contract: approval.contractEvent,
  };
}

export async function getCapiBlockReason(approval: CapiApproval, graphVersion: string,
  gate: () => Promise<string | null>): Promise<string | null> {
  const configuration = capiConfigurationIssue(approval);
  if (configuration) return configuration;
  if (!/^v\d+\.0$/.test(graphVersion)) return 'GRAPH_NOT_CONFIGURED';
  return gate();
}

export async function checkCapiCredential(approval: CapiApproval, graphVersion: string,
  readDataset: (id: string) => Promise<unknown>): Promise<string> {
  if (!approval.token.trim()) return 'TOKEN_MISSING';
  if (!/^\d{1,32}$/.test(approval.datasetId)) return 'DATASET_MISSING';
  if (!/^v\d+\.0$/.test(graphVersion)) return 'GRAPH_NOT_CONFIGURED';
  try {
    const response = await readDataset(approval.datasetId);
    return isRecord(response) && response.id === approval.datasetId
      ? 'DATASET_READ_CONFIRMED'
      : 'DATASET_ID_MISMATCH';
  } catch (error) {
    return error instanceof MetaError && error.code === 'GRAPH_AUTH'
      ? 'DATASET_READ_DENIED'
      : 'DATASET_READ_UNVERIFIED';
  }
}

export function confirmCapiReceipt(response: unknown): void {
  if (!isRecord(response) || response.events_received !== 1) {
    throw new MetaError('CAPI_NOT_ACKNOWLEDGED', true);
  }
}
