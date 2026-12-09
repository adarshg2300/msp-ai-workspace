import type { ContractKind } from '@/domain/contracts/schemas';
import type { AgentId } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuth } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { storeValidatedContract } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

const VALID_AGENTS = new Set<AgentId>(['A1', 'A2', 'A3', 'A4', 'A5']);
const VALID_KINDS = new Set<ContractKind>([
  'RequirementSpec',
  'ImplementationReport',
  'TestReport',
  'ReviewReport',
  'MergeResult',
]);

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuth(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'save agent contract');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: {
    agentId?: AgentId;
    contractKind?: ContractKind;
    headSha?: string | null;
    payload?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.agentId || !VALID_AGENTS.has(body.agentId)) {
    return errorJson('VALIDATION_ERROR', 'agentId must be one of A1, A2, A3, A4, A5.', 400);
  }
  if (!body.contractKind || !VALID_KINDS.has(body.contractKind)) {
    return errorJson('VALIDATION_ERROR', 'Invalid contractKind.', 400);
  }

  try {
    const result = await storeValidatedContract(auth.ctx.tenantId, context.params.id, {
      agentId: body.agentId,
      contractKind: body.contractKind,
      headSha: body.headSha ?? null,
      payload: body.payload,
    });
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status, result.details);
    }
    return okJson({ contract: result.contract }, 201);
  } catch (err) {
    return errorJson(
      'SAVE_CONTRACT_FAILED',
      err instanceof Error ? err.message : 'Failed to store contract',
      500
    );
  }
}
