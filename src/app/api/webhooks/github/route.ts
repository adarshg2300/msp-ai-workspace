import { validateBranchTarget } from '@/domain/state-machine/workflowMachine';
import { errorJson, okJson } from '@/server/http/response';
import { recordWebhookDeliveryDurable } from '@/server/repositories/mspRepository';
import {
  isBotActor,
  recordDeliveryIfNew,
  verifyHmacSha256,
} from '@/server/webhooks/verifySignature';

interface GitHubWebhookPayload {
  action?: string;
  ref?: string;
  sender?: { login?: string };
  repository?: { full_name?: string };
  pull_request?: {
    number?: number;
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
  const secret = process.env.GITHUB_WEBHOOK_SECRET || 'msp-demo-github-secret';
  const signature = request.headers.get('x-hub-signature-256');

  if (!verifyHmacSha256(rawBody, signature, secret)) {
    return errorJson(
      'INVALID_SIGNATURE',
      'HMAC-SHA256 verification failed on X-Hub-Signature-256 header.',
      401
    );
  }

  let payload: GitHubWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as GitHubWebhookPayload;
  } catch {
    return errorJson('INVALID_JSON', 'Webhook body must be valid JSON.', 400);
  }

  const eventName = request.headers.get('x-github-event') || 'unknown';
  const deliveryId = request.headers.get('x-github-delivery') || `gh-${Date.now()}`;

  const deliveryKey = `github:${deliveryId}`;
  const { duplicate } = recordDeliveryIfNew(deliveryKey);
  const durable = duplicate
    ? { duplicate: true, persistedToDb: false }
    : await recordWebhookDeliveryDurable({
        deliveryKey,
        source: 'github',
        eventType: eventName,
        decision: 'ACCEPTED',
        rawBody,
      });

  if (duplicate || durable.duplicate) {
    return okJson({
      decision: 'DEDUPLICATED',
      deliveryId,
      event: eventName,
      message: 'Duplicate GitHub delivery ignored idempotently.',
    });
  }

  if (isBotActor(payload.sender?.login) && eventName === 'issue_comment') {
    return okJson({
      decision: 'IGNORED_BOT',
      deliveryId,
      sender: payload.sender?.login,
      message: 'Self-authored bot comment ignored.',
    });
  }

  // Enforce Layer-2 master branch protection check on autonomous PR webhooks
  const baseBranch = payload.pull_request?.base?.ref;
  if (baseBranch) {
    const branchCheck = validateBranchTarget(baseBranch);
    if (!branchCheck.allowed) {
      return errorJson('FORBIDDEN_TARGET_BRANCH', branchCheck.reason ?? 'Only develop is allowed.', 403);
    }
  }

  return okJson({
    decision: 'ACCEPTED',
    deliveryId,
    event: eventName,
    repository: payload.repository?.full_name ?? 'unknown',
    headSha: payload.check_suite?.head_sha ?? payload.pull_request?.head?.sha ?? null,
    conclusion: payload.check_suite?.conclusion ?? payload.action ?? 'received',
  });
}
