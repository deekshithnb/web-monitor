import Link from "next/link";
import { Notice } from "@/components/Notice";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { describeRule } from "@/lib/alerts/rules";
import { CHANNEL_TYPES, channelTarget, getAlertsOverview, type AlertsOverview } from "@/lib/alerts/store";
import { listFilterOptions } from "@/lib/db";
import { firstParam } from "@/lib/filters";
import { canEdit } from "@/lib/session";
import {
  addRecommendedRulesAction,
  deleteChannelAction,
  deleteRuleAction,
  runChecksAction,
  testChannelAction,
  toggleRuleAction,
} from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alerts" };

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  let data: AlertsOverview | null = null;
  let envs: string[] = [];
  let loadError: string | null = null;
  const editable = await canEdit();
  try {
    [data, { envs }] = await Promise.all([getAlertsOverview(), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load alerts:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/alerts" />
      <Notice notice={firstParam(sp.notice)} error={firstParam(sp.error)} />
      {editable ? null : <p className="notice">Read-only access: sign in with the admin password to change alerts.</p>}
      {data ? <AlertsView d={data} envs={envs} editable={editable} /> : <StorageError message={loadError} />}
    </div>
  );
}

function AlertsView({ d, envs, editable }: { d: AlertsOverview; envs: string[]; editable: boolean }) {
  const channelName = new Map(d.channels.map((c) => [c._id.toHexString(), c.name]));
  return (
    <>
      <section className="card section">
        <div className="section-head">
          <h2>Rules</h2>
          {editable ? (
            <Link className="button" href="/alerts/rules/new">
              Add rule
            </Link>
          ) : null}
        </div>
        {d.rules.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="issue-col">Rule</th>
                  <th className="hide-narrow">Sends to</th>
                  <th className="hide-narrow">Last alert</th>
                  <th>On</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.rules.map((r) => (
                  <tr key={r._id.toHexString()} className={r.enabled ? undefined : "muted"}>
                    <td>
                      <Link href={`/alerts/rules/${r._id.toHexString()}`} className="issue-title">
                        {r.name}
                      </Link>
                      <div className="muted issue-meta">
                        <span>{describeRule(r)}</span>
                        <span>{r.env === "all" ? "all environments" : r.env}</span>
                        {r.cooldownMinutes ? <span>at most every {r.cooldownMinutes} min</span> : null}
                      </div>
                    </td>
                    <td className="hide-narrow">
                      {r.channelIds.length ? (
                        r.channelIds.map((id) => channelName.get(id.toHexString()) ?? "deleted").join(", ")
                      ) : (
                        <span className="muted">History only</span>
                      )}
                    </td>
                    <td className="nowrap muted hide-narrow">{r.lastFiredAt ? <Time at={r.lastFiredAt} /> : "Never"}</td>
                    <td>
                      {editable ? (
                        <form action={toggleRuleAction}>
                          <input type="hidden" name="id" value={r._id.toHexString()} />
                          <input type="hidden" name="enabled" value={String(!r.enabled)} />
                          <button type="submit" className={r.enabled ? "secondary" : undefined} aria-label={`Turn ${r.name} ${r.enabled ? "off" : "on"}`}>
                            {r.enabled ? "On" : "Off"}
                          </button>
                        </form>
                      ) : (
                        <span className="muted">{r.enabled ? "On" : "Off"}</span>
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <form action={deleteRuleAction}>
                          <input type="hidden" name="id" value={r._id.toHexString()} />
                          <button className="link-button" aria-label={`Delete ${r.name}`}>
                            Delete
                          </button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <p>No alert rules yet. Start with the recommended set: new issue, issue came back, error spike, slow pages, failing upstream call and bad release.</p>
            {editable ? (
              <form action={addRecommendedRulesAction} className="filters">
                <label>
                  <span className="muted">Environment</span>
                  <select name="env" defaultValue={envs.includes("production") ? "production" : "all"}>
                    <option value="all">All</option>
                    {envs.map((e) => (
                      <option key={e} value={e}>
                        {e}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit">Add recommended rules</button>
              </form>
            ) : null}
          </div>
        )}
      </section>

      <section className="card section">
        <div className="section-head">
          <h2>Channels</h2>
          {editable ? (
            <span className="actions">
              {(["slack", "email", "webhook"] as const).map((t) => (
                <Link key={t} className="button secondary" href={`/alerts/channels/new?type=${t}`}>
                  Add {CHANNEL_TYPES[t]}
                </Link>
              ))}
            </span>
          ) : null}
        </div>
        {d.channels.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="issue-col">Channel</th>
                  <th className="hide-narrow">Last delivery</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.channels.map((c) => (
                  <tr key={c._id.toHexString()}>
                    <td>
                      <Link href={`/alerts/channels/${c._id.toHexString()}`} className="issue-title">
                        {c.name}
                      </Link>
                      <div className="muted issue-meta">
                        <span>{CHANNEL_TYPES[c.type]}</span>
                        <span className="truncate">{channelTarget(c)}</span>
                      </div>
                    </td>
                    <td className="hide-narrow">
                      {c.lastDelivery ? (
                        <span title={c.lastDelivery.error}>
                          <span className={`badge ${c.lastDelivery.ok ? "good" : "poor"}`}>{c.lastDelivery.ok ? "sent" : "failed"}</span>{" "}
                          <span className="muted nowrap">{<Time at={c.lastDelivery.at} />}</span>
                        </span>
                      ) : (
                        <span className="muted">Never</span>
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <form action={testChannelAction}>
                          <input type="hidden" name="id" value={c._id.toHexString()} />
                          <button type="submit" className="secondary">
                            Test
                          </button>
                        </form>
                      ) : null}
                    </td>
                    <td>
                      {editable ? (
                        <form action={deleteChannelAction}>
                          <input type="hidden" name="id" value={c._id.toHexString()} />
                          <button className="link-button" aria-label={`Delete ${c.name}`}>
                            Delete
                          </button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">
            No channels yet. Alerts are still checked and listed in the history below; add Slack, email or a webhook to
            be told.
          </p>
        )}
      </section>

      <section className="card section">
        <div className="section-head">
          <h2>
            History <span className="muted">last {d.events.length}</span>
          </h2>
          {editable ? (
            <form action={runChecksAction}>
              <button type="submit" className="secondary">
                Run checks now
              </button>
            </form>
          ) : null}
        </div>
        <p className="muted">
          {d.lastRunAt ? (
            <>
              Last check <Time at={d.lastRunAt} />.{" "}
            </>
          ) : (
            "No check has run yet. "
          )}
          Checks run after errors arrive and about every minute (see the alerts guide for serverless hosting).
        </p>
        {d.events.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="hide-narrow">Time</th>
                  <th className="issue-col">Alert</th>
                  <th>Delivery</th>
                </tr>
              </thead>
              <tbody>
                {d.events.map((e) => (
                  <tr key={e._id.toHexString()}>
                    <td className="nowrap muted hide-narrow">{<Time at={e.firedAt} />}</td>
                    <td>
                      {e.path ? (
                        <Link href={e.path} className="issue-title">
                          {e.title}
                        </Link>
                      ) : (
                        e.title
                      )}
                      <div className="muted issue-meta">
                        <span>{e.ruleName}</span>
                        {e.lines[0] ? <span className="truncate">{e.lines[0]}</span> : null}
                      </div>
                    </td>
                    <td>
                      {e.deliveries.length ? (
                        e.deliveries.map((x, i) => (
                          <span key={i} className={`badge ${x.ok ? "good" : "poor"}`} title={x.error}>
                            {x.name}
                          </span>
                        ))
                      ) : (
                        <span className="muted">not sent</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">No alerts yet.</p>
        )}
      </section>
    </>
  );
}
