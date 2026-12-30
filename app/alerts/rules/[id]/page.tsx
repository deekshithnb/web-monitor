import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Notice } from "@/components/Notice";
import { BackLink, Header } from "@/components/ui";
import { DEFAULT_PARAMS, KIND_LIST, KINDS, newRule } from "@/lib/alerts/rules";
import { CHANNEL_TYPES, getRule, listChannels, parseId } from "@/lib/alerts/store";
import { listFilterOptions } from "@/lib/db";
import { firstParam } from "@/lib/filters";
import { canEdit } from "@/lib/session";
import { THRESHOLDS, VITAL_NAMES } from "@/lib/insights";
import type { AlertKind, AlertRuleDoc } from "@/lib/types";
import { saveRuleAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alert rule" };

export default async function RulePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const isNew = id === "new";
  const editable = await canEdit();
  if (isNew && !editable) redirect("/alerts");
  const objectId = isNew ? null : parseId(id);
  if (!isNew && !objectId) notFound();

  const [existing, channels, { envs }] = await Promise.all([
    objectId ? getRule(objectId) : null,
    listChannels(),
    listFilterOptions(),
  ]);
  if (!isNew && !existing) notFound();

  const kindParam = firstParam(sp.kind) as AlertKind | undefined;
  const kind = existing?.kind ?? (kindParam && KIND_LIST.includes(kindParam) ? kindParam : null);

  return (
    <div className="shell">
      <Header current="/alerts" />
      <BackLink href="/alerts">Alerts</BackLink>
      <Notice error={firstParam(sp.error)} />
      {kind ? (
        <RuleForm
          readOnly={!editable}
          id={objectId?.toHexString()}
          rule={existing ?? newRule(kind, { channelIds: channels.map((c) => c._id) })}
          channels={channels.map((c) => ({ id: c._id.toHexString(), label: `${c.name} (${CHANNEL_TYPES[c.type]})` }))}
          envs={envs}
        />
      ) : (
        <ChooseKind />
      )}
    </div>
  );
}

function ChooseKind() {
  return (
    <section className="card section">
      <h2>What should this rule watch?</h2>
      <ul className="check-list">
        {KIND_LIST.map((k) => (
          <li key={k}>
            <Link href={`/alerts/rules/new?kind=${k}`} className="issue-title">
              {KINDS[k].label}
            </Link>{" "}
            <span className="muted">{KINDS[k].description}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NumberField({
  name,
  label,
  value,
  hint,
  step = 1,
  min = 1,
}: {
  name: string;
  label: string;
  value: number | undefined;
  hint?: string;
  step?: number;
  min?: number;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="number" name={name} defaultValue={value} min={min} step={step} required />
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

function RuleForm({
  id,
  rule,
  channels,
  envs,
  readOnly,
}: {
  id?: string;
  rule: AlertRuleDoc;
  channels: { id: string; label: string }[];
  envs: string[];
  readOnly: boolean;
}) {
  const p = { ...DEFAULT_PARAMS[rule.kind], ...rule.params };
  const selected = new Set(rule.channelIds.map((c) => c.toHexString()));
  const envOptions = rule.env !== "all" && !envs.includes(rule.env) ? [...envs, rule.env] : envs;
  const vital = p.vital ?? "LCP";
  return (
    <section className="card section">
      <h2>
        {id ? "Edit rule" : "New rule"}: {KINDS[rule.kind].label}
      </h2>
      <p className="muted">{KINDS[rule.kind].description}</p>
      <form action={saveRuleAction} className="form">
        <fieldset className="form-fieldset" disabled={readOnly}>
          {id ? <input type="hidden" name="id" value={id} /> : null}
          <input type="hidden" name="kind" value={rule.kind} />
          <label className="field">
            <span>Name</span>
            <input name="name" defaultValue={rule.name} maxLength={100} required />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Environment</span>
              <select name="env" defaultValue={rule.env}>
                <option value="all">All</option>
                {envOptions.map((e) => (
                  <option key={e} value={e}>
                    {e}
                  </option>
                ))}
              </select>
            </label>
            {rule.kind === "new_issue" || rule.kind === "reopened_issue" || rule.kind === "error_spike" ? (
              <label className="field">
                <span>Errors from</span>
                <select name="source" defaultValue={rule.source}>
                  <option value="all">Browser and server</option>
                  <option value="browser">Browser</option>
                  <option value="server">Server</option>
                </select>
              </label>
            ) : null}
          </div>

          {rule.kind === "error_spike" ? (
            <div className="field-row">
              <NumberField name="windowMinutes" label="Time window (minutes)" value={p.windowMinutes} />
              <NumberField name="minCount" label="At least this many errors" value={p.minCount} />
              <NumberField name="factor" label="Times the usual rate" value={p.factor} hint="Usual = the hour before the window" />
            </div>
          ) : null}

          {rule.kind === "vital_regression" ? (
            <>
              <div className="field-row">
                <label className="field">
                  <span>Web vital</span>
                  <select name="vital" defaultValue={vital}>
                    {VITAL_NAMES.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <NumberField
                  name="threshold"
                  label="Alert when p75 is over"
                  value={vital === "CLS" ? p.threshold : (p.threshold ?? 0) / 1000}
                  step={0.01}
                  min={0.01}
                  hint={`Seconds, or a score for CLS. "Poor" starts at: ${VITAL_NAMES.map((v) => `${v} ${v === "CLS" ? THRESHOLDS[v][1] : `${THRESHOLDS[v][1] / 1000} s`}`).join(", ")}`}
                />
              </div>
              <div className="field-row">
                <NumberField name="windowMinutes" label="Time window (minutes)" value={p.windowMinutes} min={5} />
                <NumberField name="minSamples" label="At least this many samples" value={p.minSamples} hint="So a few slow visits do not alert" />
              </div>
            </>
          ) : null}

          {rule.kind === "bad_release" ? (
            <>
              <div className="field-row">
                <NumberField name="factor" label="Times the previous rate" value={p.factor} hint="Browser errors per page view (server errors per request for apps without browser data), compared with the release before" />
                <NumberField name="minRatePercent" label="And at least (%)" value={p.minRatePercent} min={0} hint="So 0.1% → 0.3% does not alert" />
                <NumberField name="minSessions" label="After this many page views" value={p.minSessions} hint="Server requests for apps without browser data" />
              </div>
              <div className="field-row">
                <NumberField name="minNewIssues" label="Or this many new issues" value={p.minNewIssues} min={0} hint="Issues first seen in the release; 0 = off" />
                <NumberField name="windowHours" label="Releases from the last (hours)" value={p.windowHours} />
              </div>
            </>
          ) : null}

          {rule.kind === "upstream_failing" ? (
            <>
              <label className="field">
                <span>Call name</span>
                <input name="callName" defaultValue={p.callName ?? ""} placeholder="Any call" maxLength={200} />
                <span className="field-hint">As shown on the Requests page, e.g. “Payments: create charge”. Empty = every call.</span>
              </label>
              <div className="field-row">
                <NumberField name="windowMinutes" label="Time window (minutes)" value={p.windowMinutes} />
                <NumberField name="minCalls" label="At least this many calls" value={p.minCalls} />
                <NumberField name="failurePercent" label="Failing share (%)" value={p.failurePercent} />
              </div>
            </>
          ) : null}

          {rule.kind === "action_failing" ? (
            <>
              <label className="field">
                <span>Action name</span>
                <input name="actionName" defaultValue={p.actionName ?? ""} placeholder="Any action" maxLength={64} />
                <span className="field-hint">As passed to monitorAction(), e.g. “addToCart”. Empty = every action.</span>
              </label>
              <div className="field-row">
                <NumberField name="windowMinutes" label="Time window (minutes)" value={p.windowMinutes} min={5} hint="Rounded to 5-minute steps" />
                <NumberField name="minCalls" label="At least this many calls" value={p.minCalls} />
                <NumberField name="failurePercent" label="Failing share (%)" value={p.failurePercent} hint="Handled failures and thrown errors" />
              </div>
            </>
          ) : null}

          {rule.kind === "event_absent" ? (
            <div className="field-row">
              <label className="field">
                <span>Event name</span>
                <input name="eventName" defaultValue={p.eventName ?? ""} placeholder="order_placed" maxLength={48} required pattern="[a-z][a-z0-9_]{1,47}" />
                <span className="field-hint">As passed to track(). Alerts only if the event arrived in the past week.</span>
              </label>
              <NumberField name="windowMinutes" label="Alert after this many minutes without one" value={p.windowMinutes} min={10} />
            </div>
          ) : null}

          <NumberField
            name="cooldownMinutes"
            label="Cooldown (minutes)"
            value={rule.cooldownMinutes}
            min={0}
            hint={
              rule.kind === "new_issue"
                ? "Each new issue alerts once; 0 is usual."
                : "No second alert for the same subject within this time."
            }
          />

          <fieldset className="field">
            <legend>
              <strong>Send to</strong>
            </legend>
            {channels.length ? (
              <div className="check-list">
                {channels.map((c) => (
                  <label key={c.id}>
                    <input type="checkbox" name="channels" value={c.id} defaultChecked={selected.has(c.id)} />
                    {c.label}
                  </label>
                ))}
              </div>
            ) : (
              <span className="field-hint">
                No channels yet; alerts are listed in the history only. <Link href="/alerts">Add a channel</Link> first to
                be told.
              </span>
            )}
          </fieldset>

          <label className="check-list">
            <span>
              <input type="checkbox" name="enabled" value="on" defaultChecked={rule.enabled} /> Rule is on
            </span>
            <input type="hidden" name="enabled" value="off" />
          </label>

        </fieldset>
        {readOnly ? (
          <p className="muted">Read-only access: sign in with the admin password to change this.</p>
        ) : (
          <div className="form-actions">
            <button type="submit">Save rule</button>
            <Link href="/alerts">Cancel</Link>
          </div>
        )}
      </form>
    </section>
  );
}
