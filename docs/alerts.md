# Alerts

The monitor can tell you when something breaks: in Slack, by email, or by calling a webhook (an incident-management tool, a chat workflow, or your own service). Everything is set up on the **Alerts** page; alerts that fire are kept there in a history for 90 days, whether or not a channel is attached.

## Rules

| Rule | Fires when | Default |
| --- | --- | --- |
| **New issue** | An error that has not been seen before arrives | Every new issue, once |
| **Issue came back** | An issue marked resolved happens again | At most once an hour per issue |
| **Error spike** | Errors in a short window reach a minimum and a multiple of the usual rate (the hour before) | 20+ errors in 5 min and 3× usual; at most every 30 min |
| **Slow pages** | A web vital's p75 over a window is worse than a limit, with enough samples | LCP p75 over 4 s in 30 min, 20+ samples; at most every 2 h |
| **Failing upstream call** | A call to another service fails more than a share of the time (one named call, or any) | 20%+ of 10+ calls in 10 min; at most every 30 min |
| **Bad release** | A release that went live recently has a much higher error rate than the release before it, or brings many new issues ([how releases are judged](deploys.md#how-a-release-is-judged)) | 2× the previous browser errors per page view and 1+ per 100 page views, after 50+ page views, or 5+ new issues; releases from the last 24 h; once per release |

Each rule can be limited to one environment (for example `production`) and, for issues and spikes, to browser or server errors. The **cooldown** stops a second alert for the same subject (the same issue, vital or call) within that time. More than 5 new issues found in one check are sent as one summary message.

On an empty Alerts page, **Add recommended rules** creates all six with the defaults above and attaches every channel.

## Channels

| Channel | Setup |
| --- | --- |
| **Slack** | Create a Slack app with *Incoming Webhooks* turned on ([api.slack.com/apps](https://api.slack.com/apps)), add a webhook to the channel that should get alerts, and paste its URL |
| **Email** | Set `SMTP_URL` on the monitor (below), then add the addresses |
| **Webhook** | Any HTTPS endpoint. Optional signing secret |

Use **Test** next to a channel to send a test message; the result shows on the page and in the history. Saved Slack and webhook URLs are secrets and are never shown again in full.

**Webhook body:**

```json
{
  "event": "alert",
  "kind": "new_issue",
  "rule": "New issue",
  "key": "issue:5903c21f49457032",
  "title": "New issue: TypeError: Cannot read properties of undefined (reading 'total')",
  "text": "browser · production · /cart · release 1.4.2\n1 event · first seen 2026-12-16 05:43:40 UTC",
  "url": "https://monitor.example.com/issues/6b22250d4e64e88de0c4173f",
  "monitor": "Web Monitor",
  "firedAt": "2026-12-16T05:44:30.448Z"
}
```

`event` is `alert.test` for test messages. With a signing secret, the `X-Web-Monitor-Signature` header is `sha256=` followed by the hex HMAC-SHA256 of the raw body. To check it in Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const expected = Buffer.from(`sha256=${createHmac("sha256", SECRET).update(rawBody).digest("hex")}`);
const given = Buffer.from(req.headers["x-web-monitor-signature"] ?? "");
const valid = given.length === expected.length && timingSafeEqual(given, expected);
```

## Settings

| Variable | Needed for | Purpose |
| --- | --- | --- |
| `MONITOR_URL` | Links in messages | The dashboard's public address, e.g. `https://monitor.example.com`. Without it, checks started by a request use that request's address, and timer checks send messages without a link |
| `SMTP_URL` | Email | SMTP server, e.g. `smtps://USER:PASSWORD@email-smtp.eu-west-1.amazonaws.com:465` (AWS SES), `smtp://apikey:KEY@smtp.sendgrid.net:587`. Put special characters in the password URL-encoded |
| `ALERT_EMAIL_FROM` | Email | Sender, e.g. `Web Monitor <alerts@example.com>`; must be allowed by the SMTP provider |
| `CRON_SECRET` | Scheduled checks | Protects `/api/alerts/check` (below) |
| `ALERT_CHECK_INTERVAL_SECONDS` | Long-running servers | Seconds between timer checks; default `60`, `0` turns the timer off |

## How checks run

A check runs all rules once. Three things start one, and a lock in MongoDB makes sure only one runs at a time, so nothing is sent twice even with several servers:

1. **When errors arrive.** After the ingest endpoint stores errors, it runs a check (at most once every 5 seconds). New issues, issues coming back and error spikes are reported within seconds on every kind of hosting.
2. **A timer**, every minute, when the monitor runs as a long-lived server: Docker, `npm start`, a VM, AWS App Runner or ECS. Nothing to set up.
3. **`/api/alerts/check`**, called by a scheduler with `Authorization: Bearer <CRON_SECRET>`. Needed on serverless hosting (Vercel), where there is no timer. Slow pages and failing upstream calls are not caused by errors, so on serverless they are only checked when this runs.

### Vercel

Set `CRON_SECRET` in the project. On a **Pro** plan, add to `vercel.json` (Vercel sends the `Authorization` header by itself):

```json
{
  "crons": [{ "path": "/api/alerts/check", "schedule": "* * * * *" }]
}
```

**Hobby** plans only allow a daily cron job. New issues, issues coming back and error spikes still alert within seconds (check 1 above). For the other rules, call the endpoint from an outside scheduler every few minutes, for example a GitHub Actions workflow:

```yaml
on:
  schedule: [{ cron: "*/5 * * * *" }]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}" https://monitor.example.com/api/alerts/check
```

(GitHub runs scheduled workflows on a best-effort basis, often a few minutes late.)

### Docker, VM, AWS App Runner / ECS

Nothing extra: the timer checks every minute. Set `MONITOR_URL` so messages link to the dashboard.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Test message fails with a status code | The Slack or webhook URL is wrong or revoked; for webhooks, the receiver rejected it |
| Email test fails with `SMTP_URL is not set` | Set `SMTP_URL` (and `ALERT_EMAIL_FROM`) on the monitor and restart it |
| Alerts appear in the history but nobody is told | The rule has no channels (**Sends to: History only**), or the delivery failed (red name in the history; hover for the reason) |
| Slow pages or failing calls never alert on Vercel | No scheduler calls `/api/alerts/check`; see *Vercel* above |
| “Last check” on the Alerts page is old | On serverless: no scheduler and no recent errors. Elsewhere: `ALERT_CHECK_INTERVAL_SECONDS` is `0`, or check the server log for “Alert check failed” |
| An issue from before alerts were set up alerts as new | It cannot: issues created before the update count their first occurrence as their creation time |
