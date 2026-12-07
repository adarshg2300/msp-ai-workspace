/**
 * Adapter interfaces matching MSP Multi-Agent Delivery System Technical Design (Section 7.3).
 * In DEMO MODE, simulated adapters operate purely in memory and never connect to external accounts.
 * Production deployments swap these implementations for Jira/GitHub/FastAPI/Temporal REST + MCP adapters.
 */

export interface TicketAdapter {
  readonly provider: 'Jira' | 'Azure DevOps' | 'Linear';
  readonly isDemo: boolean;
  getTicket(ticketKey: string): Promise<{ key: string; status: string; labels: string[] }>;
  addComment(ticketKey: string, body: string, idempotencyKey: string): Promise<{ commentId: string; deduplicated: boolean }>;
  setStatus(ticketKey: string, status: string): Promise<{ ok: boolean; status: string }>;
  addLabel(ticketKey: string, label: string): Promise<{ ok: boolean; label: string }>;
  verifyWebhook(signature: string, payload: string): boolean;
}

export interface GitAdapter {
  readonly provider: 'GitHub' | 'GitLab' | 'Azure Repos';
  readonly isDemo: boolean;
  openPr(params: {
    repo: string;
    branch: string;
    baseBranch: 'develop';
    title: string;
    body: string;
  }): Promise<{ prNumber: number; url: string; draft: boolean }>;
  postCheck(params: {
    repo: string;
    headSha: string;
    name: string;
    conclusion: 'success' | 'failure';
    summary: string;
  }): Promise<{ checkId: string }>;
  postReview(params: {
    repo: string;
    prNumber: number;
    event: 'APPROVE' | 'REQUEST_CHANGES';
    commentsCount: number;
  }): Promise<{ reviewId: string }>;
  merge(params: {
    repo: string;
    prNumber: number;
    baseBranch: string;
    headSha: string;
    commitTitle: string;
  }): Promise<{ merged: boolean; mergedSha?: string; error?: string }>;
  branchStatus(repo: string, branch: string): Promise<{ upToDate: boolean; mergeableState: 'clean' | 'dirty' }>;
  verifyWebhook(signature: string, payload: string): boolean;
}

export class DemoTicketAdapter implements TicketAdapter {
  readonly provider: 'Jira' | 'Azure DevOps' | 'Linear';
  readonly isDemo = true;
  private seenKeys = new Set<string>();

  constructor(provider: 'Jira' | 'Azure DevOps' | 'Linear' = 'Jira') {
    this.provider = provider;
  }

  async getTicket(ticketKey: string) {
    return { key: ticketKey, status: 'In Progress', labels: ['ai-eligible'] };
  }

  async addComment(ticketKey: string, _body: string, idempotencyKey: string) {
    if (this.seenKeys.has(idempotencyKey)) {
      return { commentId: `demo-comment-${ticketKey}-dup`, deduplicated: true };
    }
    this.seenKeys.add(idempotencyKey);
    return { commentId: `demo-comment-${ticketKey}-${this.seenKeys.size}`, deduplicated: false };
  }

  async setStatus(_ticketKey: string, status: string) {
    return { ok: true, status };
  }

  async addLabel(_ticketKey: string, label: string) {
    return { ok: true, label };
  }

  verifyWebhook(signature: string, _payload: string) {
    return signature.startsWith('sha256=');
  }
}

export class DemoGitAdapter implements GitAdapter {
  readonly provider: 'GitHub' | 'GitLab' | 'Azure Repos';
  readonly isDemo = true;

  constructor(provider: 'GitHub' | 'GitLab' | 'Azure Repos' = 'GitHub') {
    this.provider = provider;
  }

  async openPr(params: {
    repo: string;
    branch: string;
    baseBranch: 'develop';
    title: string;
    body: string;
  }) {
    const prNumber = 240 + Math.floor(Math.random() * 50);
    return {
      prNumber,
      url: `https://github.demo.local/${params.repo}/pull/${prNumber}`,
      draft: true,
    };
  }

  async postCheck(params: {
    repo: string;
    headSha: string;
    name: string;
    conclusion: 'success' | 'failure';
    summary: string;
  }) {
    return { checkId: `chk-${params.headSha.slice(0, 7)}-${params.conclusion}` };
  }

  async postReview(params: {
    repo: string;
    prNumber: number;
    event: 'APPROVE' | 'REQUEST_CHANGES';
    commentsCount: number;
  }) {
    return { reviewId: `rev-${params.prNumber}-${params.event.toLowerCase()}` };
  }

  async merge(params: {
    repo: string;
    prNumber: number;
    baseBranch: string;
    headSha: string;
    commitTitle: string;
  }) {
    if (params.baseBranch !== 'develop') {
      return {
        merged: false,
        error: `Layer 2 Merge Guard blocked merge: target branch "${params.baseBranch}" is forbidden. Only "develop" is permitted.`,
      };
    }
    return {
      merged: true,
      mergedSha: `m9${params.headSha.slice(0, 5)}`,
    };
  }

  async branchStatus(_repo: string, _branch: string) {
    return { upToDate: true, mergeableState: 'clean' as const };
  }

  verifyWebhook(signature: string, _payload: string) {
    return signature.startsWith('sha256=');
  }
}
