import type { ClarificationQuestion } from '@/domain/contracts/schemas';
import { parseJiraDescription } from '@/server/jira/adfParser';
import {
  getProjectDecryptedSecrets,
  logActivityEvent,
  type DbProjectRecord,
} from '@/server/repositories/mspRepository';
import { redactSecretsInText, validateExternalHttpsUrl } from '@/server/security/secretVault';

export const MSP_BOT_COMMENT_MARKER = '[MSP-AI-BOT]';

const postedCommentKeys = new Set<string>();

export function clearJiraCommentCacheForTest(): void {
  postedCommentKeys.clear();
}

/**
 * Checks whether a Jira comment body (plain string or Jira Cloud ADF object)
 * was authored by MSP AI Workspace so incoming Jira webhooks never trigger
 * infinite recursion — even when comments are posted using a human's Jira API token.
 */
export function isMspBotCommentBody(body: unknown): boolean {
  if (!body) return false;
  if (typeof body === 'string') {
    return body.includes(MSP_BOT_COMMENT_MARKER);
  }
  const text = parseJiraDescription(body, '');
  return text.includes(MSP_BOT_COMMENT_MARKER);
}

interface AdfParagraph {
  type: 'paragraph';
  content: Array<{
    type: 'text';
    text: string;
    marks?: Array<{ type: 'strong' | 'em' | 'code' }>;
  }>;
}

interface AdfBulletList {
  type: 'bulletList';
  content: Array<{
    type: 'listItem';
    content: AdfParagraph[];
  }>;
}

interface AdfOrderedList {
  type: 'orderedList';
  content: Array<{
    type: 'listItem';
    content: AdfParagraph[];
  }>;
}

interface AdfDoc {
  type: 'doc';
  version: 1;
  content: Array<AdfParagraph | AdfBulletList | AdfOrderedList>;
}

function p(text: string, boldPrefix?: string): AdfParagraph {
  const content: AdfParagraph['content'] = [];
  if (boldPrefix) {
    content.push({ type: 'text', text: boldPrefix, marks: [{ type: 'strong' }] });
  }
  if (text) {
    content.push({ type: 'text', text });
  }
  return { type: 'paragraph', content };
}

export interface NeedsInfoJiraCommentInput {
  ticketKey: string;
  specVersion: number;
  headline: string;
  summary: string;
  clarityScore?: number;
  ambiguities?: string[];
  questions: ClarificationQuestion[];
  workspaceUrl?: string;
}

export function buildJiraNeedsInfoCommentAdf(input: NeedsInfoJiraCommentInput): {
  adf: AdfDoc;
  plainPreview: string;
} {
  const blocks: Array<AdfParagraph | AdfBulletList | AdfOrderedList> = [];
  const plainLines: string[] = [];

  const titleLine = `${MSP_BOT_COMMENT_MARKER} ${input.headline}`;
  blocks.push(p('', titleLine));
  plainLines.push(titleLine);

  const clarityText =
    typeof input.clarityScore === 'number'
      ? ` (Clarity: ${Math.round(input.clarityScore * 100)}%, Spec v${input.specVersion})`
      : ` (Spec v${input.specVersion})`;
  blocks.push(p(`${input.summary}${clarityText}`, 'Status: '));
  plainLines.push(`Status: ${input.summary}${clarityText}`);

  const cleanAmbiguities = (input.ambiguities || []).map((a) => a.trim()).filter(Boolean).slice(0, 5);
  if (cleanAmbiguities.length > 0) {
    blocks.push(p('', 'Detected Doubts / Missing Details:'));
    blocks.push({
      type: 'bulletList',
      content: cleanAmbiguities.map((amb) => ({
        type: 'listItem',
        content: [p(amb)],
      })),
    });
    plainLines.push('Detected Doubts:', ...cleanAmbiguities.map((a) => `- ${a}`));
  }

  const questions = (input.questions || []).slice(0, 5);
  if (questions.length > 0) {
    blocks.push(p('', 'Please clarify before AI modifies any code:'));
    blocks.push({
      type: 'orderedList',
      content: questions.map((q) => {
        const extras: string[] = [];
        if (q.suggested_options && q.suggested_options.length > 0) {
          extras.push(`Options: ${q.suggested_options.join(' | ')}`);
        }
        if (q.needs_reference && q.needs_reference !== 'none') {
          extras.push(`Requested reference: ${q.needs_reference.toUpperCase()}`);
        }
        const suffix = extras.length > 0 ? ` (${extras.join(' · ')})` : '';
        return {
          type: 'listItem',
          content: [p(`${q.question}${suffix}`)],
        };
      }),
    });
    plainLines.push(
      'Questions:',
      ...questions.map((q, idx) => `${idx + 1}. ${q.question}`)
    );
  }

  const replyHint = input.workspaceUrl
    ? `Reply directly to this Jira comment (e.g. "1: <answer>") or submit answers in MSP AI Workspace (${input.workspaceUrl}) to automatically resume Agent A1.`
    : 'Reply directly to this Jira comment (e.g. "1: <answer>") or submit answers in MSP AI Workspace to automatically resume Agent A1.';
  blocks.push(p(replyHint, 'How to Resume: '));
  plainLines.push(`How to Resume: ${replyHint}`);

  return {
    adf: {
      type: 'doc',
      version: 1,
      content: blocks,
    },
    plainPreview: plainLines.join('\n'),
  };
}

export interface PostJiraCommentResult {
  ok: boolean;
  posted: boolean;
  skipped?: boolean;
  deduplicated?: boolean;
  commentId?: string;
  commentUrl?: string;
  reason?: string;
}

/**
 * Automatically posts a formatted clarification comment on the Jira issue whenever
 * Agent A1 pauses a ticket in NEEDS_INFO (missing details, doc/schema needed,
 * unresolved multi-repo target, or repo mismatch guard).
 *
 * Non-blocking: never throws or prevents workflow transition if Jira is unconfigured
 * or temporarily unreachable. Deduplicated per (tenant, ticketKey, specVersion).
 */
export async function postJiraNeedsInfoComment(params: {
  tenantId: string;
  ticketId: string;
  ticketKey: string;
  project?: DbProjectRecord | null;
  specVersion: number;
  headline: string;
  summary: string;
  clarityScore?: number;
  ambiguities?: string[];
  questions: ClarificationQuestion[];
}): Promise<PostJiraCommentResult> {
  const cleanKey = (params.ticketKey || '').trim().toUpperCase();
  if (!cleanKey || !/^[A-Z][A-Z0-9_]+-\d+$/.test(cleanKey)) {
    return { ok: true, posted: false, skipped: true, reason: 'Ticket key is not a valid Jira issue key.' };
  }

  if (params.project && params.project.ticketSystem !== 'Jira') {
    return {
      ok: true,
      posted: false,
      skipped: true,
      reason: `Project ticket system is ${params.project.ticketSystem} (not Jira).`,
    };
  }

  const projectSecrets = params.project
    ? await getProjectDecryptedSecrets(params.tenantId, params.project.id).catch(() => null)
    : null;

  const rawSiteUrl = (
    projectSecrets?.jiraSiteUrl ||
    params.project?.integrationConfig?.jiraSiteUrl ||
    process.env.JIRA_BASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const email = (
    projectSecrets?.jiraEmail ||
    params.project?.integrationConfig?.jiraEmail ||
    process.env.JIRA_EMAIL ||
    ''
  ).trim();
  const apiToken = (projectSecrets?.jiraApiToken || process.env.JIRA_API_TOKEN || '').trim();

  if (!rawSiteUrl || !email || !apiToken) {
    return {
      ok: true,
      posted: false,
      skipped: true,
      reason: 'Jira credentials not configured for this project or environment.',
    };
  }

  const urlCheck = validateExternalHttpsUrl(rawSiteUrl);
  if (!urlCheck.ok) {
    return { ok: false, posted: false, reason: `Invalid Jira Site URL: ${urlCheck.error}` };
  }
  const baseUrl = urlCheck.normalized;

  const idempotencyKey = `jira-comment:${params.tenantId}:${cleanKey}:NEEDS_INFO:v${params.specVersion}`;
  if (postedCommentKeys.has(idempotencyKey)) {
    return {
      ok: true,
      posted: false,
      deduplicated: true,
      reason: `Clarification comment for ${cleanKey} v${params.specVersion} was already posted to Jira.`,
    };
  }

  const publicAppUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const workspaceUrl = publicAppUrl ? `${publicAppUrl}/tasks/${encodeURIComponent(params.ticketId)}` : undefined;

  const { adf, plainPreview } = buildJiraNeedsInfoCommentAdf({
    ticketKey: cleanKey,
    specVersion: params.specVersion,
    headline: params.headline,
    summary: params.summary,
    clarityScore: params.clarityScore,
    ambiguities: params.ambiguities,
    questions: params.questions,
    workspaceUrl,
  });

  const authHeader = Buffer.from(`${email}:${apiToken}`).toString('base64');

  try {
    const res = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(cleanKey)}/comment`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ body: adf }),
    });

    if (!res.ok) {
      const errText = redactSecretsInText(await res.text().catch(() => ''), [apiToken, email]);
      const msg = `Jira auto-comment failed for ${cleanKey} (HTTP ${res.status}): ${errText.slice(0, 180)}`;
      await logActivityEvent(params.tenantId, {
        ticketId: params.ticketId,
        ticketKey: cleanKey,
        agentId: 'A1',
        level: 'WARNING',
        summary: msg,
      }).catch(() => {});
      return { ok: false, posted: false, reason: msg };
    }

    const json = (await res.json().catch(() => ({}))) as { id?: string; self?: string };
    const commentId = json.id ? String(json.id) : undefined;
    const commentUrl = commentId
      ? `${baseUrl}/browse/${encodeURIComponent(cleanKey)}?focusedCommentId=${encodeURIComponent(commentId)}`
      : `${baseUrl}/browse/${encodeURIComponent(cleanKey)}`;

    postedCommentKeys.add(idempotencyKey);

    await logActivityEvent(params.tenantId, {
      ticketId: params.ticketId,
      ticketKey: cleanKey,
      agentId: 'A1',
      level: 'SUCCESS',
      summary: `Auto-commented on Jira ${cleanKey} with ${params.questions.length} clarification question(s)${commentId ? ` (comment #${commentId})` : ''}.`,
      technicalLog: plainPreview.slice(0, 1200),
    }).catch(() => {});

    return {
      ok: true,
      posted: true,
      commentId,
      commentUrl,
    };
  } catch (err) {
    const msg = redactSecretsInText(
      err instanceof Error ? err.message : 'Network error posting Jira comment',
      [apiToken, email]
    );
    await logActivityEvent(params.tenantId, {
      ticketId: params.ticketId,
      ticketKey: cleanKey,
      agentId: 'A1',
      level: 'WARNING',
      summary: `Jira auto-comment network warning for ${cleanKey}: ${msg}`,
    }).catch(() => {});
    return { ok: false, posted: false, reason: msg };
  }
}

/**
 * Parses a human's Jira comment reply into structured clarification answers
 * (supporting numbered replies like "1: ...", "Q1: ..." as well as free-text replies).
 */
export function parseHumanJiraClarificationComment(
  rawBody: unknown,
  askedQuestions: ClarificationQuestion[] = []
): {
  text: string;
  answers: Record<string, string>;
  additionalNotes: string;
} {
  const text = (typeof rawBody === 'string' ? rawBody : parseJiraDescription(rawBody, '')).trim();
  if (!text) {
    return { text: '', answers: {}, additionalNotes: '' };
  }

  const answers: Record<string, string> = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    const match = line.match(/^(?:Q(\d+)|(\d+))[).:\-\s]+(.+)$/i);
    if (!match) continue;
    const num = Number(match[1] || match[2]);
    const val = (match[3] || '').trim();
    if (!val || !Number.isFinite(num) || num <= 0) continue;
    const q = askedQuestions.find((item) => item.number === num) ?? askedQuestions[num - 1];
    const key = q?.id || `Q${num}`;
    answers[key] = answers[key] ? `${answers[key]} ${val}` : val;
  }

  // If user replied in free-text without numbers, attach it to the first asked question (or Q1)
  if (Object.keys(answers).length === 0) {
    const firstKey = askedQuestions[0]?.id || 'Q1';
    answers[firstKey] = text;
  }

  return {
    text,
    answers,
    additionalNotes: text,
  };
}
