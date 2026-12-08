// This is for testing
import { AGENT_DEFINITIONS, WORKFLOW_STAGE_META } from '@/lib/constants/agents';
import { ALLOWED_TRANSITIONS } from '@/domain/state-machine/workflowMachine';
import { okJson } from '@/server/http/response';

export async function GET() {
  return okJson({
    agents: Object.values(AGENT_DEFINITIONS),
    states: WORKFLOW_STAGE_META,
    transitions: ALLOWED_TRANSITIONS,
    invariants: {
      independentSandboxes: true,
      testingBeforeReview: true,
      maxCombinedReturnLoops: 3,
      allowedAutonomousTargetBranch: 'develop',
      masterProtected: true,
    },
  });
}
