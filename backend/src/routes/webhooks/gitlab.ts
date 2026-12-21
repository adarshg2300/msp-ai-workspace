import crypto from 'node:crypto';
import { validateBranchTarget } from '@/domain/state-machine/workflowMachine';
import { dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import { errorJson, okJson } from '@/server/http/response';
import {
  getProjectByKey,
  getProjectByRepo,
  getProjectDecryptedSecrets,
  recordWebhookDeliveryDurable,
} from '@/server/repositories/mspRepository';
import { isBotActor, recordDeliveryIfNew } from '@/server/webhooks/verifySignature';

interface GitLabWebhookPayload {
  object_kind?: string;
  event_type?: string;
  ref?: string;
  user?: { username?: string; name?: string };
  user_username?: string;
  project?: {
    path_with_namespace?: string;
    web_url?: string;
  };
  object_attributes?: {
    iid?: number;
    title?: string;
    action?: string;
    state?: string;
    status?: string;
    source_branch?: string;
    target_branch?: string;
    last_commit?: { id?: string };
    sha?: string;
  };
}

function verifyGitlabSecretToken(headerToken: string | null, expectedSecret: string): boolean {
  if (!headerToken || !expectedSecret) return false;
  const a = Buffer.from(headerToken.trim(), 'utf8');
  const b = Buffer.from(expectedSecret.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const projectKeyParam = new URL(request.url).searchParams.get('project')?.trim().toUpperCase() || '';

  let payloadPreview: GitLabWebhookPayload | null = null;
  try {
    payloadPreview = JSON.parse(rawBody) as GitLabWebhookPayload;
  } catch {
    payloadPreview = null;
  }

  let matchedProject = projectKeyParam
    ? await getProjectByKey('tenant-msp-default', projectKeyParam).catch(() => null)
    : null;
  if (!matchedProject && payloadPreview?.project?.path_with_namespace) {
    matchedProject = await getProjectByRepo(
      'tenant-msp-default',
      payloadPreview.project.path_with_namespace
    ).catch(() => null);
  }

  const projectSecrets = matchedProject
    ? await getProjectDecryptedSecrets('tenant-msp-default', matchedProject.id).catch(() => null)
    : null;
  const projectSecret = projectSecrets?.githubWebhookSecret?.trim() || '';
  const allowDemoFallback = process.env.NODE_ENV === 'test' && !isDatabaseConfigured();
  const globalSecret = (
    process.env.GITLAB_WEBHOOK_SECRET ||
    process.env.GITHUB_WEBHOOK_SECRET ||
    (allowDemoFallback ? 'msp-demo-gitlab-secret' : '')
  ).trim();
  const tokenHeader = request.headers.get('x-gitlab-token');

  const sigValid = projectSecret
    ? verifyGitlabSecretToken(tokenHeader, projectSecret)
    : globalSecret
    ? verifyGitlabSecretToken(tokenHeader, globalSecret)
    : false;

  if (!sigValid) {
    return errorJson(
      'INVALID_SIGNATURE',
      'GitLab webhook token verification failed on X-Gitlab-Token header.',
      401
    );
  }

  if (!payloadPreview) {
    return errorJson('INVALID_JSON', 'Webhook body must be valid JSON.', 400);
  }
  const payload = payloadPreview;

  const eventName =
    request.headers.get('x-gitlab-event') || payload.object_kind || 'unknown';
  const deliveryId =
    request.headers.get('x-gitlab-event-uuid') ||
    request.headers.get('x-gitlab-webhook-uuid') ||
    `gl-${Date.now()}`;
  const projectTag = matchedProject?.projectKey || projectKeyParam || null;

  const deliveryKey = `gitlab:${projectTag || 'global'}:${deliveryId}`;
  const { duplicate } = recordDeliveryIfNew(deliveryKey);
  const durable = duplicate
    ? { duplicate: true, persistedToDb: false }
    : await recordWebhookDeliveryDurable({
        deliveryKey,
        source: 'gitlab',
        eventType: projectTag ? `${eventName}[${projectTag}]` : eventName,
        decision: 'ACCEPTED',
        rawBody,
      });

  if (duplicate || durable.duplicate) {
    return okJson({
      decision: 'DEDUPLICATED',
      deliveryId,
      event: eventName,
      projectKey: projectTag,
      message: 'Duplicate GitLab delivery ignored idempotently.',
    });
  }

  const actor = payload.user?.username || payload.user_username;
  if (isBotActor(actor) && (payload.object_kind === 'note' || eventName.toLowerCase().includes('note'))) {
    return okJson({
      decision: 'IGNORED_BOT',
      deliveryId,
      sender: actor,
      projectKey: projectTag,
      message: 'Self-authored bot note ignored.',
    });
  }

  // Enforce Layer-2 branch protection on Merge Request hooks
  const targetBranch = payload.object_attributes?.target_branch;
  if (targetBranch) {
    const branchCheck = validateBranchTarget(targetBranch, {
      allowedTargetBranch: matchedProject?.integrationConfig?.workingBranch,
      protectedBranch: matchedProject?.integrationConfig?.protectedBranch,
    });
    if (!branchCheck.allowed) {
      if (isDatabaseConfigured()) {
        await dbQuery(
          `INSERT INTO activity_events (tenant_id, ticket_key, agent_id, level, summary, technical_log)
           VALUES ($1, $2, 'Security', 'BLOCKED', $3, $4)`,
          [
            'tenant-msp-default',
            projectTag,
            `[${projectTag || 'GLOBAL'}] Blocked GitLab MR !${payload.object_attributes?.iid ?? '?'} targeting forbidden branch "${targetBranch}"`,
            `repo=${payload.project?.path_with_namespace ?? 'unknown'} delivery=${deliveryId}`,
          ]
        ).catch(() => {});
      }
      return errorJson('FORBIDDEN_TARGET_BRANCH', branchCheck.reason ?? 'Only develop is allowed.', 403);
    }
  }

  if (isDatabaseConfigured()) {
    const repo =
      payload.project?.path_with_namespace ??
      matchedProject?.integrationConfig.githubRepo ??
      'unknown';
    const prefix = projectTag ? `[${projectTag}] ` : '';
    const actionLabel =
      payload.object_attributes?.action ||
      payload.object_attributes?.status ||
      payload.ref ||
      'event';
    await dbQuery(
      `INSERT INTO activity_events (tenant_id, ticket_key, agent_id, level, summary, technical_log)
       VALUES ($1, $2, 'Orchestrator', 'INFO', $3, $4)`,
      [
        'tenant-msp-default',
        projectTag,
        `${prefix}GitLab ${eventName} (${actionLabel}) on ${repo}`,
        `deliveryId=${deliveryId} user=${actor ?? 'unknown'}`,
      ]
    ).catch(() => {});
  }

  return okJson({
    decision: 'ACCEPTED',
    deliveryId,
    event: eventName,
    projectKey: projectTag,
    repository: payload.project?.path_with_namespace ?? 'unknown',
    headSha:
      payload.object_attributes?.last_commit?.id ??
      payload.object_attributes?.sha ??
      null,
    conclusion:
      payload.object_attributes?.status ??
      payload.object_attributes?.action ??
      'received',
  });
}
