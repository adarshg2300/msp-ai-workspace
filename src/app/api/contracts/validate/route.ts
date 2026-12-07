import { validateContract } from '@/domain/contracts/schemas';
import { errorJson, okJson } from '@/server/http/response';

type ContractName = Parameters<typeof validateContract>[0];

const VALID_CONTRACTS = new Set<ContractName>([
  'RequirementSpec',
  'ImplementationReport',
  'TestReport',
  'ReviewReport',
  'MergeResult',
]);

export async function POST(request: Request) {
  let body: { contract?: string; payload?: unknown };
  try {
    body = (await request.json()) as { contract?: string; payload?: unknown };
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.contract || !VALID_CONTRACTS.has(body.contract as ContractName)) {
    return errorJson(
      'UNKNOWN_CONTRACT',
      `contract must be one of: ${Array.from(VALID_CONTRACTS).join(', ')}`,
      400
    );
  }

  const result = validateContract(body.contract as ContractName, body.payload);
  if (!result.valid) {
    return errorJson(
      'SCHEMA_VALIDATION_FAILED',
      `Invalid ${body.contract} JSON contract.`,
      422,
      result.errors
    );
  }

  return okJson({
    contract: body.contract,
    valid: true,
    data: result.data,
  });
}
