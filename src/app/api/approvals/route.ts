import { extractRequestContext } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { listApprovals } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const status = new URL(request.url).searchParams.get('status') || undefined;
    const approvals = await listApprovals(ctx.tenantId, status);
    return okJson({ tenantId: ctx.tenantId, count: approvals.length, approvals });
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to load approvals',
      500
    );
  }
}
