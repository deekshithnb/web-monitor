# Web Monitor Toolkit

Turns web-monitor from a tool built for one site into a front-end monitoring tool any project can run. Each project deploys **its own copy** (app + MongoDB), connects its site with a **script tag**, and copies an **instrumentation kit** into its server code. Decision record: [ADR-0011](../architecture/decisions/0011-self-hosted-toolkit.md).

## 1. Goal

A team that has never seen this repository can:

1. deploy its own web-monitor (Vercel + MongoDB Atlas, or Docker) from the README;
2. add one script tag to its site for browser monitoring;
3. copy a few files into its Next.js or Node.js server for errors, traces and logs;
4. get readable stack traces (source maps), see what a visitor did before an error (sessions), and be told when something breaks (alerts).

## 2. What stays the same

- One copy serves one project: one MongoDB database, one dashboard password, one ingest key. No accounts, organizations or project switcher.
- Ingest formats, collections and pages from [lean v1](../lean-v1/README.md).
- Browser data is collected by the script served from the monitor (`/monitor.js`), not by an npm package.

## 3. Delivery plan

| Step | Scope | Done when | Estimate |
| --- | --- | --- | --- |
| T1 | Generic setup: configurable dashboard name and storage limit, release filter, Dockerfile and `docker-compose` (app + MongoDB), deploy guide | A new team can run its own copy from the README in under 30 minutes | 12 h |
| T2 | Script tag v2: `data-*` settings (sample rate, ignore rules, consent), noise filtering, versioned script path, browser errors linked to the server trace that rendered the page | The tag works unchanged on a plain HTML site and a Next.js site | 12 h |
| T3 | Instrumentation kit: generic copy-in files for Next.js (errors, traces, logs, upstream calls) and plain Node.js (Express-style hooks) | A fresh Next.js app reports errors, traces and logs in about 15 minutes | 14 h |
| T4 | Source maps: upload endpoint, maps stored per release, upload command for build pipelines, original file and line shown in stack traces | A minified production error shows its original source location | 16 h |
| T5 | Sessions and journeys: session id, page changes and clicks (element only, never typed text), Sessions list and session timeline, sessions affected per issue | An error shows what the visitor did just before it | 20 h |
| T6 | Alerts: new issue, reopened issue, error spike, vital regression, failing upstream call; email, Slack and webhook; scheduled checks with cooldowns; settings and history | A new production error sends a message within about 2 minutes | 20 h |

T1 to T3 make a copy deployable and connectable; T4 to T6 are independent and can be reordered.

## 4. Progress

- **T1** done (2026-12-16): `MONITOR_NAME` and `STORAGE_LIMIT_MB` settings (the storage card no longer assumes a fixed plan size); release filter on every page, kept in links, with issues filtered to those that occurred in the release; `Dockerfile` (standalone Next.js server, non-root, health check), `docker-compose.yml` (app + MongoDB 8 with a data volume), `.env.template`; [deploy guide](../deploy.md). Tested by running the standalone server build against MongoDB 8.0 with a custom name, storage limit and two releases. Docker itself was not available on the development machine, so `docker build` and `docker compose up` have not been run yet.
