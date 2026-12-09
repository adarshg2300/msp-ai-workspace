import type { ApprovalRequest, UserRole } from '@/domain/models/types';

export type ActionPermission =
  | 'ticket:create'
  | 'workflow:control'
  | 'workflow:stop'
  | 'clarification:answer'
  | 'approval:spec'
  | 'approval:qa'
  | 'approval:code_review'
  | 'approval:escalation'
  | 'approval:release_master'
  | 'integration:manage'
  | 'settings:edit'
  | 'budget:reset'
  | 'security:kill_switch';

export const ROLE_PERMISSIONS: Record<UserRole, ActionPermission[]> = {
  Admin: [
    'ticket:create',
    'workflow:control',
    'workflow:stop',
    'clarification:answer',
    'approval:spec',
    'approval:qa',
    'approval:code_review',
    'approval:escalation',
    'approval:release_master',
    'integration:manage',
    'settings:edit',
    'budget:reset',
    'security:kill_switch',
  ],
  'Tech Lead': [
    'ticket:create',
    'workflow:control',
    'workflow:stop',
    'clarification:answer',
    'approval:spec',
    'approval:code_review',
    'approval:escalation',
    'approval:release_master',
    'security:kill_switch',
  ],
  Developer: [
    'ticket:create',
    'workflow:control',
    'clarification:answer',
    'approval:code_review',
  ],
  QA: [
    'ticket:create',
    'workflow:control',
    'clarification:answer',
    'approval:qa',
  ],
  Viewer: [],
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  Admin: 'Full workspace control: settings, integrations, budgets, kill switch, and all approval gates.',
  'Tech Lead': 'Approves high-risk specs, human code reviews, escalations, release gates, and workflow kill switches.',
  Developer: 'Creates tickets, answers clarifications, runs demos, and performs peer human code-review sign-offs.',
  QA: 'Creates tickets, runs demos, inspects test suites, and signs off high-risk QA verification.',
  Viewer: 'Read-only stakeholder access. Cannot approve requests, modify settings, or mutate workflow state.',
};

export function hasPermission(role: UserRole, permission: ActionPermission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function assertAuthorized(
  role: UserRole,
  permission: ActionPermission,
  contextLabel?: string
): { allowed: true } | { allowed: false; reason: string } {
  if (hasPermission(role, permission)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Authorization denied: role "${role}" lacks "${permission}" permission${
      contextLabel ? ` for ${contextLabel}` : ''
    }. Backend policy enforced.`,
  };
}

export function canActOnApproval(
  role: UserRole,
  approval: ApprovalRequest
): { allowed: true } | { allowed: false; reason: string } {
  if (approval.allowedRoles.includes(role)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Authorization denied: "${approval.type}" requires one of [${approval.allowedRoles.join(
      ', '
    )}]. Current role "${role}" cannot approve or reject this gate.`,
  };
}

export function assertTenantAccess(
  activeTenantId: string,
  resourceTenantId: string,
  resourceLabel: string
): { allowed: true } | { allowed: false; reason: string } {
  if (activeTenantId === resourceTenantId) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Tenant isolation violation blocked: active tenant "${activeTenantId}" cannot access ${resourceLabel} owned by tenant "${resourceTenantId}".`,
  };
}
