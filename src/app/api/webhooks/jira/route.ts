import { errorJson, okJson } from '@/server/http/response';
import { dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import {
  createTicket,
  getTicketDetail,
  recordWebhookDeliveryDurable,
} from '@/server/repositories/mspRepository';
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
      description?: unknown;
      labels?: string[];
      priority?: { name?: string };
    };
  };
  user?: { displayName?: string; accountId?: string };
  actor?: { displayName?: string };
  comment?: { author?: { displayName?: string } };
}

function extractDescriptionText(desc: unknown, fallback: string): string {
  if (typeof desc === 'string' && desc.trim()) return desc.trim();
  if (desc && typeof desc === 'object') {
    // Handle Jira Cloud Atlassian Document Format (ADF)
    try {
      const json = JSON.stringify(desc);
      const matches = Array.from(json.matchAll(/"text":"([^"]+)"/g)).map((m) => m[1]);
      if (matches.length > 0) return matches.join(' ');
    } catch {
      // fall through
    }
  }
  return fallback;
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const secret = process.env.JIRA_WEBHOOK_SECRET || 'msp-demo-jira-secret';
  // Support both custom X-Jira-Signature and native Jira Cloud X-Hub-Signature
  const signature =
    request.headers.get('x-jira-signature') || request.headers.get('x-hub-signature');

  if (!verifyHmacSha256(rawBody, signature, secret)) {
    return errorJson(
      'INVALID_SIGNATURE',
      'HMAC-SHA256 verification failed on X-Jira-Signature / X-Hub-Signature header.',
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
  const eventName = payload.webhookEvent ?? 'jira:issue_updated';

  // Persist real incoming Jira issues & audit logs into PostgreSQL when configured
  let syncedToDb = false;
  if (isDatabaseConfigured() && ticketKey !== 'UNKNOWN') {
    try {
      const existing = await getTicketDetail('tenant-msp-default', ticketKey);
      if (!existing && (eventName === 'jira:issue_created' || eventName === 'jira:issue_updated')) {
        const title = payload.issue?.fields?.summary || `Jira Ticket ${ticketKey}`;
        const description = extractDescriptionText(
          payload.issue?.fields?.description,
          `Imported automatically from Jira Cloud webhook (${eventName}).`
        );
        const created = await createTicket('tenant-msp-default', actor || 'Jira Webhook', {
          ticketKey,
          title,
          description,
          targetBranch: 'develop',
          repositoryName:
            process.env.GITHUB_ORG && process.env.GITHUB_REPO
              ? `${process.env.GITHUB_ORG}/${process.env.GITHUB_REPO}`
              : 'your-org/msp-core-api',
        });
        syncedToDb = created.ok;
      } else {
        await dbQuery(
          `INSERT INTO activity_events (tenant_id, ticket_id, ticket_key, agent_id, level, summary, technical_log)
           VALUES ($1, $2, $3, 'Orchestrator', 'INFO', $4, $5)`,
          [
            'tenant-msp-default',
            existing?.ticket.id ?? null,
            ticketKey,
            `Jira webhook received (${eventName}) for ${ticketKey}`,
            `deliveryId=${deliveryId} actor=${actor || 'unknown'}`,
          ]
        );
        syncedToDb = true;
      }
    } catch (err) {
      console.warn('[jira-webhook] DB sync warning:', err instanceof Error ? err.message : err);
    }
  }

  if (labels.includes('ai:stop')) {
    return okJson({
      decision: 'ACCEPTED',
      action: 'SIGNAL_STOP',
      deliveryId,
      ticketKey,
      syncedToDb,
      temporalCommand: `signal("stop") on ticket-${ticketKey}`,
    });
  }

  return okJson({
    decision: 'ACCEPTED',
    action: labels.includes('ai-eligible') ? 'START_WORKFLOW' : 'SIGNAL_TICKET',
    deliveryId,
    ticketKey,
    event: eventName,
    syncedToDb,
    temporalCommand: `start_workflow("TicketWorkflow", id="ticket-${ticketKey}")`,
  });
}
