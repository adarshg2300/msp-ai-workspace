import { errorJson, okJson } from '@/server/http/response';
import { listRepoBranches } from '@/server/github/gitExecutor';

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const repoParam = (url.searchParams.get('repo') || '').trim();
    const envRepo =
      process.env.GITHUB_ORG && process.env.GITHUB_REPO
        ? `${process.env.GITHUB_ORG.trim()}/${process.env.GITHUB_REPO.trim()}`
        : '';
    const repo = repoParam || envRepo;

    const result = await listRepoBranches(repo);
    return okJson(result);
  } catch (err) {
    return errorJson(
      'GITHUB_BRANCHES_ERROR',
      err instanceof Error ? err.message : 'Failed to load GitHub repository branches',
      500
    );
  }
}
