import crypto from 'node:crypto';
import type { UserRole } from '@/domain/models/types';
import { errorJson } from '@/server/http/response';

const VALID_ROLES = new Set<UserRole>(['Admin', 'Tech Lead', 'Developer', 'QA', 'Viewer']);

export interface RequestContext {
  tenantId: string;
  actor: string;
  role: UserRole;
  authenticated: boolean;
}

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Extracts multi-tenant & RBAC request context from HTTP headers.
 * In production, pair this with OIDC/JWT gateway verification or MSP_API_KEY.
 */
export function extractRequestContext(request: Request): RequestContext {
  const tenantId = (request.headers.get('x-tenant-id') || 'tenant-msp-default').trim();
  const actor = (request.headers.get('x-actor-name') || 'Workspace Admin').trim();
  const rawRole = (request.headers.get('x-user-role') || 'Admin').trim() as UserRole;
  const role: UserRole = VALID_ROLES.has(rawRole) ? rawRole : 'Viewer';

  const configuredKey = process.env.MSP_API_KEY?.trim();
  const providedKey =
    request.headers.get('x-api-key')?.trim() ||
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ||
    '';

  const authenticated = !configuredKey
    ? true
    : Boolean(providedKey && timingSafeEquals(providedKey, configuredKey));

  return { tenantId, actor, role, authenticated };
}

/**
 * Protects mutating API endpoints when MSP_API_KEY is configured.
 */
export function requireApiAuth(request: Request): { ctx: RequestContext } | { error: Response } {
  const ctx = extractRequestContext(request);
  if (!ctx.authenticated) {
    return {
      error: errorJson(
        'UNAUTHORIZED',
        'Missing or invalid X-API-Key / Authorization Bearer token.',
        401
      ),
    };
  }
  return { ctx };
}

/**
 * Allows same-origin browser UI requests (Sec-Fetch-Site: same-origin) OR valid MSP_API_KEY.
 * Blocks unauthenticated external scripts while keeping the Prod UI frictionless.
 */
export function requireApiAuthOrSameOrigin(
  request: Request
): { ctx: RequestContext } | { error: Response } {
  const ctx = extractRequestContext(request);
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (ctx.authenticated || secFetchSite === 'same-origin') {
    return { ctx };
  }
  return {
    error: errorJson(
      'UNAUTHORIZED',
      'Missing or invalid X-API-Key / Authorization Bearer token.',
      401
    ),
  };
}

// Lightweight sliding-window rate limiter to protect free-tier compute & AI budgets
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(
  bucketKey: string,
  maxRequests = 120,
  windowMs = 60_000
): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  const existing = rateBuckets.get(bucketKey);

  if (!existing || existing.resetAt <= now) {
    const next = { count: 1, resetAt: now + windowMs };
    rateBuckets.set(bucketKey, next);
    return { allowed: true, remaining: maxRequests - 1, resetAt: next.resetAt };
  }

  if (existing.count >= maxRequests) {
    return { allowed: false, remaining: 0, resetAt: existing.resetAt };
  }

  existing.count += 1;
  return { allowed: true, remaining: maxRequests - existing.count, resetAt: existing.resetAt };
}
