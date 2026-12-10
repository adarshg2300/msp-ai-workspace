import { assertAuthorized } from '@/domain/permissions/rbac';
import { checkRateLimit, extractRequestContext, requireApiAuth } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  createTicket,
  listTickets,
  type CreateTicketInput,
} from '@/server/repositories/mspRepository';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const url = new URL(request.url);
    const state = url.searchParams.get('state') || undefined;
    const risk = url.searchParams.get('risk') || undefined;
    const search = url.searchParams.get('search') || undefined;
    const limitParam = url.searchParams.get('limit');
    const limit = limitParam ? Number(limitParam) : 50;

    const tickets = await listTickets(ctx.tenantId, { state, risk, search, limit });
    return okJson({ tenantId: ctx.tenantId, count: tickets.length, tickets });
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to fetch tickets',
      500
    );
  }
}

export async function POST(request: Request) {
  const auth = requireApiAuth(request);
  if ('error' in auth) return auth.error;

  const rate = checkRateLimit(`tickets:create:${auth.ctx.tenantId}`, 60, 60_000);
  if (!rate.allowed) {
    return errorJson('RATE_LIMITED', 'Too many ticket creation requests. Try again shortly.', 429);
  }

  const perm = assertAuthorized(auth.ctx.role, 'ticket:create', 'create ticket');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: CreateTicketInput & { autoStart?: boolean };
  try {
    body = (await request.json()) as CreateTicketInput & { autoStart?: boolean };
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.title?.trim() || !body.description?.trim()) {
    return errorJson('VALIDATION_ERROR', 'title and description are required.', 400);
  }

  try {
    const result = await createTicket(auth.ctx.tenantId, auth.ctx.actor, body);
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }

    const shouldAutoStart = body.autoStart !== false && result.ticket.aiEligible;
    const autoRunRes = shouldAutoStart
      ? await scheduleTicketAutoRun(auth.ctx.tenantId, result.ticket.id, {
          actor: auth.ctx.actor,
        })
      : { started: false, autoRun: undefined };

    return okJson(
      {
        ticket: result.ticket,
        autoStarted: autoRunRes.started,
        autoRun: autoRunRes.autoRun ?? null,
      },
      201
    );
  } catch (err) {
    return errorJson(
      'CREATE_TICKET_FAILED',
      err instanceof Error ? err.message : 'Failed to create ticket',
      500
    );
  }
}
