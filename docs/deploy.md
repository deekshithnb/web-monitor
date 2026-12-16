# Deploying Your Own Web Monitor

Each project runs its own copy of web-monitor with its own MongoDB database ([ADR-0011](architecture/decisions/0011-self-hosted-toolkit.md)). Pick one of the three ways below, then connect your site with the [integration guide](integration-guide.md).

Every copy needs the same three settings; the rest are optional. Generate the two secrets with `openssl rand -hex 32` and keep them out of git.

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | Yes | MongoDB 7.0+ connection string |
| `INGEST_KEY` | Yes (production) | Secret your site sends with every report. Without it, ingest answers `503` |
| `DASHBOARD_PASSWORD` | Yes (production) | Admin password (resolve issues, change alerts). Without it, the dashboard answers `503` |
| `DASHBOARD_VIEWER_PASSWORD` | No | Read-only password: viewers see everything but cannot resolve issues or change alerts. Changing either password signs everyone out |
| `MONGODB_DB` | No (`web_monitor`) | Database name; use one per environment if they share a cluster |
| `MONITOR_NAME` | No (`Web Monitor`) | Name in the dashboard header, browser tab and sign-in page |
| `RETENTION_DAYS` | No (`14`) | Days to keep events, errors, traces and logs. Issues are kept |
| `STORAGE_LIMIT_MB` | No | Your MongoDB plan's storage size; the Overview then shows how full it is |
| `SOURCEMAP_KEY` | No | Key build pipelines use to upload source maps ([kit README](../kit/README.md#source-maps)). Without it, uploads answer `503` |
| `SOURCEMAP_STORAGE` | No (`mongodb`) | Where uploaded maps are kept: `mongodb` (GridFS, in the same database) or `s3` |
| `SOURCEMAP_S3_BUCKET` | With `s3` | S3 bucket for maps. Region and credentials come from `AWS_REGION` and the server's IAM role (or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) |
| `SOURCEMAP_S3_PREFIX` | No (`sourcemaps/`) | Key prefix inside the bucket |
| `SOURCEMAP_S3_ENDPOINT` | No | Only for S3-compatible stores such as MinIO or Cloudflare R2 |
| `MONITOR_URL` | No | The dashboard's public address, for links in alert messages |
| `SMTP_URL` | For email alerts | SMTP server for email alerts, e.g. `smtps://USER:PASSWORD@email-smtp.eu-west-1.amazonaws.com:465` |
| `ALERT_EMAIL_FROM` | For email alerts | Sender address of alert emails |
| `CRON_SECRET` | On Vercel | Protects `/api/alerts/check` for schedulers ([alerts guide](alerts.md#how-checks-run)) |
| `ALERT_CHECK_INTERVAL_SECONDS` | No (`60`) | Seconds between alert checks on long-running servers (Docker, `npm start`); `0` = off |

`.env.template` in the repository lists the same variables with comments.

## Option A: Vercel + MongoDB Atlas

Best when the team already uses Vercel. About 20 minutes.

1. **Database.** In MongoDB Atlas, create a cluster (MongoDB 7.0 or newer) and a database user. Under **Network Access**, allow Vercel to connect. Vercel has no fixed outgoing IP addresses on most plans, so this usually means `0.0.0.0/0` together with a strong database password. Copy the connection string.
2. **Project.** Fork or copy this repository, then import it in Vercel (**Add New → Project**). `vercel.json` sets the framework to Next.js; no build settings need changing.
3. **Settings.** Under **Settings → Environment Variables**, set `MONGODB_URI`, `INGEST_KEY` and `DASHBOARD_PASSWORD`, plus any optional variables, then deploy.
4. **Check.** Open `https://<your-project>.vercel.app/healthz`; it returns `ok`. Open the dashboard and sign in. Indexes and retention rules are created on the first request.

## Option B: Docker Compose (app + MongoDB on one server)

Best for a VM or on-premises server. Needs Docker with the Compose plugin. About 10 minutes.

```bash
cp .env.template .env
```

Set `INGEST_KEY` and `DASHBOARD_PASSWORD` in `.env` (and `MONITOR_NAME` if you like). Compose sets `MONGODB_URI` itself. Then:

```bash
docker compose up -d --build
```

The dashboard runs on http://localhost:4000 (change the port with `PORT` in `.env`). MongoDB data is kept in the `mongo-data` volume, so it survives restarts and upgrades. To upgrade after pulling new code, run the same command again.

Put a reverse proxy with HTTPS (for example Caddy or nginx) in front of port 4000 before sites send data to it: browsers block a secure page from sending to an `http://` address.

## Option C: Docker image with your own MongoDB

Best when MongoDB already runs elsewhere (Atlas or a managed service).

```bash
docker build -t web-monitor .
```

```bash
docker run -d -p 4000:4000 -e MONGODB_URI="<connection string>" -e INGEST_KEY="<secret>" -e DASHBOARD_PASSWORD="<password>" web-monitor
```

The image runs the Next.js standalone server as a non-root user and has a health check on `/healthz`.

## After deploying

1. Note the monitor's address (for example `https://monitor.example.com`) and the `INGEST_KEY`.
2. Follow the [integration guide](integration-guide.md) to add the script tag to your site and, for Next.js or Node.js servers, the instrumentation files.
3. Browse your site for a minute, then open the dashboard. Page views and vitals appear within a few seconds.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `/healthz` works but pages show "Storage unavailable" | `MONGODB_URI` is wrong, or the database does not allow connections from the host (Atlas Network Access) |
| Dashboard or ingest answers `503` | `DASHBOARD_PASSWORD` or `INGEST_KEY` is not set |
| Site data never arrives | The site's key differs from `INGEST_KEY` (the monitor answers `401`), or the monitor is on `http://` while the site is on `https://` |
| `docker compose up` stops with "Set INGEST_KEY in .env" | `.env` is missing or the variable is empty |
