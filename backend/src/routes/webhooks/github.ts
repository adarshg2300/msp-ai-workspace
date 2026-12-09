import { validateBranchTarget } from '@/domain/state-machine/workflowMachine';
import { dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import { errorJson, okJson } from '@/server/http/response';
import {
  getProjectByKey,
  getProjectByRepo,
  getProjectDecryptedSecrets,
  recordWebhookDeliveryDurable,
} from '@/server/repositories/mspRepository';
import {
  isBotActor,
  recordDeliveryIfNew,
  verifyHmacSha256,
} from '@/server/webhooks/verifySignature';

interface GitHubWebhookPayload {
  action?: string;
  zen?: string;
  ref?: string;
  sender?: { login?: string };
  repository?: { full_name?: string };
  pull_request?: {
    number?: number;
    title?: string;
    base?: { ref?: string };
    head?: { ref?: string; sha?: string };
  };
  check_suite?: {
    head_branch?: string;
    head_sha?: string;
    conclusion?: string;
  };
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const projectKeyParam = new URL(request.url).searchParams.get('project')?.trim().toUpperCase() || '';

  let payloadPreview: GitHubWebhookPayload | null = null;
  try {
    payloadPreview = JSON.parse(rawBody) as GitHubWebhookPayload;
  } catch {
    payloadPreview = null;
  }

  let matchedProject = projectKeyParam
    ? await getProjectByKey('tenant-msp-default', projectKeyParam).catch(() => null)
    : null;
  if (!matchedProject && payloadPreview?.repository?.full_name) {
    matchedProject = await getProjectByRepo(
      'tenant-msp-default',
      payloadPreview.repository.full_name
    ).catch(() => null);
  }

  const projectSecrets = matchedProject
    ? await getProjectDecryptedSecrets('tenant-msp-default', matchedProject.id).catch(() => null)
    : null;
  const projectSecret = projectSecrets?.githubWebhookSecret?.trim() || '';
  const allowDemoFallback = process.env.NODE_ENV === 'test' && !isDatabaseConfigured();
  const globalSecret = (
    process.env.GITHUB_WEBHOOK_SECRET || (allowDemoFallback ? 'msp-demo-github-secret' : '')
  ).trim();
  const signature = request.headers.get('x-hub-signature-256');

  // If a project defines its own webhook secret, verify strictly against it (global secret cannot bypass).
  const sigValid = projectSecret
    ? verifyHmacSha256(rawBody, signature, projectSecret)
    : globalSecret
    ? verifyHmacSha256(rawBody, signature, globalSecret)
    : false;

  if (!sigValid) {
    return errorJson(
      'INVALID_SIGNATURE',
      'HMAC-SHA256 verification failed on X-Hub-Signature-256 header.',
      401
    );
  }

  if (!payloadPreview) {
    return errorJson('INVALID_JSON', 'Webhook body must be valid JSON.', 400);
  }
  const payload = payloadPreview;

  const eventName = request.headers.get('x-github-event') || 'unknown';
  const deliveryId = request.headers.get('x-github-delivery') || `gh-${Date.now()}`;
  const projectTag = matchedProject?.projectKey || projectKeyParam || null;

  const deliveryKey = `github:${projectTag || 'global'}:${deliveryId}`;
  const { duplicate } = recordDeliveryIfNew(deliveryKey);
  const durable = duplicate
    ? { duplicate: true, persistedToDb: false }
    : await recordWebhookDeliveryDurable({
        deliveryKey,
        source: 'github',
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
      message: 'Duplicate GitHub delivery ignored idempotently.',
    });
  }

  if (isBotActor(payload.sender?.login) && eventName === 'issue_comment') {
    return okJson({
      decision: 'IGNORED_BOT',
      deliveryId,
      sender: payload.sender?.login,
      projectKey: projectTag,
      message: 'Self-authored bot comment ignored.',
    });
  }

  // Enforce Layer-2 master branch protection check on autonomous PR webhooks
  const baseBranch = payload.pull_request?.base?.ref;
  if (baseBranch) {
    const branchCheck = validateBranchTarget(baseBranch, {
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
            `[${projectTag || 'GLOBAL'}] Blocked GitHub PR #${payload.pull_request?.number ?? '?'} targeting forbidden branch "${baseBranch}"`,
            `repo=${payload.repository?.full_name ?? 'unknown'} delivery=${deliveryId}`,
          ]
        ).catch(() => {});
      }
      return errorJson('FORBIDDEN_TARGET_BRANCH', branchCheck.reason ?? 'Only develop is allowed.', 403);
    }
  }

  // Persist real GitHub webhook events into PostgreSQL audit trail
  if (isDatabaseConfigured()) {
    const repo = payload.repository?.full_name ?? matchedProject?.integrationConfig.githubRepo ?? 'unknown';
    const prefix = projectTag ? `[${projectTag}] ` : '';
    const detail =
      eventName === 'ping'
        ? `${prefix}GitHub webhook ping verified for ${repo}`
        : `${prefix}GitHub ${eventName} (${payload.action || payload.ref || 'event'}) on ${repo}`;
    await dbQuery(
      `INSERT INTO activity_events (tenant_id, ticket_key, agent_id, level, summary, technical_log)
       VALUES ($1, $2, 'Orchestrator', $3, $4, $5)`,
      [
        'tenant-msp-default',
        projectTag,
        eventName === 'ping' ? 'SUCCESS' : 'INFO',
        detail,
        `deliveryId=${deliveryId} sender=${payload.sender?.login ?? 'unknown'}`,
      ]
    ).catch(() => {});
  }

  return okJson({
    decision: 'ACCEPTED',
    deliveryId,
    event: eventName,
    projectKey: projectTag,
    repository: payload.repository?.full_name ?? 'unknown',
    headSha: payload.check_suite?.head_sha ?? payload.pull_request?.head?.sha ?? null,
    conclusion: payload.check_suite?.conclusion ?? payload.action ?? 'received',
  });
}
