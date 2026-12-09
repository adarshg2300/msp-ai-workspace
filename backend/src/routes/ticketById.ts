import { extractRequestContext } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { getTicketDetail } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: { id: string } }
) {
  try {
    const ctx = extractRequestContext(request);
    const detail = await getTicketDetail(ctx.tenantId, context.params.id);
    if (!detail) {
      return errorJson('NOT_FOUND', `Ticket "${context.params.id}" not found.`, 404);
    }
    return okJson(detail);
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to load ticket detail',
      500
    );
  }
}
