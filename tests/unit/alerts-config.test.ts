import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, describeRule, KIND_LIST, newRule, parseRuleForm, recommendedRules } from "@/lib/alerts/rules";
import { channelTarget, parseChannelForm } from "@/lib/alerts/store";
import type { AlertChannelDoc } from "@/lib/types";

const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  return f;
};

describe("alert rules", () => {
  it("has defaults for every kind", () => {
    for (const kind of KIND_LIST) {
      const rule = newRule(kind);
      expect(rule.kind).toBe(kind);
      expect(rule.enabled).toBe(true);
      expect(rule.params).toEqual(DEFAULT_PARAMS[kind]);
      expect(describeRule(rule).length).toBeGreaterThan(10);
    }
  });

  it("recommends one rule per kind for the chosen environment and channels", () => {
    const channel = new ObjectId();
    const rules = recommendedRules("production", [channel]);
    // Server action and event rules need the site's own names, so they are added by hand.
    expect(rules.map((r) => r.kind).sort()).toEqual(KIND_LIST.filter((k) => k !== "action_failing" && k !== "event_absent").sort());
    for (const r of rules) {
      expect(r.env).toBe("production");
      expect(r.channelIds).toEqual([channel]);
    }
  });

  it("reads an error spike rule from the form", () => {
    const res = parseRuleForm(form({ kind: "error_spike", name: "Spike", env: "production", source: "server", windowMinutes: "10", minCount: "50", factor: "4", cooldownMinutes: "30", enabled: "on" }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rule).toMatchObject({ kind: "error_spike", env: "production", source: "server", cooldownMinutes: 30, params: { windowMinutes: 10, minCount: 50, factor: 4 } });
  });

  it("stores the vital limit in milliseconds, entered in seconds (CLS as a score)", () => {
    const lcp = parseRuleForm(form({ kind: "vital_regression", vital: "LCP", threshold: "3.5", windowMinutes: "30", minSamples: "20", cooldownMinutes: "60" }));
    const cls = parseRuleForm(form({ kind: "vital_regression", vital: "CLS", threshold: "0.2", windowMinutes: "30", minSamples: "20", cooldownMinutes: "60" }));
    expect(lcp.ok && lcp.rule.params.threshold).toBe(3500);
    expect(cls.ok && cls.rule.params.threshold).toBe(0.2);
  });

  it("reads the bad release rule", () => {
    const res = parseRuleForm(form({ kind: "bad_release", minSessions: "100", factor: "3", minRatePercent: "2", minNewIssues: "0", windowHours: "12", cooldownMinutes: "1440" }));
    expect(res.ok && res.rule.params).toEqual({ minSessions: 100, factor: 3, minRatePercent: 2, minNewIssues: 0, windowHours: 12 });
  });

  it("rejects out-of-range numbers, unknown kinds and unknown vitals", () => {
    expect(parseRuleForm(form({ kind: "error_spike", windowMinutes: "0", minCount: "5", factor: "2", cooldownMinutes: "0" })).ok).toBe(false);
    expect(parseRuleForm(form({ kind: "nope", cooldownMinutes: "0" })).ok).toBe(false);
    expect(parseRuleForm(form({ kind: "vital_regression", vital: "FID", threshold: "1", windowMinutes: "30", minSamples: "1", cooldownMinutes: "0" })).ok).toBe(false);
  });

  it("keeps only valid channel ids and reads the on/off switch", () => {
    const id = new ObjectId().toHexString();
    const res = parseRuleForm(form({ kind: "new_issue", cooldownMinutes: "0", channels: [id, "not-an-id"], enabled: "off" }));
    expect(res.ok && res.rule.channelIds.map(String)).toEqual([id]);
    expect(res.ok && res.rule.enabled).toBe(false);
  });
});

describe("alert channels", () => {
  it("reads email channels, removing duplicates", () => {
    const res = parseChannelForm(form({ type: "email", name: "Team", emails: "a@x.com, b@x.com;a@x.com" }), null);
    expect(res.ok && res.channel.emails).toEqual(["a@x.com", "b@x.com"]);
  });

  it("rejects bad or missing email addresses", () => {
    expect(parseChannelForm(form({ type: "email", emails: "" }), null).ok).toBe(false);
    const bad = parseChannelForm(form({ type: "email", emails: "a@x.com, not-an-email" }), null);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toContain("not-an-email");
  });

  it("needs a URL for Slack and webhooks, and keeps the saved one when left empty", () => {
    expect(parseChannelForm(form({ type: "slack", url: "" }), null).ok).toBe(false);
    expect(parseChannelForm(form({ type: "webhook", url: "ftp://x.test/hook" }), null).ok).toBe(false);
    const existing = { type: "slack", url: "https://hooks.slack.test/services/T/B/SECRET" } as AlertChannelDoc;
    const kept = parseChannelForm(form({ type: "slack", url: "" }), existing);
    expect(kept.ok && kept.channel.url).toBe(existing.url);
  });

  it("keeps, replaces or clears a webhook signing secret", () => {
    const existing = { type: "webhook", url: "https://h.test/x", secret: "old" } as AlertChannelDoc;
    const keep = parseChannelForm(form({ type: "webhook", url: "", secret: "" }), existing);
    const replace = parseChannelForm(form({ type: "webhook", url: "", secret: "new" }), existing);
    const clear = parseChannelForm(form({ type: "webhook", url: "", secret: "", clearSecret: "on" }), existing);
    expect(keep.ok && keep.channel.secret).toBe("old");
    expect(replace.ok && replace.channel.secret).toBe("new");
    expect(clear.ok && clear.channel.secret).toBeUndefined();
  });

  it("never shows a saved webhook URL in full", () => {
    const shown = channelTarget({ type: "slack", url: "https://hooks.slack.test/services/T000/B000/abcdefSECRETxyz9" });
    expect(shown).toBe("hooks.slack.test/…xyz9");
    expect(shown).not.toContain("SECRET");
    expect(channelTarget({ type: "email", emails: ["a@x.com", "b@x.com"] })).toBe("a@x.com, b@x.com");
  });
});
