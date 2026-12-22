#!/usr/bin/env node
/**
 * Web Monitor kit: tells the monitor about a deploy, so release health and the
 * deploy markers on the dashboard show its commit, branch, author and a link.
 * No dependencies; Node.js 18+. Run it in the pipeline that deploys the site,
 * after the build (or after the new version is live, where the pipeline knows).
 *
 *   node scripts/mark-deploy.mjs [options]
 *
 * Options (each falls back to an environment variable):
 *   --url <monitor URL>     WEB_MONITOR_URL
 *   --key <ingest key>      WEB_MONITOR_KEY (the monitor's INGEST_KEY)
 *   --app <app id>          WEB_MONITOR_APP_ID or NEXT_PUBLIC_WEB_MONITOR_APP_ID
 *   --env <environment>     WEB_MONITOR_ENV or NEXT_PUBLIC_WEB_MONITOR_ENV (default production)
 *   --release <release>     WEB_MONITOR_RELEASE or NEXT_PUBLIC_WEB_MONITOR_RELEASE, else the
 *                           first 12 characters of the commit. Must match the release the site reports.
 *   --commit, --branch, --by, --link, --notes   detected from GitHub Actions, AWS Amplify,
 *                           AWS CodeBuild, GitLab, Bitbucket and Vercel when not given
 *   --repo <https URL>      WEB_MONITOR_REPO_URL, e.g. https://github.com/acme/shop, to link the commit
 *   --strict                exit with an error when the report fails (default: warn and continue)
 *
 * A failed report never stops a deploy unless --strict is given. The monitor
 * also detects deploys without this script, when data from a new release
 * first arrives; this adds the details.
 */

const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (!arg.startsWith("--")) continue;
  const name = arg.slice(2);
  if (name === "strict") opts.strict = true;
  else opts[name] = args[++i];
}
const env = process.env;
const first = (...values) => values.find((v) => typeof v === "string" && v.trim())?.trim();

// What each CI system calls the commit, branch, author and run.
const ci = (() => {
  if (env.GITHUB_ACTIONS) {
    return {
      provider: "github-actions",
      commit: env.GITHUB_SHA,
      branch: env.GITHUB_REF_NAME,
      by: env.GITHUB_ACTOR,
      link: env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : undefined,
      repo: env.GITHUB_REPOSITORY ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}` : undefined,
    };
  }
  if (env.AWS_APP_ID && env.AWS_BRANCH) {
    const region = env.AWS_REGION || env.AWS_DEFAULT_REGION;
    return {
      provider: "amplify",
      commit: env.AWS_COMMIT_ID,
      branch: env.AWS_BRANCH,
      link:
        region && env.AWS_JOB_ID
          ? `https://${region}.console.aws.amazon.com/amplify/apps/${env.AWS_APP_ID}/branches/${encodeURIComponent(env.AWS_BRANCH)}/deployments/${env.AWS_JOB_ID}`
          : undefined,
    };
  }
  if (env.CODEBUILD_BUILD_ID) {
    return { provider: "codebuild", commit: env.CODEBUILD_RESOLVED_SOURCE_VERSION, branch: env.CODEBUILD_WEBHOOK_HEAD_REF?.replace(/^refs\/heads\//, ""), link: env.CODEBUILD_BUILD_URL };
  }
  if (env.GITLAB_CI) {
    return { provider: "gitlab", commit: env.CI_COMMIT_SHA, branch: env.CI_COMMIT_REF_NAME, by: env.GITLAB_USER_LOGIN, link: env.CI_PIPELINE_URL, repo: env.CI_PROJECT_URL };
  }
  if (env.BITBUCKET_BUILD_NUMBER) {
    return { provider: "bitbucket", commit: env.BITBUCKET_COMMIT, branch: env.BITBUCKET_BRANCH, repo: env.BITBUCKET_GIT_HTTP_ORIGIN };
  }
  if (env.VERCEL) {
    return { provider: "vercel", commit: env.VERCEL_GIT_COMMIT_SHA, branch: env.VERCEL_GIT_COMMIT_REF, by: env.VERCEL_GIT_COMMIT_AUTHOR_LOGIN };
  }
  return {};
})();

const commit = first(opts.commit, ci.commit);
const repo = first(opts.repo, env.WEB_MONITOR_REPO_URL, ci.repo)?.replace(/\.git$/, "").replace(/\/$/, "");
const config = {
  url: first(opts.url, env.WEB_MONITOR_URL)?.replace(/\/$/, ""),
  key: first(opts.key, env.WEB_MONITOR_KEY),
  body: {
    app: first(opts.app, env.WEB_MONITOR_APP_ID, env.NEXT_PUBLIC_WEB_MONITOR_APP_ID),
    env: first(opts.env, env.WEB_MONITOR_ENV, env.NEXT_PUBLIC_WEB_MONITOR_ENV) ?? "production",
    release: first(opts.release, env.WEB_MONITOR_RELEASE, env.NEXT_PUBLIC_WEB_MONITOR_RELEASE, commit && /^[0-9a-f]{7,40}$/i.test(commit) ? commit.slice(0, 12) : undefined),
    commit,
    branch: first(opts.branch, ci.branch),
    deployedBy: first(opts.by, ci.by),
    // The GitHub Actions run, else the commit in the repository, else the CI system's own page.
    url: first(
      opts.link,
      ci.provider === "github-actions" ? ci.link : undefined,
      repo && commit && /^https:\/\//.test(repo) ? `${repo}/commit/${commit}` : undefined,
      ci.link,
    ),
    provider: first(opts.provider, ci.provider),
    notes: first(opts.notes),
  },
};

function stop(message) {
  console[opts.strict ? "error" : "warn"](`mark-deploy: ${message}`);
  process.exit(opts.strict ? 1 : 0);
}

if (!config.url) stop("set --url or WEB_MONITOR_URL; deploy not reported");
if (!config.key) stop("set --key or WEB_MONITOR_KEY (the monitor's INGEST_KEY); deploy not reported");
if (!config.body.app) stop("set --app or WEB_MONITOR_APP_ID; deploy not reported");
if (!config.body.release) stop("set --release or WEB_MONITOR_RELEASE (or run where the commit is known); deploy not reported");

try {
  const res = await fetch(`${config.url}/api/deploys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Web-Monitor-Key": config.key },
    body: JSON.stringify(config.body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) stop(`the monitor answered ${res.status} ${(await res.text()).slice(0, 200)}`);
  const { app, env: environment, release } = config.body;
  console.log(`mark-deploy: reported ${app} ${release} (${environment})${config.body.commit ? ` at ${config.body.commit.slice(0, 12)}` : ""}`);
} catch (err) {
  stop(`could not reach the monitor: ${err instanceof Error ? err.message : err}`);
}
