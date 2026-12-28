import { assertAuthorized } from '@/domain/permissions/rbac';
import {
  extractClarificationAttachment,
  extractReferenceLinkSummary,
  type RawClarificationAttachment,
} from '@/server/ai/documentExtractor';
import {
  archiveKnowledgeCard,
  getProjectMemorySnapshot,
  saveOrDeltaUpdateRepoIndex,
  upsertKnowledgeCard,
  type KnowledgeCardType,
} from '@/server/ai/projectMemory';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  getProjectDecryptedSecrets,
  getProjectTicketMetrics,
  listProjects,
} from '@/server/repositories/mspRepository';
import { loadRepoContextForTicket } from '@/server/workflow/agentHelpers';

const VALID_CARD_TYPES = new Set<KnowledgeCardType>([
  'human_rule',
  'bug_pattern',
  'review_lesson',
  'test_lesson',
  'architecture_fact',
  'doc_reference',
  'anti_pattern',
]);

export async function GET(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const projects = await listProjects(auth.ctx.tenantId);
  const project = projects.find(
    (p) => p.id === context.params.id || p.projectKey.toLowerCase() === context.params.id.toLowerCase()
  );
  if (!project) {
    return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
  }

  const repoName =
    project.integrationConfig?.githubRepo || project.repositories[0]?.fullName || '';

  const [ticketMetrics] = await Promise.all([
    getProjectTicketMetrics(auth.ctx.tenantId, project.id).catch(() => undefined),
  ]);

  const snapshot = await getProjectMemorySnapshot({
    tenantId: auth.ctx.tenantId,
    projectId: project.id,
    repositoryName: repoName,
    projectTicketMetrics: ticketMetrics,
  });

  return okJson({
    projectId: project.id,
    projectKey: project.projectKey,
    projectName: project.name,
    ...snapshot,
  });
}

export async function POST_CARD(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'train project agent memory');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const projects = await listProjects(auth.ctx.tenantId);
  const project = projects.find(
    (p) => p.id === context.params.id || p.projectKey.toLowerCase() === context.params.id.toLowerCase()
  );
  if (!project) {
    return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
  }

  let body: {
    cardType?: KnowledgeCardType;
    moduleTag?: string;
    title?: string;
    content?: string;
    relatedFiles?: string[];
    attachment?: RawClarificationAttachment;
    referenceUrl?: string;
  };
  try {
    body = await request.json();
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  let finalTitle = (body.title || '').trim();
  let finalContent = (body.content || '').trim();
  let finalCardType: KnowledgeCardType =
    body.cardType && VALID_CARD_TYPES.has(body.cardType) ? body.cardType : 'human_rule';
  let sourceType: 'manual' | 'uploaded_doc' = 'manual';

  if (body.attachment) {
    const extracted = extractClarificationAttachment(
      body.attachment,
      `${project.name} ${finalTitle} ${body.moduleTag || ''}`,
      1800
    );
    if (extracted) {
      finalTitle = finalTitle || `Ref ${extracted.kind.toUpperCase()}: ${extracted.name}`;
      finalContent = finalContent ? `${finalContent}\n\n${extracted.summary}` : extracted.summary;
      finalCardType = body.cardType && VALID_CARD_TYPES.has(body.cardType) ? body.cardType : 'doc_reference';
      sourceType = 'uploaded_doc';
    }
  } else if (body.referenceUrl && body.referenceUrl.trim()) {
    const extracted = await extractReferenceLinkSummary(
      body.referenceUrl.trim(),
      `${project.name} ${finalTitle} ${body.moduleTag || ''}`,
      { maxSnippetChars: 1400 }
    );
    if (extracted) {
      finalTitle = finalTitle || `Ref Link: ${extracted.name}`;
      finalContent = finalContent ? `${finalContent}\n\n${extracted.summary}` : extracted.summary;
      finalCardType = body.cardType && VALID_CARD_TYPES.has(body.cardType) ? body.cardType : 'doc_reference';
      sourceType = 'uploaded_doc';
    }
  }

  if (!finalTitle || !finalContent) {
    return errorJson(
      'VALIDATION_ERROR',
      'Provide title & content, or attach a PDF/doc or referenceUrl to train project memory.',
      400
    );
  }

  const res = await upsertKnowledgeCard({
    tenantId: auth.ctx.tenantId,
    projectId: project.id,
    cardType: finalCardType,
    moduleTag: body.moduleTag,
    title: finalTitle,
    content: finalContent,
    relatedFiles: Array.isArray(body.relatedFiles) ? body.relatedFiles.map(String) : [],
    sourceType,
    confidence: 0.95,
    createdBy: auth.ctx.actor,
  });

  return okJson(
    {
      action: res.action,
      card: res.card,
      supersededCardId: res.supersededCardId ?? null,
    },
    res.action === 'inserted' ? 201 : 200
  );
}

export async function DELETE_CARD(
  request: Request,
  context: { params: { id: string; cardId: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'archive project memory card');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const projects = await listProjects(auth.ctx.tenantId);
  const project = projects.find(
    (p) => p.id === context.params.id || p.projectKey.toLowerCase() === context.params.id.toLowerCase()
  );
  if (!project) {
    return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
  }

  const archived = await archiveKnowledgeCard(
    auth.ctx.tenantId,
    project.id,
    context.params.cardId
  );
  if (!archived) {
    return errorJson('NOT_FOUND', `Knowledge card "${context.params.cardId}" not found.`, 404);
  }

  return okJson({ archived: true, cardId: context.params.cardId });
}

export async function POST_REINDEX(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'reindex project repository blueprint');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const projects = await listProjects(auth.ctx.tenantId);
  const project = projects.find(
    (p) => p.id === context.params.id || p.projectKey.toLowerCase() === context.params.id.toLowerCase()
  );
  if (!project) {
    return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
  }

  const secrets = await getProjectDecryptedSecrets(auth.ctx.tenantId, project.id).catch(() => null);
  const gitProvider: 'github' | 'gitlab' =
    secrets?.gitProvider ?? project.integrationConfig?.gitProvider ?? 'github';
  const gitlabBaseUrl =
    (secrets?.gitlabBaseUrl ?? project.integrationConfig?.gitlabBaseUrl ?? process.env.GITLAB_URL ?? '').trim() ||
    undefined;
  const repoName =
    project.integrationConfig?.githubRepo || project.repositories[0]?.fullName || '';
  const token = (
    secrets?.githubToken ||
    (gitProvider === 'gitlab' ? process.env.GITLAB_TOKEN : process.env.GITHUB_TOKEN) ||
    ''
  ).trim();
  const workingBranch =
    project.integrationConfig?.workingBranch || project.repositories[0]?.defaultBranch || 'develop';
  const protectedBranch = project.integrationConfig?.protectedBranch || 'master';

  if (!token || !repoName.includes('/')) {
    return errorJson(
      'REPO_NOT_CONNECTED',
      'Connect a GitHub/GitLab repository and token to build the cached Repo Blueprint.',
      400
    );
  }

  const ctx = await loadRepoContextForTicket({
    repoName,
    candidateRefs: [workingBranch, protectedBranch, 'main', 'master'],
    githubToken: token,
    gitProvider,
    gitlabBaseUrl,
    searchHintText: `${project.name} ${project.description} ${(project.techStack || []).join(' ')}`,
    maxFiles: 12,
    maxTotalChars: 40_000,
    perFileCharsCap: 4500,
    maxTreeEntries: 240,
  });

  const saved = await saveOrDeltaUpdateRepoIndex({
    tenantId: auth.ctx.tenantId,
    projectId: project.id,
    repositoryName: repoName,
    branch: ctx.resolvedRef || workingBranch,
    repoFiles: ctx.repoFiles,
    fetchedFiles: ctx.fetchedFiles,
  });

  return okJson({
    reindexed: true,
    cacheHit: saved.cacheHit,
    deltaFilesUpdated: saved.deltaFilesUpdated,
    repoIndex: saved.snapshot,
  });
}
