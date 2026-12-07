import { getActiveAiProvider } from '@/server/ai/provider';
import { extractRequestContext } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { getTenantBudget } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const budget = await getTenantBudget(ctx.tenantId);
    return okJson({
      ...budget,
      aiProvider: getActiveAiProvider(),
      costOptimizationTips: [
        'Keep AI_PROVIDER=gemini or groq for $0 free-tier prototyping.',
        'Enable prompt caching on Anthropic to cut repeated CLAUDE.md/context token costs by up to 90%.',
        'Keep BUDGET_HARD_STOP=true so monthly spend never crosses your cap.',
      ],
    });
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to load budget telemetry',
      500
    );
  }
}
