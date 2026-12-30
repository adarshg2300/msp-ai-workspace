export interface AppBuildInfo {
  version: string;
  commit: string | null;
  shortCommit: string | null;
  branch: string | null;
  startedAt: string;
}

const APP_VERSION = (process.env.APP_VERSION || '2.1.1').trim();
const SERVER_STARTED_AT = new Date().toISOString();

export function getBuildInfo(): AppBuildInfo {
  const commit =
    (
      process.env.RENDER_GIT_COMMIT ||
      process.env.GIT_COMMIT ||
      process.env.VERCEL_GIT_COMMIT_SHA ||
      ''
    ).trim() || null;

  const branch =
    (
      process.env.RENDER_GIT_BRANCH ||
      process.env.GIT_BRANCH ||
      process.env.VERCEL_GIT_COMMIT_REF ||
      ''
    ).trim() || null;

  return {
    version: APP_VERSION,
    commit,
    shortCommit: commit ? commit.slice(0, 7) : null,
    branch,
    startedAt: SERVER_STARTED_AT,
  };
}
