import { extractRequestContext } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { listAuditEvents } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const limitParam = new URL(request.url).searchParams.get('limit');
    const limit = limitParam ? Number(limitParam) : 50;
    const events = await listAuditEvents(ctx.tenantId, limit);
    return okJson({ tenantId: ctx.tenantId, count: events.length, events });
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to fetch audit events',
      500
    );
  }
}
