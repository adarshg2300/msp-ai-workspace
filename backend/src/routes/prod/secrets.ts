import { assertAuthorized } from '@/domain/permissions/rbac';
import { checkRateLimit, requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  revealProjectWebhookSecret,
  rotateProjectWebhookSecret,
} from '@/server/repositories/mspRepository';
import { generateRandomSecret } from '@/server/security/secretVault';

export const dynamic = 'force-dynamic';

type GeneratedSecretKind = 'gh' | 'jira' | 'api' | 'enc';
const VALID_GENERATE_KINDS = new Set<GeneratedSecretKind>(['gh', 'jira', 'api', 'enc']);

/**
 * Generates an on-demand CSPRNG random secret key (webhook HMAC secrets, MSP_API_KEY, MSP_ENCRYPTION_KEY).
 * Never persists master/API keys on the server.
 */
export async function postGenerateSecret(request: Request): Promise<Response> {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'generate cryptographic secret');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const rl = checkRateLimit(`secrets-generate:${auth.ctx.tenantId}:${auth.ctx.actor}`, 60, 60_000);
  if (!rl.allowed) {
    return errorJson('RATE_LIMITED', 'Too many secret generation requests. Wait a moment.', 429);
  }

  let body: { kind?: string; projectKey?: string } = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw) as { kind?: string; projectKey?: string };
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  const kind = (body.kind || 'api').trim().toLowerCase() as GeneratedSecretKind;
  if (!VALID_GENERATE_KINDS.has(kind)) {
    return errorJson(
      'INVALID_SECRET_KIND',
      'kind must be one of "gh", "jira", "api", or "enc".',
      400
    );
  }

  const projectKey = typeof body.projectKey === 'string' ? body.projectKey : undefined;
  const secret = generateRandomSecret(kind, projectKey);
  return okJson({
    kind,
    secret,
    algorithm: 'CSPRNG-AES-256',
    byteLength: kind === 'api' || kind === 'enc' ? 32 : 24,
  });
}

/**
 * Reveals an existing project's webhook HMAC secret (GitHub or Jira ONLY — API tokens/PATs are strictly write-only).
 * Logs an audit event on every reveal.
 */
export async function postRevealProjectSecret(
  request: Request,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'reveal project webhook secret');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const rl = checkRateLimit(`secrets-reveal:${auth.ctx.tenantId}:${auth.ctx.actor}`, 30, 60_000);
  if (!rl.allowed) {
    return errorJson('RATE_LIMITED', 'Too many reveal requests. Wait a moment.', 429);
  }

  let body: { kind?: string };
  try {
    body = (await request.json()) as { kind?: string };
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  const rawKind = (body.kind || '').trim().toLowerCase();
  if (rawKind !== 'github' && rawKind !== 'gitlab' && rawKind !== 'jira') {
    return errorJson(
      'INVALID_SECRET_KIND',
      'Only webhook secrets ("github" | "gitlab" | "jira") can be revealed. PATs and API keys are strictly write-only.',
      400
    );
  }
  const kind: 'github' | 'jira' = rawKind === 'jira' ? 'jira' : 'github';

  try {
    const revealed = await revealProjectWebhookSecret(
      auth.ctx.tenantId,
      context.params.id,
      kind,
      auth.ctx.actor
    );
    if (!revealed) {
      return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
    }
    return okJson({
      projectKey: revealed.projectKey,
      kind: rawKind,
      secret: revealed.secret,
    });
  } catch (err) {
    return errorJson(
      'SECRET_REVEAL_FAILED',
      err instanceof Error ? err.message : 'Failed to reveal webhook secret',
      500
    );
  }
}

/**
 * Rotates a project's GitHub, GitLab, or Jira webhook secret to a fresh CSPRNG value and audits the rotation.
 */
export async function postRotateProjectSecret(
  request: Request,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'rotate project webhook secret');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const rl = checkRateLimit(`secrets-rotate:${auth.ctx.tenantId}:${auth.ctx.actor}`, 20, 60_000);
  if (!rl.allowed) {
    return errorJson('RATE_LIMITED', 'Too many secret rotation requests. Wait a moment.', 429);
  }

  let body: { kind?: string };
  try {
    body = (await request.json()) as { kind?: string };
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  const rawKind = (body.kind || '').trim().toLowerCase();
  if (rawKind !== 'github' && rawKind !== 'gitlab' && rawKind !== 'jira') {
    return errorJson('INVALID_SECRET_KIND', 'kind must be "github", "gitlab", or "jira".', 400);
  }
  const kind: 'github' | 'jira' = rawKind === 'jira' ? 'jira' : 'github';

  try {
    const rotated = await rotateProjectWebhookSecret(
      auth.ctx.tenantId,
      context.params.id,
      kind,
      auth.ctx.actor
    );
    if (!rotated) {
      return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
    }
    return okJson({
      project: rotated.project,
      kind,
      secret: rotated.secret,
    });
  } catch (err) {
    return errorJson(
      'SECRET_ROTATE_FAILED',
      err instanceof Error ? err.message : 'Failed to rotate webhook secret',
      500
    );
  }
}
