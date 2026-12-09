import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { syncJiraIssuesForTenant } from '@/server/jira/syncService';

export async function POST(request: Request): Promise<Response> {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  let body: { projectKey?: string } = {};
  try {
    body = (await request.json()) as { projectKey?: string };
  } catch {
    body = {};
  }

  const result = await syncJiraIssuesForTenant(auth.ctx.tenantId, {
    projectKey: body.projectKey,
  });

  if (!result.ok) {
    return errorJson(result.code, result.message, result.status);
  }

  return okJson({
    jql: result.jql,
    scanned: result.scanned,
    importedCount: result.importedCount,
    skippedCount: result.skippedCount,
    importedKeys: result.importedKeys,
    importedTicketIds: result.importedTicketIds,
    ...(result.failedKeys ? { failedKeys: result.failedKeys } : {}),
  });
}
