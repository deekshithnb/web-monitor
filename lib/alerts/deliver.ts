import { createHmac } from "node:crypto";
import { monitorName } from "../config";
import type { AlertChannelDoc, AlertDelivery } from "../types";
import type { Trigger } from "./checks";

// Sends one alert to one channel. Slack and webhooks are plain HTTPS posts;
// email goes through the SMTP server in SMTP_URL (AWS SES, SendGrid,
// Mailgun, Gmail and most providers offer SMTP).

const TIMEOUT_MS = 10_000;

export type AlertMessage = Trigger & { kind: string; ruleName: string; firedAt: Date; test?: boolean };

/** The dashboard's public address, for links in messages. */
export function monitorUrl(fallbackOrigin?: string) {
  return (process.env.MONITOR_URL?.trim() || fallbackOrigin || "").replace(/\/$/, "");
}

const linkFor = (msg: AlertMessage, base: string) => (base ? `${base}${msg.path}` : undefined);

export async function deliver(channel: AlertChannelDoc & { _id: AlertDelivery["channelId"] }, msg: AlertMessage, base: string) {
  const result: AlertDelivery = { channelId: channel._id, name: channel.name, type: channel.type, ok: true };
  try {
    if (channel.type === "slack") await sendSlack(channel, msg, base);
    else if (channel.type === "webhook") await sendWebhook(channel, msg, base);
    else await sendEmail(channel, msg, base);
  } catch (err) {
    result.ok = false;
    result.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  }
  return result;
}

async function post(url: string, body: string, headers: Record<string, string>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

async function sendSlack(channel: AlertChannelDoc, msg: AlertMessage, base: string) {
  if (!channel.url) throw new Error("No Slack webhook URL");
  const link = linkFor(msg, base);
  // Slack's mrkdwn: escape &, < and > in our own text.
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const text = [
    `${msg.test ? "[Test] " : ""}*${esc(msg.title)}*`,
    ...msg.lines.map(esc),
    link ? `<${link}|Open in ${esc(monitorName())}>` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
  await post(channel.url, JSON.stringify({ text }), {});
}

async function sendWebhook(channel: AlertChannelDoc, msg: AlertMessage, base: string) {
  if (!channel.url) throw new Error("No webhook URL");
  const body = JSON.stringify({
    event: msg.test ? "alert.test" : "alert",
    kind: msg.kind,
    rule: msg.ruleName,
    key: msg.key,
    title: msg.title,
    text: msg.lines.join("\n"),
    url: linkFor(msg, base),
    monitor: monitorName(),
    firedAt: msg.firedAt.toISOString(),
  });
  // The receiver can check the body came from this monitor:
  // HMAC-SHA256 of the raw body with the shared secret.
  const signature = channel.secret ? `sha256=${createHmac("sha256", channel.secret).update(body).digest("hex")}` : undefined;
  await post(channel.url, body, signature ? { "X-Web-Monitor-Signature": signature } : {});
}

async function sendEmail(channel: AlertChannelDoc, msg: AlertMessage, base: string) {
  const smtp = process.env.SMTP_URL?.trim();
  if (!smtp) throw new Error("SMTP_URL is not set on the monitor");
  if (!channel.emails?.length) throw new Error("No email addresses");
  const { createTransport } = await import("nodemailer");
  const transport = createTransport(smtp, { connectionTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS });
  const link = linkFor(msg, base);
  const name = monitorName();
  const html = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  await transport.sendMail({
    from: process.env.ALERT_EMAIL_FROM?.trim() || `${name} <alerts@localhost>`,
    to: channel.emails,
    subject: `[${name}] ${msg.test ? "Test: " : ""}${msg.title}`.slice(0, 200),
    text: [msg.title, "", ...msg.lines, ...(link ? ["", link] : [])].join("\n"),
    html:
      `<p><strong>${html(msg.title)}</strong></p>` +
      msg.lines.map((l) => `<p>${html(l)}</p>`).join("") +
      (link ? `<p><a href="${html(link)}">Open in ${html(name)}</a></p>` : ""),
  });
}
