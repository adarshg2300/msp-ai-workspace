import { errorJson, okJson } from '@/server/http/response';
import { recordWebhookDeliveryDurable } from '@/server/repositories/mspRepository';
import {
  isBotActor,
  recordDeliveryIfNew,
  verifyHmacSha256,
} from '@/server/webhooks/verifySignature';

interface JiraWebhookPayload {
  webhookEvent?: string;
  deliveryId?: string;
  issue?: {
    key?: string;
    fields?: {
      summary?: string;
      labels?: string[];
    };
  };
  user?: { displayName?: string; accountId?: string };
  actor?: { displayName?: string };
  comment?: { author?: { displayName?: string } };
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const secret = process.env.JIRA_WEBHOOK_SECRET || 'msp-demo-jira-secret';
  const signature = request.headers.get('x-jira-signature');

  if (!verifyHmacSha256(rawBody, signature, secret)) {
    return errorJson(
      'INVALID_SIGNATURE',
      'HMAC-SHA256 verification failed on X-Jira-Signature header.',
      401
    );
  }

  let payload: JiraWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as JiraWebhookPayload;
  } catch {
    return errorJson('INVALID_JSON', 'Webhook body must be valid JSON.', 400);
  }

  const deliveryId =
    request.headers.get('x-atlassian-webhook-identifier') ||
    payload.deliveryId ||
    `jira-${Date.now()}`;

  const deliveryKey = `jira:${deliveryId}`;
  const { duplicate } = recordDeliveryIfNew(deliveryKey);
  const durable = duplicate
    ? { duplicate: true, persistedToDb: false }
    : await recordWebhookDeliveryDurable({
        deliveryKey,
        source: 'jira',
        eventType: payload.webhookEvent ?? 'jira:issue_updated',
        decision: 'ACCEPTED',
        rawBody,
      });

  if (duplicate || durable.duplicate) {
    return okJson({
      decision: 'DEDUPLICATED',
      deliveryId,
      message: 'Duplicate webhook delivery ignored idempotently.',
    });
  }

  const actor =
    payload.comment?.author?.displayName ||
    payload.actor?.displayName ||
    payload.user?.displayName;

  if (isBotActor(actor)) {
    return okJson({
      decision: 'IGNORED_BOT',
      deliveryId,
      actor,
      message: 'Self-authored bot webhook ignored to prevent infinite recursion.',
    });
  }

  const labels = payload.issue?.fields?.labels ?? [];
  const ticketKey = payload.issue?.key ?? 'UNKNOWN';

  if (labels.includes('ai:stop')) {
    return okJson({
      decision: 'ACCEPTED',
      action: 'SIGNAL_STOP',
      deliveryId,
      ticketKey,
      temporalCommand: `signal("stop") on ticket-${ticketKey}`,
    });
  }

  return okJson({
    decision: 'ACCEPTED',
    action: labels.includes('ai-eligible') ? 'START_WORKFLOW' : 'SIGNAL_TICKET',
    deliveryId,
    ticketKey,
    event: payload.webhookEvent ?? 'jira:issue_updated',
    temporalCommand: `start_workflow("TicketWorkflow", id="ticket-${ticketKey}")`,
  });
}
