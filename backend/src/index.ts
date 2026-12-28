import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { GET as getHealth } from '@/routes/health';
import { GET as getAgents } from '@/routes/agents';
import { GET as getApprovals } from '@/routes/approvals';
import { POST as postApprovalDecide } from '@/routes/approvalDecide';
import { GET as getAudit } from '@/routes/audit';
import { GET as getBudget } from '@/routes/budget';
import { POST as postContractsValidate } from '@/routes/contractsValidate';
import { GET as getOpenApi } from '@/routes/openapi';
import { GET as getProjects, POST as postProject, DELETE as deleteProjectRoute } from '@/routes/projects';
import { GET as getTickets, POST as postTicket } from '@/routes/tickets';
import { GET as getTicketById } from '@/routes/ticketById';
import { POST as postTicketTransition } from '@/routes/ticketTransition';
import { POST as postTicketContracts } from '@/routes/ticketContracts';
import { GET as getProdStatus } from '@/routes/prod/status';
import { POST as postProdReset } from '@/routes/prod/reset';
import { GET as getProdProjects, POST as postProdProject } from '@/routes/prod/projects';
import {
  PATCH as patchProdProjectById,
  DELETE as deleteProdProjectById,
} from '@/routes/prod/projectById';
import {
  POST as postProdProjectRepository,
  PATCH as patchProdProjectRepository,
  DELETE as deleteProdProjectRepository,
} from '@/routes/prod/projectRepositories';
import { POST as postProdTicket } from '@/routes/prod/tickets';
import {
  DELETE as deleteProdTicketById,
  PATCH_REPOSITORY as patchProdTicketRepository,
} from '@/routes/prod/ticketById';
import { POST as postProdTicketStep } from '@/routes/prod/ticketStep';
import { POST as postProdTicketAutoStart } from '@/routes/prod/ticketAutoStart';
import { POST as postProdTicketPause } from '@/routes/prod/ticketPause';
import { POST as postProdTicketRetry } from '@/routes/prod/ticketRetry';
import { POST as postProdTicketStop } from '@/routes/prod/ticketStop';
import { POST as postProdSyncJira } from '@/routes/prod/syncJira';
import {
  GET as getProdGithubBranches,
  POST as postProdGithubBranches,
} from '@/routes/prod/githubBranches';
import {
  postGenerateSecret,
  postRevealProjectSecret,
  postRotateProjectSecret,
} from '@/routes/prod/secrets';
import { POST as postProdIntegrationsTest } from '@/routes/prod/integrationsTest';
import {
  GET as getProdProjectMemory,
  POST_CARD as postProdProjectMemoryCard,
  DELETE_CARD as deleteProdProjectMemoryCard,
  POST_REINDEX as postProdProjectMemoryReindex,
} from '@/routes/prod/projectMemory';
import { POST as postJiraWebhook } from '@/routes/webhooks/jira';
import { POST as postGithubWebhook } from '@/routes/webhooks/github';
import { POST as postGitlabWebhook } from '@/routes/webhooks/gitlab';
import { errorJson } from '@/server/http/response';
import { startJiraAutoSyncPoller } from '@/server/jira/syncService';

function loadEnvFiles(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '..', '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        const rawValue = trimmed.slice(eq + 1).trim();
        const value = rawValue.replace(/^["']|["']$/g, '');
        if (key && process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
    } catch {
      // ignore unreadable env file
    }
  }
}

loadEnvFiles();

async function readNodeRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function nodeReqToWebRequest(req: http.IncomingMessage): Promise<Request> {
  const host = req.headers.host || '127.0.0.1:4000';
  const proto = (req.headers['x-forwarded-proto'] as string) || 'http';
  const url = `${proto}://${host}${req.url || '/'}`;

  const headers = new Headers();
  for (const [key, val] of Object.entries(req.headers)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const v of val) headers.append(key, v);
    } else {
      headers.set(key, val);
    }
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return new Request(url, { method, headers });
  }

  const bodyBuf = await readNodeRequestBody(req);
  return new Request(url, {
    method,
    headers,
    body: bodyBuf.length > 0 ? new Uint8Array(bodyBuf) : undefined,
  });
}

function applyCorsHeaders(res: http.ServerResponse, req: http.IncomingMessage): void {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-API-Key, X-Tenant-Id, X-Actor-Name, X-User-Role, X-Jira-Signature, X-Hub-Signature, X-Hub-Signature-256, X-GitHub-Event, X-GitHub-Delivery, X-Gitlab-Token, X-Gitlab-Event, X-Gitlab-Event-UUID, X-Atlassian-Webhook-Identifier'
  );
  res.setHeader('Access-Control-Allow-Credentials', 'true');
}

export async function routeRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  // Core endpoints
  if (pathname === '/api/health' && method === 'GET') return getHealth();
  if (pathname === '/api/agents' && method === 'GET') return getAgents();
  if (pathname === '/api/openapi' && method === 'GET') return getOpenApi(request);
  if (pathname === '/api/audit' && method === 'GET') return getAudit(request);
  if (pathname === '/api/budget' && method === 'GET') return getBudget(request);
  if (pathname === '/api/contracts/validate' && method === 'POST') {
    return postContractsValidate(request);
  }

  // Approvals
  if (pathname === '/api/approvals' && method === 'GET') return getApprovals(request);
  const approvalDecideMatch = pathname.match(/^\/api\/approvals\/([^/]+)\/decide$/);
  if (approvalDecideMatch && method === 'POST') {
    return postApprovalDecide(request, {
      params: { id: decodeURIComponent(approvalDecideMatch[1]) },
    });
  }

  // Projects
  if (pathname === '/api/projects' && method === 'GET') return getProjects(request);
  if (pathname === '/api/projects' && method === 'POST') return postProject(request);
  const projectByIdMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projectByIdMatch && method === 'DELETE') {
    return deleteProjectRoute(request, {
      params: { id: decodeURIComponent(projectByIdMatch[1]) },
    });
  }

  // Tickets
  if (pathname === '/api/tickets' && method === 'GET') return getTickets(request);
  if (pathname === '/api/tickets' && method === 'POST') return postTicket(request);

  const ticketTransitionMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/transition$/);
  if (ticketTransitionMatch && method === 'POST') {
    return postTicketTransition(request, {
      params: { id: decodeURIComponent(ticketTransitionMatch[1]) },
    });
  }

  const ticketContractsMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/contracts$/);
  if (ticketContractsMatch && method === 'POST') {
    return postTicketContracts(request, {
      params: { id: decodeURIComponent(ticketContractsMatch[1]) },
    });
  }

  const ticketByIdMatch = pathname.match(/^\/api\/tickets\/([^/]+)$/);
  if (ticketByIdMatch && method === 'GET') {
    return getTicketById(request, {
      params: { id: decodeURIComponent(ticketByIdMatch[1]) },
    });
  }

  // Prod endpoints
  if (pathname === '/api/prod/status' && method === 'GET') return getProdStatus(request);
  if (pathname === '/api/prod/reset' && method === 'POST') return postProdReset(request);
  if (pathname === '/api/prod/github/branches' && method === 'GET') {
    return getProdGithubBranches(request);
  }
  if (pathname === '/api/prod/github/branches' && method === 'POST') {
    return postProdGithubBranches(request);
  }
  if (pathname === '/api/prod/secrets/generate' && method === 'POST') {
    return postGenerateSecret(request);
  }
  if (pathname === '/api/prod/integrations/test' && method === 'POST') {
    return postProdIntegrationsTest(request);
  }

  if (pathname === '/api/prod/projects' && method === 'GET') return getProdProjects(request);
  if (pathname === '/api/prod/projects' && method === 'POST') return postProdProject(request);

  const prodProjectSecretsRevealMatch = pathname.match(
    /^\/api\/prod\/projects\/([^/]+)\/secrets\/reveal$/
  );
  if (prodProjectSecretsRevealMatch && method === 'POST') {
    return postRevealProjectSecret(request, {
      params: { id: decodeURIComponent(prodProjectSecretsRevealMatch[1]) },
    });
  }

  const prodProjectSecretsRotateMatch = pathname.match(
    /^\/api\/prod\/projects\/([^/]+)\/secrets\/rotate$/
  );
  if (prodProjectSecretsRotateMatch && method === 'POST') {
    return postRotateProjectSecret(request, {
      params: { id: decodeURIComponent(prodProjectSecretsRotateMatch[1]) },
    });
  }

  const prodProjectMemoryCardByIdMatch = pathname.match(
    /^\/api\/prod\/projects\/([^/]+)\/memory\/cards\/([^/]+)$/
  );
  if (prodProjectMemoryCardByIdMatch && method === 'DELETE') {
    return deleteProdProjectMemoryCard(request, {
      params: {
        id: decodeURIComponent(prodProjectMemoryCardByIdMatch[1]),
        cardId: decodeURIComponent(prodProjectMemoryCardByIdMatch[2]),
      },
    });
  }

  const prodProjectMemoryCardsMatch = pathname.match(
    /^\/api\/prod\/projects\/([^/]+)\/memory\/cards$/
  );
  if (prodProjectMemoryCardsMatch && method === 'POST') {
    return postProdProjectMemoryCard(request, {
      params: { id: decodeURIComponent(prodProjectMemoryCardsMatch[1]) },
    });
  }

  const prodProjectMemoryReindexMatch = pathname.match(
    /^\/api\/prod\/projects\/([^/]+)\/memory\/reindex$/
  );
  if (prodProjectMemoryReindexMatch && method === 'POST') {
    return postProdProjectMemoryReindex(request, {
      params: { id: decodeURIComponent(prodProjectMemoryReindexMatch[1]) },
    });
  }

  const prodProjectMemoryMatch = pathname.match(/^\/api\/prod\/projects\/([^/]+)\/memory$/);
  if (prodProjectMemoryMatch && method === 'GET') {
    return getProdProjectMemory(request, {
      params: { id: decodeURIComponent(prodProjectMemoryMatch[1]) },
    });
  }

  const prodProjectRepoByIdMatch = pathname.match(
    /^\/api\/prod\/projects\/([^/]+)\/repositories\/([^/]+)$/
  );
  if (prodProjectRepoByIdMatch) {
    const id = decodeURIComponent(prodProjectRepoByIdMatch[1]);
    const repoId = decodeURIComponent(prodProjectRepoByIdMatch[2]);
    if (method === 'PATCH') return patchProdProjectRepository(request, { params: { id, repoId } });
    if (method === 'DELETE') return deleteProdProjectRepository(request, { params: { id, repoId } });
  }

  const prodProjectReposMatch = pathname.match(/^\/api\/prod\/projects\/([^/]+)\/repositories$/);
  if (prodProjectReposMatch && method === 'POST') {
    return postProdProjectRepository(request, {
      params: { id: decodeURIComponent(prodProjectReposMatch[1]) },
    });
  }

  const prodProjectByIdMatch = pathname.match(/^\/api\/prod\/projects\/([^/]+)$/);
  if (prodProjectByIdMatch) {
    const id = decodeURIComponent(prodProjectByIdMatch[1]);
    if (method === 'PATCH') return patchProdProjectById(request, { params: { id } });
    if (method === 'DELETE') return deleteProdProjectById(request, { params: { id } });
  }

  if (pathname === '/api/prod/tickets' && method === 'POST') return postProdTicket(request);
  if (pathname === '/api/prod/tickets/sync-jira' && method === 'POST') {
    return postProdSyncJira(request);
  }

  const prodTicketRepoMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)\/repository$/);
  if (prodTicketRepoMatch && method === 'PATCH') {
    return patchProdTicketRepository(request, {
      params: { id: decodeURIComponent(prodTicketRepoMatch[1]) },
    });
  }

  const prodTicketStepMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)\/step$/);
  if (prodTicketStepMatch && method === 'POST') {
    return postProdTicketStep(request, {
      params: { id: decodeURIComponent(prodTicketStepMatch[1]) },
    });
  }

  const prodTicketAutoStartMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)\/auto-start$/);
  if (prodTicketAutoStartMatch && method === 'POST') {
    return postProdTicketAutoStart(request, {
      params: { id: decodeURIComponent(prodTicketAutoStartMatch[1]) },
    });
  }

  const prodTicketPauseMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)\/pause$/);
  if (prodTicketPauseMatch && method === 'POST') {
    return postProdTicketPause(request, {
      params: { id: decodeURIComponent(prodTicketPauseMatch[1]) },
    });
  }

  const prodTicketStopMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)\/stop$/);
  if (prodTicketStopMatch && method === 'POST') {
    return postProdTicketStop(request, {
      params: { id: decodeURIComponent(prodTicketStopMatch[1]) },
    });
  }

  const prodTicketRetryMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)\/retry$/);
  if (prodTicketRetryMatch && method === 'POST') {
    return postProdTicketRetry(request, {
      params: { id: decodeURIComponent(prodTicketRetryMatch[1]) },
    });
  }

  const prodTicketByIdMatch = pathname.match(/^\/api\/prod\/tickets\/([^/]+)$/);
  if (prodTicketByIdMatch && method === 'DELETE') {
    return deleteProdTicketById(request, {
      params: { id: decodeURIComponent(prodTicketByIdMatch[1]) },
    });
  }

  // Webhooks
  if (pathname === '/api/webhooks/jira' && method === 'POST') return postJiraWebhook(request);
  if (pathname === '/api/webhooks/github' && method === 'POST') return postGithubWebhook(request);
  if (pathname === '/api/webhooks/gitlab' && method === 'POST') return postGitlabWebhook(request);

  return errorJson('NOT_FOUND', `Backend route ${method} ${pathname} not found.`, 404);
}

export function createBackendServer(): http.Server {
  return http.createServer(async (req, res) => {
    applyCorsHeaders(res, req);

    if ((req.method || '').toUpperCase() === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    try {
      const webReq = await nodeReqToWebRequest(req);
      const webRes = await routeRequest(webReq);

      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'access-control-allow-origin') {
          res.setHeader(key, value);
        }
      });

      const body = Buffer.from(await webRes.arrayBuffer());
      res.end(body);
    } catch (err) {
      const fallback = errorJson(
        'INTERNAL_SERVER_ERROR',
        err instanceof Error ? err.message : 'Unexpected backend error',
        500
      );
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(await fallback.text());
    }
  });
}

// Start standalone HTTP server when executed directly
const isDirectEntry =
  typeof require !== 'undefined'
    ? require.main === module
    : Boolean(process.argv[1] && process.argv[1].endsWith('index.ts'));

if (isDirectEntry || process.env.MSP_START_SERVER === 'true') {
  const port = Number(process.env.BACKEND_PORT || process.env.API_PORT || 4000);
  const host = process.env.BACKEND_HOST || '0.0.0.0';
  const server = createBackendServer();

  server.listen(port, host, () => {
    console.log(`[msp-backend] Standalone API server listening on http://${host}:${port}`);
    startJiraAutoSyncPoller();
  });
}
