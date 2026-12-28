import {
  OUT_OF_SCOPE_CATEGORIES,
  type DemoScenarioId,
  type PriorityLevel,
  type Project,
  type RiskLevel,
  type Ticket,
  type TicketCategory,
} from '@/domain/models/types';
import { validateBranchTarget } from '@/domain/state-machine/workflowMachine';

export interface CreateTaskInput {
  title: string;
  description: string;
  category: TicketCategory;
  projectId: string;
  repositoryId: string;
  priority: PriorityLevel;
  reporter: string;
  expectedBehaviour: string;
  acceptanceCriteria: string[];
  relevantModules: string[];
  technicalNotes: string;
  referenceLinks: string[];
  attachments: Array<{ name: string; type: string; sizeKb: number }>;
  aiEligible: boolean;
  riskReview: RiskLevel;
  targetBranch: string;
  scenarioId: DemoScenarioId;
  runIntegrationTests: boolean;
  runE2eTests: boolean;
}

export interface TaskValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  warnings: string[];
}

const ALLOWED_ATTACHMENT_EXTENSIONS = ['.md', '.txt', '.json', '.yaml', '.yml', '.png', '.jpg', '.pdf', '.csv'];
const MAX_TITLE_LENGTH = 140;
const MAX_DESCRIPTION_LENGTH = 4000;
const MAX_ATTACHMENT_SIZE_KB = 10240;

export function validateCreateTaskInput(
  input: CreateTaskInput,
  projects: Project[],
  existingTickets: Ticket[]
): TaskValidationResult {
  const errors: Record<string, string> = {};
  const warnings: string[] = [];

  const title = input.title.trim();
  const description = input.description.trim();

  if (!title) {
    errors.title = 'Task title is required.';
  } else if (title.length < 5) {
    errors.title = 'Task title must be at least 5 characters.';
  } else if (title.length > MAX_TITLE_LENGTH) {
    errors.title = `Task title cannot exceed ${MAX_TITLE_LENGTH} characters (currently ${title.length}).`;
  }

  if (!description) {
    errors.description = 'Task description is required.';
  } else if (description.length < 10) {
    errors.description = 'Description must be at least 10 characters so Agent A1 understands the task.';
  } else if (description.length > MAX_DESCRIPTION_LENGTH) {
    errors.description = `Description exceeds maximum allowed length of ${MAX_DESCRIPTION_LENGTH} characters (currently ${description.length}).`;
  }

  const project = projects.find((p) => p.id === input.projectId);
  if (!project) {
    errors.projectId = 'Selected project is invalid or unavailable in the current tenant.';
  }

  const activeRepos = (project?.repositories ?? []).filter((r) => r.isActive !== false);
  const isMultiRepo = activeRepos.length > 1;
  const repository = project?.repositories.find((r) => r.id === input.repositoryId);
  const hasIntegrationRepo = Boolean(project?.integrationConfig?.githubRepo?.trim());
  if (!repository) {
    if (isMultiRepo) {
      errors.repositoryId =
        'This project has multiple repositories (e.g. Web, Mobile, Backend). Explicitly select the target repository to prevent wrong-repo changes.';
    } else if (!hasIntegrationRepo) {
      errors.repositoryId = 'A valid repository must be selected.';
    }
  } else if (repository.isActive === false) {
    errors.repositoryId = `Repository "${repository.fullName}" is archived and cannot receive new tasks.`;
  } else if (
    repository.connectionState !== 'Connected' &&
    repository.connectionState !== 'Connected (demo)'
  ) {
    errors.repositoryId = `Repository "${repository.name}" is unavailable (${repository.connectionState}). Connect or repair the repository before submitting.`;
  }

  if (!input.reporter.trim()) {
    errors.reporter = 'Reporter name is required.';
  }

  const normalizedTitle = title.toLowerCase();
  const duplicate = existingTickets.find(
    (t) =>
      t.projectId === input.projectId &&
      t.title.trim().toLowerCase() === normalizedTitle &&
      t.state !== 'STOPPED' &&
      t.state !== 'REJECTED'
  );
  if (duplicate) {
    errors.duplicate = `Duplicate task detected: "${duplicate.key}" already exists with the same title in this project.`;
  }

  const projectWorkingBranch =
    repository?.defaultBranch?.trim() ||
    project?.integrationConfig?.workingBranch?.trim() ||
    project?.repositories[0]?.defaultBranch?.trim() ||
    'develop';
  const repoPrimaryProtected =
    repository?.protectedBranches?.find((b) => ['master', 'main'].includes(b.toLowerCase())) ||
    project?.integrationConfig?.protectedBranch?.trim() ||
    'master';
  const branchCheck = validateBranchTarget(input.targetBranch, {
    allowedTargetBranch: projectWorkingBranch,
    protectedBranch: repoPrimaryProtected,
  });
  if (!branchCheck.allowed) {
    errors.targetBranch =
      branchCheck.reason ?? `Target branch must be "${projectWorkingBranch}".`;
  }

  const isOutOfScope = OUT_OF_SCOPE_CATEGORIES.includes(input.category);
  if (isOutOfScope && input.aiEligible) {
    errors.category = `"${input.category}" is outside first-release autonomous scope (database migrations, infrastructure changes, production deployments, and incident response must be handled by humans). Disable AI-eligible or choose an eligible category.`;
  }

  if (!input.aiEligible) {
    warnings.push(
      'Task is NOT labelled ai-eligible. It will be stored as a manual/human backlog ticket and will not trigger autonomous agent execution.'
    );
  }

  const cleanedCriteria = input.acceptanceCriteria.map((c) => c.trim()).filter(Boolean);
  if (cleanedCriteria.some((c) => c.length < 8)) {
    errors.acceptanceCriteria = 'Each acceptance criterion must be a meaningful testable statement (at least 8 characters).';
  }
  if (cleanedCriteria.length === 0 && input.aiEligible && input.scenarioId !== 'clarification_required') {
    warnings.push(
      'No acceptance criteria provided. A1 Requirement Analysis Agent may route this ticket to NEEDS_INFO for clarification.'
    );
  }

  for (const link of input.referenceLinks) {
    const trimmed = link.trim();
    if (trimmed && !/^https?:\/\/.+/.test(trimmed)) {
      errors.referenceLinks = `Invalid reference URL: "${trimmed}". Must start with http:// or https://.`;
      break;
    }
  }

  for (const file of input.attachments) {
    const lower = file.name.toLowerCase();
    const hasValidExt = ALLOWED_ATTACHMENT_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!hasValidExt) {
      errors.attachments = `Unsupported attachment file type "${file.name}". Allowed: ${ALLOWED_ATTACHMENT_EXTENSIONS.join(', ')}.`;
      break;
    }
    if (file.sizeKb <= 0 || file.sizeKb > MAX_ATTACHMENT_SIZE_KB) {
      errors.attachments = `Attachment "${file.name}" size (${file.sizeKb} KB) is invalid or exceeds 10 MB limit.`;
      break;
    }
  }

  if (project) {
    const missingReadiness: string[] = [];
    if (!project.readiness.rootClaudeMd) missingReadiness.push('Root CLAUDE.md');
    if (!project.readiness.testingGuide) missingReadiness.push('Testing guide');
    if (!project.readiness.gitBranchProtection) missingReadiness.push('Git branch protection');
    if (missingReadiness.length > 0) {
      warnings.push(
        `Project "${project.name}" is missing readiness items (${missingReadiness.join(', ')}). Autonomous quality may be reduced or escalated.`
      );
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    warnings,
  };
}
