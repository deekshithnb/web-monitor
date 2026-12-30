import { ObjectId } from "mongodb";
import { THRESHOLDS, VITAL_NAMES, type VitalName } from "../insights";
import { RELEASE_DEFAULTS } from "../releases";
import type { AlertKind, AlertRuleDoc, Source } from "../types";

// Alert rule kinds, their settings and defaults, and reading the rule form.

export const KINDS: Record<AlertKind, { label: string; description: string }> = {
  new_issue: {
    label: "New issue",
    description: "An error that has not been seen before.",
  },
  reopened_issue: {
    label: "Issue came back",
    description: "A resolved issue happens again.",
  },
  error_spike: {
    label: "Error spike",
    description: "Many more errors than usual in a short time.",
  },
  vital_regression: {
    label: "Slow pages",
    description: "A web vital's p75 gets worse than a limit.",
  },
  upstream_failing: {
    label: "Failing upstream call",
    description: "Calls to another service fail more than a set share.",
  },
  bad_release: {
    label: "Bad release",
    description: "A new release has a much higher error rate than the one before it, or brings many new issues.",
  },
  action_failing: {
    label: "Server action failing",
    description: "A server action (monitorAction) fails more than a set share of its calls, e.g. add to cart.",
  },
  event_absent: {
    label: "Event missing",
    description: "A business event (track) stops arriving, e.g. no orders in 30 minutes.",
  },
};

export const KIND_LIST = Object.keys(KINDS) as AlertKind[];

type Params = AlertRuleDoc["params"];

export const DEFAULT_PARAMS: Record<AlertKind, Params> = {
  new_issue: {},
  reopened_issue: {},
  error_spike: { windowMinutes: 5, minCount: 20, factor: 3 },
  vital_regression: { vital: "LCP", windowMinutes: 30, minSamples: 20, threshold: THRESHOLDS.LCP[1] },
  upstream_failing: { windowMinutes: 10, minCalls: 10, failurePercent: 20 },
  bad_release: { ...RELEASE_DEFAULTS },
  action_failing: { windowMinutes: 15, minCalls: 10, failurePercent: 5 },
  event_absent: { eventName: "order_placed", windowMinutes: 30 },
};

const DEFAULT_COOLDOWN: Record<AlertKind, number> = {
  // Each issue alerts once when it appears; the cooldown only matters for
  // an issue that keeps being resolved and coming back.
  new_issue: 0,
  reopened_issue: 60,
  error_spike: 30,
  vital_regression: 120,
  upstream_failing: 30,
  // One alert per release; the key is the release, so a day covers it.
  bad_release: 1440,
  action_failing: 30,
  // Once an hour while the event stays missing.
  event_absent: 60,
};

export function newRule(kind: AlertKind, overrides: Partial<AlertRuleDoc> = {}): AlertRuleDoc {
  const now = new Date();
  return {
    name: KINDS[kind].label,
    kind,
    enabled: true,
    env: "all",
    source: "all",
    channelIds: [],
    cooldownMinutes: DEFAULT_COOLDOWN[kind],
    params: { ...DEFAULT_PARAMS[kind] },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** The rules offered with one click on an empty alerts page. */
export function recommendedRules(env: string, channelIds: ObjectId[]) {
  return [
    newRule("new_issue", { env, channelIds }),
    newRule("reopened_issue", { env, channelIds }),
    newRule("error_spike", { env, channelIds }),
    newRule("vital_regression", { name: "Slow pages (LCP)", env, channelIds }),
    newRule("upstream_failing", { env, channelIds }),
    newRule("bad_release", { env, channelIds }),
  ];
}

const formatLimit = (vital: string, value: number) => (vital === "CLS" ? value.toFixed(2) : `${(value / 1000).toFixed(1)} s`);

/** One sentence saying when the rule fires. */
export function describeRule(rule: Pick<AlertRuleDoc, "kind" | "params" | "source">) {
  const p = rule.params;
  const source = rule.source === "all" ? "" : `${rule.source} `;
  switch (rule.kind) {
    case "new_issue":
      return `A new ${source}issue appears`;
    case "reopened_issue":
      return `A resolved ${source}issue happens again`;
    case "error_spike":
      return `${p.minCount}+ ${source}errors in ${p.windowMinutes} min, ${p.factor}× the usual rate`;
    case "vital_regression":
      return `${p.vital} p75 over ${formatLimit(p.vital ?? "LCP", p.threshold ?? 0)} in ${p.windowMinutes} min (${p.minSamples}+ samples)`;
    case "upstream_failing":
      return `${p.callName ? `“${p.callName}”` : "Any upstream call"} fails ${p.failurePercent}%+ of ${p.minCalls}+ calls in ${p.windowMinutes} min`;
    case "bad_release":
      return `A release from the last ${p.windowHours} h has ${p.factor}× the previous error rate (and ${p.minRatePercent}%+), after ${p.minSessions}+ page views${p.minNewIssues ? `, or ${p.minNewIssues}+ new issues` : ""}`;
    case "action_failing":
      return `${p.actionName ? `Server action “${p.actionName}”` : "Any server action"} fails ${p.failurePercent}%+ of ${p.minCalls}+ calls in ${p.windowMinutes} min`;
    case "event_absent":
      return `No “${p.eventName}” events in ${p.windowMinutes} min (only when it arrived in the past week)`;
  }
}

export type RuleFormResult = { ok: true; rule: Omit<AlertRuleDoc, "createdAt"> } | { ok: false; error: string };

function intField(form: FormData, name: string, label: string, min: number, max: number) {
  const raw = String(form.get(name) ?? "").trim();
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n < min || n > max) throw new Error(`${label} must be between ${min} and ${max}`);
  return n;
}

/** Reads and checks the rule form; `kind` comes from the form too. */
export function parseRuleForm(form: FormData): RuleFormResult {
  try {
    const kind = String(form.get("kind")) as AlertKind;
    if (!KIND_LIST.includes(kind)) throw new Error("Unknown rule type");
    const name = String(form.get("name") ?? "").trim().slice(0, 100) || KINDS[kind].label;
    const env = String(form.get("env") ?? "all").trim().slice(0, 50) || "all";
    const sourceRaw = String(form.get("source") ?? "all");
    const source = (["all", "browser", "server"].includes(sourceRaw) ? sourceRaw : "all") as "all" | Source;
    const channelIds = form
      .getAll("channels")
      .map(String)
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const cooldownMinutes = intField(form, "cooldownMinutes", "Cooldown", 0, 10080);

    let params: Params = {};
    if (kind === "error_spike") {
      params = {
        windowMinutes: intField(form, "windowMinutes", "Time window", 1, 1440),
        minCount: intField(form, "minCount", "Minimum errors", 1, 1_000_000),
        factor: intField(form, "factor", "Times the usual rate", 1, 100),
      };
    } else if (kind === "vital_regression") {
      const vital = String(form.get("vital"));
      if (!VITAL_NAMES.includes(vital as VitalName)) throw new Error("Choose a web vital");
      const threshold = Number(String(form.get("threshold") ?? "").trim());
      if (!Number.isFinite(threshold) || threshold <= 0) throw new Error("The limit must be a positive number");
      params = {
        vital,
        // The form takes seconds for timing vitals; stored in milliseconds like the data.
        threshold: vital === "CLS" ? threshold : Math.round(threshold * 1000),
        windowMinutes: intField(form, "windowMinutes", "Time window", 5, 1440),
        minSamples: intField(form, "minSamples", "Minimum samples", 1, 1_000_000),
      };
    } else if (kind === "bad_release") {
      params = {
        minSessions: intField(form, "minSessions", "Minimum page views", 1, 1_000_000),
        factor: intField(form, "factor", "Times the previous rate", 1, 100),
        minRatePercent: intField(form, "minRatePercent", "Minimum error rate", 0, 100),
        minNewIssues: intField(form, "minNewIssues", "New issues", 0, 10_000),
        windowHours: intField(form, "windowHours", "Time window", 1, 720),
      };
    } else if (kind === "action_failing") {
      params = {
        windowMinutes: intField(form, "windowMinutes", "Time window", 5, 1440),
        minCalls: intField(form, "minCalls", "Minimum calls", 1, 1_000_000),
        failurePercent: intField(form, "failurePercent", "Failure share", 1, 100),
        actionName: String(form.get("actionName") ?? "").trim().slice(0, 64) || undefined,
      };
    } else if (kind === "event_absent") {
      const eventName = String(form.get("eventName") ?? "").trim();
      if (!/^[a-z][a-z0-9_]{1,47}$/.test(eventName)) throw new Error("Event name must be like order_placed (lower case, numbers and _)");
      params = { eventName, windowMinutes: intField(form, "windowMinutes", "Time window", 10, 1440) };
    } else if (kind === "upstream_failing") {
      params = {
        windowMinutes: intField(form, "windowMinutes", "Time window", 1, 1440),
        minCalls: intField(form, "minCalls", "Minimum calls", 1, 1_000_000),
        failurePercent: intField(form, "failurePercent", "Failure share", 1, 100),
        callName: String(form.get("callName") ?? "").trim().slice(0, 200) || undefined,
      };
    }
    return {
      ok: true,
      rule: { name, kind, enabled: form.get("enabled") !== "off", env, source, channelIds, cooldownMinutes, params, updatedAt: new Date() },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
