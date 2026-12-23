# Deploys and releases

The monitor knows which version of a site each error, page view and request came from, and when each version went live. With that it shows:

- **Releases** page: every release compared with the one before it: browser errors per page view, new issues, issues that got worse, vitals. A release is marked **Worse**, **Normal**, **Better** or **Too early** (not enough page views yet).
- **Deploy markers**: a dashed line on every Metrics chart where a release went live, and a **Deploys** panel.
- **Bad release** alert: tells Slack, email or a webhook when a new release has a much higher error rate than the previous one, or brings many new issues.

## How it works

The monitor never connects to your repository or your hosting. It learns about deploys in two ways, and either one is enough:

| | How | What it records | Setup |
| --- | --- | --- | --- |
| **1. Automatic** | The first time any data carrying a new release reaches the monitor | When the release went live for real visitors | None, as long as the site reports a release |
| **2. From the pipeline** | `scripts/mark-deploy.mjs` (or one `curl`) at the end of the deploy | Commit, branch, who deployed, provider, a link to the run or commit, notes | One line in the pipeline |

Use both: the pipeline gives the details, and the first data gives the real go-live time. A deploy reported by the pipeline but with no traffic yet shows as **Too early**.

### The one rule: the same release everywhere

The release must be the same string in three places, for each build:

1. what the site reports (`WEB_MONITOR_RELEASE` for the kits, `data-release` on a script tag);
2. the source map upload (`scripts/upload-sourcemaps.mjs`);
3. the deploy report (`scripts/mark-deploy.mjs`).

The simplest choice is the **first 12 characters of the commit hash**. All three default to it on Vercel and AWS Amplify, and `mark-deploy.mjs` defaults to it everywhere it can see the commit. Elsewhere, set `WEB_MONITOR_RELEASE` once in the build and let everything read it.

## Private GitHub repositories

Nothing changes for a private repository:

- The monitor **does not need access** to GitHub: no token, no app, no webhook. The pipeline sends the deploy details out to the monitor, not the other way round.
- The commit or run link stored with a deploy opens only for people who can see the repository on GitHub, as any GitHub link does.
- Secrets stay in your CI's secret store: add the monitor's `INGEST_KEY` as `WEB_MONITOR_KEY` (and `SOURCEMAP_KEY` as `WEB_MONITOR_SOURCEMAP_KEY` if you upload source maps).
- The build must be able to reach the monitor's URL over HTTPS. A monitor on a private network needs the build runner on that network (for example a self-hosted runner).

## Setups

The kit's install command copies `scripts/mark-deploy.mjs` into your project (`node kit/install.mjs scripts ../my-site` copies only the scripts). It needs Node.js 18+ and no packages. Sites using the `@deekshithnb/web-monitor` package already have it: write `npx web-monitor mark-deploy` wherever this page says `node scripts/mark-deploy.mjs` (and `npx web-monitor upload-sourcemaps` for the source map script). A failed report prints a warning and **never fails the deploy** unless you add `--strict`.

### AWS Amplify (connected to a private GitHub repository)

**With the `@deekshithnb/web-monitor` package and its committed `.env.production`, no `amplify.yml` changes are needed:** each deploy's release is the Next.js build ID, and the deploy appears when its first traffic arrives. The steps below add commit details (author, link) and are optional; if you follow them, the `WEB_MONITOR_RELEASE` line makes the release the commit instead.

Amplify builds from GitHub and exposes the commit as `AWS_COMMIT_ID`. Two things to know:

- Amplify's build variables reach the **build** but not the running server, so write the release into `.env.production` for server-rendered pages.
- `postBuild` runs **before** the new version goes live (Amplify then deploys the build). The report therefore arrives a minute or two early; the automatic detection records the real go-live time when the first visitor arrives.

`amplify.yml`:

```yaml
version: 1
frontend:
  phases:
    preBuild:
      commands:
        - npm ci
    build:
      commands:
        # The release for the kit at runtime: the commit, as the kit and scripts use by default.
        - echo "WEB_MONITOR_RELEASE=${AWS_COMMIT_ID:0:12}" >> .env.production
        - env | grep -e ^WEB_MONITOR_ >> .env.production
        - npm run build
    postBuild:
      commands:
        # Optional: readable stack traces.
        - node scripts/upload-sourcemaps.mjs --dir .next/static --url-prefix /_next/static --delete
        # Report the deploy (commit, branch, link to the commit).
        - node scripts/mark-deploy.mjs
  artifacts:
    baseDirectory: .next
    files:
      - "**/*"
  cache:
    paths:
      - node_modules/**/*
      - .next/cache/**/*
```

In Amplify → **Hosting → Environment variables** (per branch if staging and production differ):

| Variable | Value |
| --- | --- |
| `WEB_MONITOR_URL` | `https://monitor.example.com` |
| `WEB_MONITOR_KEY` | the monitor's `INGEST_KEY` |
| `WEB_MONITOR_APP_ID` | `my-shop` |
| `WEB_MONITOR_ENV` | `production` (or `staging` on the staging branch) |
| `WEB_MONITOR_REPO_URL` | `https://github.com/<org>/<repo>`, so deploys link to the commit |
| `WEB_MONITOR_SOURCEMAP_KEY` | the monitor's `SOURCEMAP_KEY`, if you upload maps |

### GitHub Actions, deploying anywhere

GitHub Actions knows the commit, branch, author and run, and `mark-deploy.mjs` reads them by itself. Run it **after** the deploy step, so the report means "live":

```yaml
name: Deploy
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      WEB_MONITOR_URL: ${{ vars.WEB_MONITOR_URL }}
      WEB_MONITOR_KEY: ${{ secrets.WEB_MONITOR_KEY }}
      WEB_MONITOR_APP_ID: my-shop
      WEB_MONITOR_ENV: production
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # The release: the first 12 characters of the commit, for every later step.
      - run: echo "WEB_MONITOR_RELEASE=${GITHUB_SHA::12}" >> "$GITHUB_ENV"
      - run: npm ci && npm run build
      - name: Upload source maps
        run: node scripts/upload-sourcemaps.mjs --dir .next/static --url-prefix /_next/static --delete
        env:
          WEB_MONITOR_SOURCEMAP_KEY: ${{ secrets.WEB_MONITOR_SOURCEMAP_KEY }}
      - name: Deploy
        run: ./deploy.sh          # your deploy: EC2, ECS, S3, Kubernetes, …
      - name: Report the deploy
        run: node scripts/mark-deploy.mjs
```

The deploy links to the Actions run. The built site must also report the same release, so pass `WEB_MONITOR_RELEASE` to the server (or bake it into the build) in your deploy step.

### AWS EC2 (your own server)

**With a deploy script on the server** (pull, build, restart):

```bash
#!/usr/bin/env bash
set -euo pipefail
cd /srv/my-shop
git pull --ff-only
export WEB_MONITOR_RELEASE="$(git rev-parse --short=12 HEAD)"
# The running app must report the same release: keep it in its environment file.
sed -i '/^WEB_MONITOR_RELEASE=/d' .env.production && echo "WEB_MONITOR_RELEASE=$WEB_MONITOR_RELEASE" >> .env.production
npm ci
npm run build
pm2 reload my-shop            # or: sudo systemctl restart my-shop
# After the restart, so the report means "live".
node scripts/mark-deploy.mjs --commit "$(git rev-parse HEAD)" --branch "$(git rev-parse --abbrev-ref HEAD)" --by "$(git log -1 --format=%an)"
```

`WEB_MONITOR_URL`, `WEB_MONITOR_KEY` and `WEB_MONITOR_APP_ID` come from the server's environment (or `.env.production`), and `WEB_MONITOR_REPO_URL` adds a commit link.

**With GitHub Actions deploying to EC2** (SSH, AWS CodeDeploy or Systems Manager): use the GitHub Actions workflow above, with the release passed to the server in the deploy step, and the report as the last step.

**With AWS CodeDeploy**: run the report from a `ValidateService` hook in `appspec.yml`, which runs once the new version is started:

```yaml
hooks:
  ValidateService:
    - location: scripts/codedeploy-report.sh
      timeout: 60
```

```bash
#!/usr/bin/env bash
# scripts/codedeploy-report.sh: CodeDeploy runs it from the deployment's copy of the app.
cd /srv/my-shop
node scripts/mark-deploy.mjs --notes "CodeDeploy $DEPLOYMENT_ID" || true
```

### Docker, ECS, Kubernetes

Pass the release into the image at build time and report after the rollout finishes:

```bash
RELEASE="$(git rev-parse --short=12 HEAD)"
docker build --build-arg WEB_MONITOR_RELEASE="$RELEASE" -t my-shop:"$RELEASE" .
# … push, then roll out …
aws ecs wait services-stable --cluster prod --services my-shop   # or: kubectl rollout status deploy/my-shop
WEB_MONITOR_RELEASE="$RELEASE" node scripts/mark-deploy.mjs
```

In the `Dockerfile`, `ARG WEB_MONITOR_RELEASE` followed by `ENV WEB_MONITOR_RELEASE=$WEB_MONITOR_RELEASE` keeps it in the running container.

### Vercel

The kit already reports the deployed commit as the release. Deploys appear automatically when the first data arrives. To add details, append `&& node scripts/mark-deploy.mjs` to the build command (it reads `VERCEL_GIT_COMMIT_SHA`, branch and author); like Amplify, the build runs before the deployment is live.

### Any other system: plain HTTP

```bash
curl -X POST "https://monitor.example.com/api/deploys" \
  -H "Content-Type: application/json" \
  -H "X-Web-Monitor-Key: $WEB_MONITOR_KEY" \
  -d '{"app":"my-shop","env":"production","release":"9f3c2a1b7d4e",
       "commit":"9f3c2a1b7d4e6f8091a2b3c4d5e6f7a8b9c0d1e2","branch":"main",
       "deployedBy":"deekshith","url":"https://github.com/acme/shop/commit/9f3c2a1b7d4e",
       "provider":"jenkins","notes":"Checkout redesign"}'
```

## `POST /api/deploys`

| Field | Required | Notes |
| --- | --- | --- |
| `app` | Yes | The app id the site reports |
| `env` | Yes | The environment the site reports |
| `release` | Yes | The release the site reports |
| `commit`, `branch`, `deployedBy`, `provider`, `notes` | No | Shown on the release page and in alerts |
| `url` | No | `https://` link to the commit, pull request or pipeline run |

Authentication: the monitor's `INGEST_KEY` in `X-Web-Monitor-Key` or `Authorization: Bearer <key>`. Responses: `202` stored, `400` invalid body, `401` wrong key, `503` storage unavailable. Reporting the same release again updates its details. Deploys are kept for a year.

### `mark-deploy.mjs` options

| Option | Environment variable | Default |
| --- | --- | --- |
| `--url` | `WEB_MONITOR_URL` | — |
| `--key` | `WEB_MONITOR_KEY` | — |
| `--app` | `WEB_MONITOR_APP_ID`, `NEXT_PUBLIC_WEB_MONITOR_APP_ID` | — |
| `--env` | `WEB_MONITOR_ENV`, `NEXT_PUBLIC_WEB_MONITOR_ENV` | `production` |
| `--release` | `WEB_MONITOR_RELEASE`, `NEXT_PUBLIC_WEB_MONITOR_RELEASE` | First 12 characters of the commit |
| `--commit`, `--branch`, `--by`, `--link`, `--provider` | — | Detected on GitHub Actions, AWS Amplify, AWS CodeBuild, GitLab CI, Bitbucket Pipelines and Vercel |
| `--repo` | `WEB_MONITOR_REPO_URL` | Detected on GitHub Actions and GitLab; used to link the commit |
| `--notes` | — | — |
| `--strict` | — | Off: a failed report only warns |

## How a release is judged

Each release is compared with the release that went live before it in the same app and environment, over all retained data that carries each release (so tabs that stay open on an old release keep counting for the old one).

- **Error rate**: browser errors per page view (shown per 100 page views). Apps that send no browser data use the share of server requests with an error.
- **Worse** when, after enough page views (50 by default), the error rate is at least **2×** the previous release's **and** at least **1%**, or when the release brought **5 or more new issues** (issues first seen in it).
- **Better** when the error rate is at most two thirds of the previous one. **Too early** before enough page views.
- **Issues that got worse**: existing issues with at least twice the errors per 1,000 page views of the previous release.

The **Bad release** alert rule uses the same comparison, with these numbers as settings. It checks releases that went live in the last 24 hours by default, and alerts once per release (cooldown 24 hours). **Add recommended rules** on the Alerts page includes it.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| No releases listed | The site reports no release (`WEB_MONITOR_RELEASE` / `data-release` empty) and no pipeline reports deploys |
| A deploy shows commit details but **Too early** forever | The site reports a different release than the pipeline: compare the release on an issue with the one on the Releases page |
| Every page load looks like a new release | The release changes per request (for example a timestamp); use the commit or a version |
| `mark-deploy: the monitor answered 401` | `WEB_MONITOR_KEY` is not the monitor's `INGEST_KEY` |
| Markers appear a minute before the error spike | Expected with Amplify and Vercel build hooks: the report is sent before go-live; the automatic first-seen time is the real one |
