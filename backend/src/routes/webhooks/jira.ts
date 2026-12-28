import type { RequirementSpec } from '@/domain/contracts/schemas';
import type { PriorityLevel, TicketCategory } from '@/domain/models/types';
import { dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import { errorJson, okJson } from '@/server/http/response';
import {
  extractJiraRequirementSections,
  parseJiraDescription,
} from '@/server/jira/adfParser';
import {
  isMspBotCommentBody,
  parseHumanJiraClarificationComment,
} from '@/server/jira/commentService';
import {
  createTicket,
  getProjectByKey,
  getProjectDecryptedSecrets,
  getTicketDetail,
  listProjects,
  recordWebhookDeliveryDurable,
} from '@/server/repositories/mspRepository';
import {
  isBotActor,
  recordDeliveryIfNew,
  verifyHmacSha256,
} from '@/server/webhooks/verifySignature';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';
import {
  parseRepositorySelectionFromAnswer,
  routeIncomingTicketToRepository,
} from '@/server/workflow/repoRouter';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

interface JiraWebhookPayload {
  webhookEvent?: string;
  deliveryId?: string;
  issue?: {
    key?: string;
    fields?: {
      summary?: string;
      description?: unknown;
      labels?: string[];
      components?: Array<{ name?: string }>;
      priority?: { name?: string };
      issuetype?: { name?: string };
      project?: { key?: string };
    };
  };
  user?: { displayName?: string; accountId?: string };
  actor?: { displayName?: string };
  comment?: { author?: { displayName?: string }; body?: unknown };
}

function mapJiraPriority(name?: string): PriorityLevel {
  const n = (name || '').toLowerCase();
  if (n.includes('highest') || n.includes('critical') || n.includes('blocker')) return 'Critical';
  if (n.includes('high')) return 'High';
  if (n.includes('low')) return 'Low';
  return 'Medium';
}

function mapJiraIssueType(name?: string): TicketCategory {
  const n = (name || '').toLowerCase();
  if (n.includes('bug')) return 'Bug fix';
  if (n.includes('doc')) return 'Documentation task';
  if (n.includes('security')) return 'Security-related task';
  return 'Small feature';
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const projectKeyParam = new URL(request.url).searchParams.get('project')?.trim().toUpperCase() || '';

  let parsedPreview: JiraWebhookPayload | null = null;
  try {
    parsedPreview = JSON.parse(rawBody) as JiraWebhookPayload;
  } catch {
    parsedPreview = null;
  }

  // Resolve project either from ?project=KEY query param or from Jira issue prefix (e.g. KAN-12 -> KAN)
  const inferredKey =
    projectKeyParam ||
    parsedPreview?.issue?.fields?.project?.key?.toUpperCase() ||
    parsedPreview?.issue?.key?.split('-')[0]?.toUpperCase() ||
    '';

  const matchedProject = inferredKey
    ? await getProjectByKey('tenant-msp-default', inferredKey).catch(() => null)
    : null;

  const projectSecrets = matchedProject
    ? await getProjectDecryptedSecrets('tenant-msp-default', matchedProject.id).catch(() => null)
    : null;
  const projectSecret = projectSecrets?.jiraWebhookSecret?.trim() || '';
  const allowDemoFallback = process.env.NODE_ENV === 'test' && !isDatabaseConfigured();
  const globalSecret = (
    process.env.JIRA_WEBHOOK_SECRET || (allowDemoFallback ? 'msp-demo-jira-secret' : '')
  ).trim();
  const signature =
    request.headers.get('x-jira-signature') ||
    request.headers.get('x-hub-signature') ||
    request.headers.get('x-hub-signature-256');

  const sigValid = projectSecret
    ? verifyHmacSha256(rawBody, signature, projectSecret)
    : globalSecret
    ? verifyHmacSha256(rawBody, signature, globalSecret)
    : false;

  if (!sigValid) {
    return errorJson(
      'INVALID_SIGNATURE',
      'HMAC-SHA256 verification failed on X-Jira-Signature / X-Hub-Signature header.',
      401
    );
  }

  if (!parsedPreview) {
    return errorJson('INVALID_JSON', 'Webhook body must be valid JSON.', 400);
  }
  const payload = parsedPreview;

  const deliveryId =
    request.headers.get('x-atlassian-webhook-identifier') ||
    payload.deliveryId ||
    `jira-${Date.now()}`;
  const projectTag = matchedProject?.projectKey || projectKeyParam || null;

  const deliveryKey = `jira:${projectTag || 'global'}:${deliveryId}`;
  const { duplicate } = recordDeliveryIfNew(deliveryKey);
  const durable = duplicate
    ? { duplicate: true, persistedToDb: false }
    : await recordWebhookDeliveryDurable({
        deliveryKey,
        source: 'jira',
        eventType: projectTag
          ? `${payload.webhookEvent ?? 'jira:issue_updated'}[${projectTag}]`
          : payload.webhookEvent ?? 'jira:issue_updated',
        decision: 'ACCEPTED',
        rawBody,
      });

  if (duplicate || durable.duplicate) {
    return okJson({
      decision: 'DEDUPLICATED',
      deliveryId,
      projectKey: projectTag,
      message: 'Duplicate webhook delivery ignored idempotently.',
    });
  }

  const actor =
    payload.comment?.author?.displayName ||
    payload.actor?.displayName ||
    payload.user?.displayName;

  if (isBotActor(actor) || isMspBotCommentBody(payload.comment?.body)) {
    return okJson({
      decision: 'IGNORED_BOT',
      deliveryId,
      actor,
      projectKey: projectTag,
      message: 'Self-authored bot webhook ignored to prevent infinite recursion.',
    });
  }

  const labels = payload.issue?.fields?.labels ?? [];
  const ticketKey = payload.issue?.key ?? 'UNKNOWN';
  const eventName = payload.webhookEvent ?? 'jira:issue_updated';

  // If a human replies with a Jira comment on a ticket paused in NEEDS_INFO, auto-resume A1!
  let clarificationResumed = false;
  if (
    ticketKey !== 'UNKNOWN' &&
    payload.comment?.body &&
    (eventName === 'comment_created' || eventName === 'jira:issue_updated')
  ) {
    try {
      const existing = await getTicketDetail('tenant-msp-default', ticketKey);
      if (existing && existing.ticket.state === 'NEEDS_INFO') {
        const latestSpec = [...existing.contracts]
          .reverse()
          .find((c) => c.contractKind === 'RequirementSpec')?.payload as RequirementSpec | undefined;
        const parsedReply = parseHumanJiraClarificationComment(
          payload.comment.body,
          latestSpec?.open_questions || []
        );
        const targetProject =
          matchedProject ||
          (await listProjects('tenant-msp-default').catch(() => [])).find(
            (p) => p.id === existing.ticket.projectId
          ) ||
          null;
        const matchedRepo = targetProject
          ? parseRepositorySelectionFromAnswer(targetProject, parsedReply.text)
          : null;

        if (parsedReply.text || matchedRepo) {
          const stepRes = await executeProdTicketStep({
            tenantId: 'tenant-msp-default',
            ticketIdOrKey: existing.ticket.id,
            actor: actor || 'Jira Comment',
            clarificationAnswers: parsedReply.answers,
            additionalNotes: parsedReply.additionalNotes,
            selectedRepositoryId: matchedRepo?.id,
          });
          if (stepRes.ok) {
            clarificationResumed = true;
            if (!labels.includes('ai:stop') && process.env.NODE_ENV !== 'test') {
              await scheduleTicketAutoRun('tenant-msp-default', existing.ticket.id, {
                actor: actor || 'Jira Comment',
              });
            }
          }
        }
      }
    } catch (err) {
      console.warn('[jira-webhook] NEEDS_INFO reply resume warning:', err instanceof Error ? err.message : err);
    }
  }

  // Persist real incoming Jira issues routed to their matched project in PostgreSQL
  let syncedToDb = clarificationResumed;
  let autoStarted = false;
  if (!clarificationResumed && isDatabaseConfigured() && ticketKey !== 'UNKNOWN') {
    try {
      const existing = await getTicketDetail('tenant-msp-default', ticketKey);
      if (!existing && (eventName === 'jira:issue_created' || eventName === 'jira:issue_updated')) {
        const targetProject =
          matchedProject || (await listProjects('tenant-msp-default').catch(() => []))[0] || null;
        const title = payload.issue?.fields?.summary || `Jira Ticket ${ticketKey}`;
        const parsedDesc = parseJiraDescription(
          payload.issue?.fields?.description,
          `Imported automatically from Jira Cloud webhook (${eventName}).`
        );
        const sections = extractJiraRequirementSections(parsedDesc);
        const components = Array.isArray(payload.issue?.fields?.components)
          ? payload.issue.fields.components.map((c) => c?.name || '').filter(Boolean)
          : [];
        const routing = routeIncomingTicketToRepository(targetProject, {
          title,
          description: sections.description,
          labels,
          components,
        });
        const routedRepo = routing.matched ? routing.repo : null;
        const isAmbiguousMultiRepo = routing.ambiguous;

        const created = await createTicket('tenant-msp-default', actor || 'Jira Webhook', {
          projectId: targetProject?.id,
          ticketKey,
          title,
          description: sections.description,
          expectedBehaviour: sections.expectedBehaviour || undefined,
          rawAcceptanceCriteria:
            sections.rawAcceptanceCriteria.length > 0
              ? sections.rawAcceptanceCriteria
              : undefined,
          category: mapJiraIssueType(payload.issue?.fields?.issuetype?.name),
          priority: mapJiraPriority(payload.issue?.fields?.priority?.name),
          repositoryId: routedRepo?.id,
          allowUnresolvedRepo: isAmbiguousMultiRepo,
          targetBranch:
            routedRepo?.defaultBranch?.trim() ||
            targetProject?.integrationConfig.workingBranch?.trim() ||
            'develop',
          repositoryName: isAmbiguousMultiRepo
            ? ''
            : routedRepo?.fullName ||
              targetProject?.integrationConfig.githubRepo ||
              targetProject?.repositories[0]?.fullName ||
              (process.env.GITHUB_ORG && process.env.GITHUB_REPO
                ? `${process.env.GITHUB_ORG}/${process.env.GITHUB_REPO}`
                : ''),
        });
        syncedToDb = created.ok;
        if (created.ok && created.ticket.aiEligible && !labels.includes('ai:stop')) {
          const autoRes = await scheduleTicketAutoRun('tenant-msp-default', created.ticket.id, {
            actor: actor || 'Jira Webhook',
          });
          autoStarted = autoRes.started;
        }
      } else {
        await dbQuery(
          `INSERT INTO activity_events (tenant_id, ticket_id, ticket_key, agent_id, level, summary, technical_log)
           VALUES ($1, $2, $3, 'Orchestrator', 'INFO', $4, $5)`,
          [
            'tenant-msp-default',
            existing?.ticket.id ?? null,
            ticketKey,
            `${projectTag ? `[${projectTag}] ` : ''}Jira webhook received (${eventName}) for ${ticketKey}`,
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
      projectKey: projectTag,
      syncedToDb,
      temporalCommand: `signal("stop") on ticket-${ticketKey}`,
    });
  }

  return okJson({
    decision: 'ACCEPTED',
    action: clarificationResumed
      ? 'CLARIFICATION_RESUMED'
      : labels.includes('ai-eligible') || autoStarted
      ? 'START_WORKFLOW'
      : 'SIGNAL_TICKET',
    deliveryId,
    ticketKey,
    projectKey: projectTag,
    event: eventName,
    syncedToDb,
    autoStarted,
    clarificationResumed,
    temporalCommand: clarificationResumed
      ? `signal("clarification_received") on ticket-${ticketKey}`
      : `start_workflow("TicketWorkflow", id="ticket-${ticketKey}")`,
  });
}
